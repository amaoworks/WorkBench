// History normalization and time buckets shared with live bar aggregation.
import { futuResponseError, futuSessionContains, isOvernightET, isSchwabExtendedET } from './futu.js';

const ET_CALENDAR = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function futuBarTime(resolution, timestamp) {
    if (!['1D', '1W', '1M'].includes(resolution)) return timestamp;
    // OpenD timestamps are ET-local candle dates; UTC-midnight values are
    // already date markers and must not move to the preceding ET date.
    let date = timestamp;
    if (timestamp % 86400000 !== 0) {
        const parts = Object.fromEntries(ET_CALENDAR.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
        date = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
    }
    return getBucketTime(resolution, date);
}

export async function getFutuBars(request, name, resolution, periodParams, session, assertCurrent, overnightEnabled) {
    const { from, to } = periodParams;
    const params = new URLSearchParams({ symbol: name, resolution, session, from: String(from), to: String(to) });
    const response = await request('/kline?' + params);
    assertCurrent();
    if (!response.ok) throw await futuResponseError(response, `获取富途行情失败 ${name}`);
    const data = await response.json();
    assertCurrent();
    if (!Array.isArray(data.candles)) throw new Error('富途历史数据格式无效');
    const daily = ['1D', '1W', '1M'].includes(resolution);
    const unique = new Map();
    for (const item of data.candles) {
        const time = Number(item.time);
        const bar = { time: futuBarTime(resolution, time), open: Number(item.open), high: Number(item.high),
            low: Number(item.low), close: Number(item.close), volume: Number(item.volume) };
        if (!Object.values(bar).every(Number.isFinite)) throw new Error('富途历史数据包含无效价格或时间');
        if (bar.time >= to * 1000 || (!daily && !futuSessionContains(session, time, overnightEnabled))) continue;
        unique.set(bar.time, bar);
    }
    return [...unique.values()].sort((a, b) => a.time - b.time);
}

export async function getFutuNightBars(request, name, resolution, from, to, assertCurrent, { requireCompleteHistory = false } = {}) {
    const params = new URLSearchParams({ symbol: name, resolution });
    if (from) params.set('from', String(from));
    if (to) params.set('to', String(to));
    if (requireCompleteHistory) params.set('requireHistory', 'true');
    const response = await request('/kline?' + params.toString());
    assertCurrent();
    if (!response.ok) throw new Error('获取夜盘数据失败' + name);
    const data = await response.json();
    assertCurrent();
    if (!Array.isArray(data.candles)) throw new Error('夜盘历史数据格式无效');
    const unique = new Map();
    for (const item of data.candles) {
        const bar = {
            time: Number(item.time), open: Number(item.open), high: Number(item.high),
            low: Number(item.low), close: Number(item.close), volume: Number(item.volume),
        };
        if (Object.values(bar).every(Number.isFinite)) unique.set(bar.time, bar);
    }
    return [...unique.values()].sort((a, b) => a.time - b.time);
}

export async function get24HourBars(request, futuRequest, name, resolution, periodParams, assertCurrent) {
    const { to } = periodParams;
    const { from } = getSchwabHistoryRange(resolution, periodParams);
    const [schwab, futu] = await Promise.all([
        getSchwabBars(request, name, resolution, periodParams, true, assertCurrent),
        getFutuNightBars(futuRequest, name, resolution, from, to, assertCurrent, { requireCompleteHistory: true }),
    ]);
    assertCurrent();
    return merge24HourBars(schwab, futu);
}

export function merge24HourBars(schwabBars, futuBars) {
    const unique = new Map();
    for (const bar of schwabBars) {
        if (isSchwabExtendedET(bar.time)) unique.set(bar.time, bar);
    }
    for (const bar of futuBars) {
        if (isOvernightET(bar.time)) unique.set(bar.time, bar);
    }
    return [...unique.values()].sort((a, b) => a.time - b.time);
}

export function getSchwabHistoryRange(resolution, periodParams) {
    const { from, to } = periodParams;
    const daily = ['1D', '1W', '1M'].includes(resolution);
    const expandedFrom = from - Math.floor((to - from) * 0.5);
    // Both sources must use the same capped start for a 24H viewport. In
    // particular, don't make Futu backfill a year when Schwab is capped at 46d.
    const maxMinuteRange = resolution === '1' ? 46 * 86400 : 240 * 86400;
    return { from: daily ? expandedFrom : Math.max(expandedFrom, to - maxMinuteRange), to };
}

export async function getSchwabBars(request, name, resolution, periodParams, extended, assertCurrent) {
    const { to } = periodParams;
    const daily = ['1D', '1W', '1M'].includes(resolution);
    const barsize = daily ? ("&frequencyType=" + (resolution === "1D" ? "daily" : resolution === "1W" ? "weekly" : "monthly") + "&frequency=1&periodType=year") : ("&frequencyType=minute&frequency=" + resolution + "&periodType=day");
    const { from: requestFrom } = getSchwabHistoryRange(resolution, periodParams);
    const timeParams = "&startDate=" + (requestFrom * 1000) + "&endDate=" + (periodParams.to * 1000);
    const url = "/marketdata/v1/pricehistory?symbol=" + encodeURIComponent(name) + (extended ? "&needExtendedHoursData=true" : "") + barsize + timeParams;
    const response = await request(url);
    if (!response.ok) throw new Error("获取历史数据失败" + name);
    const data = await response.json();
    assertCurrent();
    if (!Array.isArray(data.candles)) throw new Error('Schwab 历史数据格式无效');
    const unique = new Map();
    for (const item of data.candles) {
        if (item.datetime == null || !Number.isFinite(Number(item.datetime))) throw new Error('Schwab 历史数据包含无效时间');
        const timestamp = Number(item.datetime);
        const time = ['1D', '1W', '1M'].includes(resolution) ? getBucketTime(resolution, timestamp) : timestamp;
        const bar = { time, open: Number(item.open), high: Number(item.high), low: Number(item.low), close: Number(item.close), volume: Number(item.volume) };
        if (!Object.values(bar).every(Number.isFinite)) throw new Error('Schwab 历史数据包含无效价格或时间');
        if (time < to * 1000) unique.set(time, bar);
    }
    return [...unique.values()].sort((a, b) => a.time - b.time);
}

const RESOLUTIONS_MS = {
    '1': 60_000, '2': 120_000, '3': 180_000, '5': 300_000,
    '15': 900_000, '30': 1_800_000, '60': 3_600_000,
    '120': 7_200_000, '180': 10_800_000, '240': 14_400_000, '480': 28_800_000,
    '1D': 86_400_000
};

export function getBucketTime(resolution, timestamp = Date.now()) {
    // Calendar months vary in length; align to their first day in UTC.
    if (resolution === '1M') {
        const d = new Date(timestamp);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    }

    // The Unix epoch was a Thursday; offset weeks to start on Monday.
    if (resolution === '1W') {
        const WEEK_MS = 604_800_000;
        const OFFSET = 3 * 86_400_000;
        return Math.floor((timestamp + OFFSET) / WEEK_MS) * WEEK_MS - OFFSET;
    }

    const ms = RESOLUTIONS_MS[resolution];
    return Math.floor(timestamp / ms) * ms;
}
