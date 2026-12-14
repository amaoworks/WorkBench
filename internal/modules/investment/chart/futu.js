import { createWebSocket } from './websocket.js';

const PREFIX = "/api/modules/investment/futu";

let csrfToken = null;
let csrfPending = null;

// Concurrent first writes share one token read.
function csrf() {
    if (csrfToken) return Promise.resolve(csrfToken);
    csrfPending ??= fetch("/api/auth/csrf", { credentials: "same-origin" })
        .then(async (response) => {
            if (!response.ok) throw new Error("无法获取 CSRF");
            const body = await response.json();
            csrfToken = body.token;
            return csrfToken;
        })
        .finally(() => { csrfPending = null; });
    return csrfPending;
}

// Reads (K-lines, snapshots) must not hang a chart forever when the upstream service stalls; writes keep the caller's lifetime.
const READ_TIMEOUT_MS = 30_000;

function readSignal(signal) {
    if (typeof AbortSignal.timeout !== "function") return signal;
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    if (!signal) return timeout;
    return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal;
}

export async function futuFetch(path = "", init = {}) {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET") init = { ...init, signal: readSignal(init.signal) };
    const headers = new Headers(init.headers);
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
        headers.set("X-CSRF-Token", await csrf());
    }
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const url = path.startsWith("http") ? path : PREFIX + path;
    const response = await fetch(url, { ...init, method, headers, credentials: "same-origin" });
    if (response.status === 400) {
        const body = await response.clone().json().catch(() => null);
        if (body?.code === "csrf_failed") {
            csrfToken = null;
            headers.set("X-CSRF-Token", await csrf());
            return fetch(url, { ...init, method, headers, credentials: "same-origin" });
        }
    }
    return response;
}

export async function futuResponseError(response, fallback) {
    const body = await response.clone().json().catch(() => null);
    return new Error(typeof body?.message === 'string' ? body.message : `${fallback} [HTTP ${response.status}]`);
}

export async function overnightFetch() {
    return fetch("/api/modules/investment/overnight", {
        method: "GET",
        credentials: "same-origin",
    });
}

export async function marketDataFetch() {
    return fetch("/api/modules/investment/market-data", {
        credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
}

export const FUTU_WS = PREFIX + "/quote/ws";
export const NIGHT_RESOLUTIONS = new Set(["1", "5", "15", "30"]);
export const EQUITY_24H_SESSION = "equity24h";

export function seriesKey(symbol, subsessionId) {
    return `${symbol}\0${subsessionId || "regular"}`;
}

const ET_CLOCK = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23",
});
const ET_DATE = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

function etParts(formatter, ms) {
    return Object.fromEntries(formatter.formatToParts(new Date(ms)).map(part => [part.type, part.value]));
}

export function etMinuteOfDay(ms) {
    if (!Number.isFinite(Number(ms))) return NaN;
    const parts = etParts(ET_CLOCK, Number(ms));
    return Number(parts.hour) * 60 + Number(parts.minute);
}

export function isOvernightET(ms) {
    const minutes = etMinuteOfDay(ms);
    return minutes >= 20 * 60 || minutes < 4 * 60;
}

export function isSchwabExtendedET(ms) {
    const minutes = etMinuteOfDay(ms);
    return minutes >= 4 * 60 && minutes < 20 * 60;
}

export function equityTradingDateET(ms) {
    const parts = etParts(ET_DATE, Number(ms) - 4 * 60 * 60 * 1000);
    return `${parts.year}-${parts.month}-${parts.day}`;
}

export function usesSchwabTicks(subsessionId, timestamp) {
    const id = subsessionId || "regular";
    if (id === "night") return false;
    if (id === EQUITY_24H_SESSION) return isSchwabExtendedET(timestamp);
    return true;
}

export function usesFutuTicks(subsessionId, timestamp) {
    const id = subsessionId || "regular";
    if (id === "night") return true;
    if (id === EQUITY_24H_SESSION) return isOvernightET(timestamp);
    return false;
}

export function futuSessionContains(subsessionId, timestamp, overnightEnabled = true) {
    const minutes = etMinuteOfDay(timestamp);
    if (!Number.isFinite(minutes)) return false;
    switch (subsessionId || 'regular') {
        case 'regular': return minutes >= 570 && minutes < 960;
        case 'premarket': return minutes >= 240 && minutes < 570;
        case 'postmarket': return minutes >= 960 && minutes < 1200;
        case 'extended': return minutes >= 240 && minutes < 1200;
        case 'night': return overnightEnabled && isOvernightET(timestamp);
        case EQUITY_24H_SESSION: return overnightEnabled || isSchwabExtendedET(timestamp);
        default: return false;
    }
}

export class FutuStream {
    constructor({ events = window, socket = createWebSocket, mode = 'night', url = FUTU_WS, retryDelay = 3000, status = mode === 'main' ? marketDataFetch : overnightFetch } = {}) {
        this.events = events;
        this.socket = socket;
        this.mode = mode;
        this.url = mode === 'main' ? `${url}?mode=main` : url;
        this.retryDelay = retryDelay;
        this.status = status;
        this.ready = false;
        this.generation = undefined;
        this.owner = undefined;
        this.wanted = false;
    }
    async start() {
        if (this.wanted || this.closed) return;
        this.wanted = true;
        this.connect();
    }
    stop() {
        this.wanted = false;
        this.ready = false;
        this.generation = undefined;
        this.owner = undefined;
        clearTimeout(this.timer);
        this.ws?.close();
    }
    async connect() {
        if (this.closed || !this.wanted) return;
        try {
            const response = await this.status("");
            if (this.closed || !this.wanted) return;
            if (response.status === 409) {
                this.wanted = false;
                return;
            }
            if (!response.ok) throw new Error("无法读取富途设置");
            const body = await response.clone().json().catch(() => ({}));
            if (this.closed || !this.wanted) return;
            if (this.mode === 'main' ? !body.futuEnabled : !body.enabled || !body.providerEnabled) {
                this.wanted = false;
                return;
            }
        } catch {
            if (this.closed || !this.wanted) return;
            this.timer = setTimeout(() => this.connect(), this.retryDelay);
            return;
        }
        const ws = this.socket(this.url);
        this.ws = ws;
        ws.onmessage = ({ data }) => {
            if (this.closed || !this.wanted || this.ws !== ws) return;
            let message;
            try { message = JSON.parse(data); } catch { return; }
            if (message.stream?.status === "ready") {
                this.ready = true;
                this.generation = message.stream.generation;
                this.owner = message.stream.owner;
                this.events.dispatchEvent(new CustomEvent("FUTU_STREAM_READY", {
                    detail: { generation: message.stream.generation, owner: message.stream.owner },
                }));
            }
            for (const item of (message.data || [])) {
                const service = item.service?.toUpperCase();
                if (service === "FUTU_KL") this.events.dispatchEvent(new CustomEvent("FUTU_KL", { detail: item }));
                if (service === "FUTU_QUOTE") this.events.dispatchEvent(new CustomEvent("FUTU_QUOTE", { detail: item }));
            }
        };
        ws.onclose = (event) => {
            if (this.ws !== ws) return;
            this.ws = undefined;
            this.ready = false;
            this.generation = undefined;
            this.owner = undefined;
            this.events.dispatchEvent(new Event("FUTU_STREAM_CLOSED"));
            if (!this.closed && this.wanted) this.timer = setTimeout(() => this.connect(), this.retryDelay);
            if (event?.code === 1008) this.wanted = false;
        };
        ws.onerror = () => ws.close();
    }
    close() {
        this.closed = true;
        this.wanted = false;
        this.ready = false;
        this.generation = undefined;
        this.owner = undefined;
        clearTimeout(this.timer);
        this.ws?.close();
    }
}
