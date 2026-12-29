import {
  ArrowLeftRight, ArrowRight, Bell, Bookmark, ChevronUp, Eye, EyeOff, PanelRight, Pencil, Sparkles, X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import {
  AreaSeries, BarSeries, CandlestickSeries, createChart, createSeriesMarkers, CrosshairMode, HistogramSeries, LineSeries, LineStyle, PriceScaleMode, TickMarkType,
  type IChartApi, type IPriceLine, type ISeriesApi, type Time, type UTCTimestamp,
} from "lightweight-charts";
import {
  aggregateBars, createPreviewMarket, futuBarTime, getBucketTime, heikinAshiBars, hourSourceResolution, observeMarket, supportsNight, updateDisplayBar, updateHeikinAshiBar,
  type Bar, type Connection, type MarketStatus, type PreviewMarket, type Provider, type Resolution, type Session,
} from "./market.js";

import { aiShortcut, isAIShortcut } from "../../../shared/keyboard";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { Select } from "../../../components/ui/Select";
import { orderInstructions, orderTypeLabels } from "../orderLabels";
import { chartSymbolCode, type ChartSelection, type PreviewQuote } from "../schema";
import { defaultSelection, errorMessage, readChartPreferences, usePreviewQuotes, type SaveIssue } from "./queries";
import { SymbolSearch } from "./SymbolSearch";
import { WatchlistsPanel } from "./WatchlistsPanel";
import { QuoteDetails } from "./QuoteDetails";
import { OrderPanel, type OrderDraftSeed } from "./OrderPanel";
import { MonitorSidePanel, type MonitorDraft } from "./MonitorSidePanel";
import { SaveFeedback } from "./SaveFeedback";
import { DrawingRail, IndicatorsDialog, SelectedDrawingToolbar } from "./ChartTools";
import { ChartContextMenu, ChartSettingsDialog, ChartTypeMenu } from "./ChartMenus";
import { resolvedChartSettings, resolvedChartType } from "./chartAppearance";
import {
  PRICE_PANE_INDEX, applyPriceVolumeStretch, fallbackIntraday,
  isLongPeriod, replaceSeries, selectionForPeriod, selectionForQuickRange,
} from "./chartHelpers.js";
import {
  attachDrawings, attachIndicators, hitTestDrawing,
  type DrawingPreview, type IndicatorReading, type MeasureSpan, type PriceSeries,
} from "./chartOverlay";
import { usePreviewLayout } from "./usePreviewLayout";
import { useTrading, type TradingController } from "./useTrading";
import {
  emptyLayout, indicatorSummary, layoutID, maxDrawings,
  type Anchor, type ChartSettings, type ChartType, type Drawing as LayoutDrawing, type PreviewLayout,
} from "./layoutSchema";
import { monitorThresholdAtPrice, quoteChange, quoteNumber, quotePrice, quoteTone, quoteVolume } from "./quoteFormat";
import {
  orderInputFromReview, readReviewedOrder, tradeSymbol, working,
  type Execution, type ReviewedOrder, type TradingSnapshot,
} from "./tradingSchema";

type Theme = "light" | "dark";
type SideTab = "watchlist" | "order" | "monitor";
type QuickRangeId = "1D" | "5D" | "1M" | "3M" | "6M" | "YTD" | "1Y" | "5Y" | "ALL";
type BarWithPrev = { bar: Bar; prevClose?: number };
type ChartView = { last?: Bar; prevClose?: number; loading?: boolean; loadingEarlier?: boolean; oldest?: boolean; error?: string };
type Drawing = { chart: IChartApi; candles: PriceSeries; volume: ISeriesApi<"Histogram">; heikinBars: Bar[] };
type Position = TradingSnapshot["positions"][number];
type OrderRow = TradingSnapshot["orders"][number];
type ActiveStroke = { kind: LayoutDrawing["kind"]; symbol: string; resolution: Resolution; first?: Anchor };

const TradingPanel = lazy(() => import("./TradingPanel"));

const periods: ReadonlyArray<{ value: Resolution; short: string; name: string; days: number }> = [
  { value: "1", short: "1m", name: "1 分钟", days: 7 },
  { value: "5", short: "5m", name: "5 分钟", days: 14 },
  { value: "15", short: "15m", name: "15 分钟", days: 21 },
  { value: "30", short: "30m", name: "30 分钟", days: 28 },
  { value: "60", short: "1h", name: "1 小时", days: 60 },
  { value: "120", short: "2h", name: "2 小时", days: 120 },
  { value: "240", short: "4h", name: "4 小时", days: 180 },
  { value: "1D", short: "日", name: "日线", days: 365 },
  { value: "1W", short: "周", name: "周线", days: 365 * 3 },
  { value: "1M", short: "月", name: "月线", days: 365 * 8 },
];

const quickRanges: ReadonlyArray<{ id: QuickRangeId; label: string; days: number; regularRes: Resolution; extendedRes?: Resolution }> = [
  { id: "1D", label: "1D", days: 1, regularRes: "5", extendedRes: "5" },
  { id: "5D", label: "5D", days: 5, regularRes: "15", extendedRes: "15" },
  { id: "1M", label: "1M", days: 30, regularRes: "1D", extendedRes: "30" },
  { id: "3M", label: "3M", days: 90, regularRes: "1D" },
  { id: "6M", label: "6M", days: 180, regularRes: "1D" },
  { id: "YTD", label: "YTD", days: 0, regularRes: "1D" },
  { id: "1Y", label: "1Y", days: 365, regularRes: "1D" },
  { id: "5Y", label: "5Y", days: 365 * 5, regularRes: "1W" },
  { id: "ALL", label: "All", days: -1, regularRes: "1M" },
];

const sessions: ReadonlyArray<{ value: Session; name: string; short: string }> = [
  { value: "regular", name: "常规 (RTH)", short: "常规" },
  { value: "extended", name: "扩展 (ETH)", short: "扩展" },
  { value: "night", name: "夜盘 (Night)", short: "夜盘" },
  { value: "equity24h", name: "全天 (24H)", short: "全天" },
];

const positive = "#d94d5a";
const negative = "#089981";
const daySeconds = 86_400;
const requestTimeout = 40_000;
const marketTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const marketClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const liveClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const calendarDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
});

function normalizeSymbol(code: string) {
  return code.trim().replace(/ +/g, " ");
}

function canShowNight(market: MarketStatus, symbol: string) {
  return market.overnightEnabled && supportsNight(symbol);
}

function chartTime(value: number): UTCTimestamp {
  return Math.floor(value / 1000) as UTCTimestamp;
}

function candle(bar: Bar) {
  return { time: chartTime(bar.time), open: bar.open, high: bar.high, low: bar.low, close: bar.close };
}

function volumeBar(bar: Bar) {
  return {
    time: chartTime(bar.time),
    value: bar.volume,
    color: bar.close >= bar.open ? "rgba(217, 77, 90, 0.78)" : "rgba(8, 153, 129, 0.78)",
  };
}

function pricePoint(bar: Bar, chartType: ChartType) {
  return chartType === "line" || chartType === "area" ? { time: chartTime(bar.time), value: bar.close } : candle(bar);
}

function setPriceData(renderer: Drawing, bars: readonly Bar[], chartType: ChartType) {
  renderer.heikinBars = chartType === "heikin" ? heikinAshiBars(bars) : [];
  const source = chartType === "heikin" ? renderer.heikinBars : bars;
  renderer.candles.setData(source.map(bar => pricePoint(bar, chartType)) as never);
}

function updatePricePoint(renderer: Drawing, bar: Bar, chartType: ChartType) {
  const price = chartType === "heikin" ? updateHeikinAshiBar(renderer.heikinBars, bar) : bar;
  renderer.candles.update(pricePoint(price, chartType) as never);
}

function seriesFamily(chartType: ChartType) {
  if (chartType === "bars") return "bar" as const;
  if (chartType === "line") return "line" as const;
  if (chartType === "area") return "area" as const;
  return "candlestick" as const;
}

function priceFormat(precision = 2) {
  return { type: "price" as const, precision, minMove: Number((10 ** -precision).toFixed(precision)) };
}

function priceSeriesOptions(chartType: ChartType, theme: Theme, settings: ReturnType<typeof resolvedChartSettings>) {
  const last = settings.lastPriceLine;
  const base = { priceLineVisible: last, lastValueVisible: last, priceFormat: priceFormat(settings.precision) };
  if (chartType === "line") return { ...base, color: "#2962ff", lineWidth: 2 as const };
  if (chartType === "area") {
    return {
      ...base, lineColor: "#2962ff", topColor: "rgba(41, 98, 255, 0.28)",
      bottomColor: "rgba(41, 98, 255, 0.02)", lineWidth: 2 as const,
    };
  }
  if (chartType === "bars") return { ...base, upColor: positive, downColor: negative, thinBars: false };
  if (chartType === "hollow") {
    return {
      ...base, upColor: "rgba(0, 0, 0, 0)", downColor: negative, wickUpColor: positive, wickDownColor: negative,
      borderVisible: true, borderUpColor: positive, borderDownColor: negative,
    };
  }
  return {
    ...base, upColor: positive, downColor: negative, wickUpColor: positive, wickDownColor: negative, borderVisible: false,
  };
}

function addPriceSeries(chart: IChartApi, chartType: ChartType, theme: Theme, settings: ReturnType<typeof resolvedChartSettings>, paneIndex: number = PRICE_PANE_INDEX): PriceSeries {
  const options = priceSeriesOptions(chartType, theme, settings);
  const family = seriesFamily(chartType);
  if (family === "bar") return chart.addSeries(BarSeries, options, paneIndex);
  if (family === "line") return chart.addSeries(LineSeries, options, paneIndex);
  if (family === "area") return chart.addSeries(AreaSeries, options, paneIndex);
  return chart.addSeries(CandlestickSeries, options, paneIndex);
}

function replacePriceSeries(chart: IChartApi, previous: PriceSeries, chartType: ChartType, theme: Theme, settings: ReturnType<typeof resolvedChartSettings>): PriceSeries {
  return replaceSeries<PriceSeries>(chart, previous, paneIndex => addPriceSeries(chart, chartType, theme, settings, paneIndex));
}

function reportTerminal(state: "progress" | "ready" | "failed") {
  if (window.parent !== window) window.parent.postMessage({ type: "workbench.terminal." + state }, location.origin);
}

function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target.closest('[role="dialog"]'));
}

function readStoredSize(key: string, fallback: number, min: number, max: number) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredSize(key: string, value: number) {
  try { sessionStorage.setItem(key, String(Math.round(value))); } catch { /* ignore storage limits */ }
}

function usePaneSize(key: string, fallback: number, min: number, max: number) {
  const [size, setSize] = useState(() => readStoredSize(key, fallback, min, max));
  function update(next: number) {
    const clamped = Math.min(max, Math.max(min, Math.round(next)));
    setSize(clamped);
    writeStoredSize(key, clamped);
  }
  return [size, update] as const;
}

function PaneResizer({ orientation, label, value, min, max, invert, onChange }: {
  orientation: "vertical" | "horizontal"; label: string; value: number; min: number; max: number;
  invert?: boolean; onChange(next: number): void;
}) {
  const drag = useRef<{ id: number; start: number; origin: number } | null>(null);
  const horizontal = orientation === "horizontal";

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start: horizontal ? event.clientY : event.clientX, origin: value };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const pos = horizontal ? event.clientY : event.clientX;
    const delta = (pos - current.start) * (invert ? -1 : 1);
    onChange(current.origin + delta);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 40 : 12;
    const incKey = horizontal ? (invert ? "ArrowUp" : "ArrowDown") : (invert ? "ArrowLeft" : "ArrowRight");
    const decKey = horizontal ? (invert ? "ArrowDown" : "ArrowUp") : (invert ? "ArrowRight" : "ArrowLeft");
    if (event.key === incKey) { event.preventDefault(); onChange(value + step); }
    else if (event.key === decKey) { event.preventDefault(); onChange(value - step); }
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className={horizontal ? "tv-resizer tv-resizer-h" : "tv-resizer tv-resizer-v"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    />
  );
}

function MarketClock() {
  const [text, setText] = useState(() => liveClock.format(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setText(liveClock.format(Date.now())), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="tv-footer-clock tv-num" title="美东时间 (America/New_York)">{text} ET</span>;
}

function rangeStartSeconds(range: QuickRangeId, latestSeconds: number) {
  if (range === "ALL") return null;
  if (range === "YTD") {
    const year = new Date(latestSeconds * 1000).getUTCFullYear();
    return Math.floor(Date.UTC(year, 0, 1) / 1000);
  }
  const spec = quickRanges.find(item => item.id === range);
  return spec ? latestSeconds - spec.days * daySeconds : null;
}

function formatReading(reading: IndicatorReading | undefined) {
  if (!reading) return null;
  if (reading.kind === "macd") {
    return (
      <span className="tv-study-vals tv-num">
        <span>{quotePrice(reading.macd)}</span>
        <span className="tv-muted">{quotePrice(reading.signal)}</span>
        <span className={quoteTone(reading.histogram)}>{quoteChange(reading.histogram)}</span>
      </span>
    );
  }
  if (reading.kind === "boll") {
    return (
      <span className="tv-study-vals tv-num">
        <span title="上轨">{quotePrice(reading.upper)}</span>
        <span className="tv-muted" title="中轨">{quotePrice(reading.middle)}</span>
        <span title="下轨">{quotePrice(reading.lower)}</span>
      </span>
    );
  }
  return <span className="tv-study-vals tv-num">{quotePrice(reading.value)}</span>;
}

function livePositionPnL(position: Position, livePrice?: number | null) {
  if (livePrice == null || !Number.isFinite(livePrice)) return position.pl ?? undefined;
  const mult = position.assetTypeLabel === "期权" ? 100 : 1;
  const sign = position.direction === "卖空" ? -1 : 1;
  return (livePrice - position.avgPrice) * Math.abs(position.qty) * mult * sign;
}

function useChartSelection(requestedSymbol: string) {
  const [selection, setSelection] = useState<ChartSelection>();
  const [readError, setReadError] = useState("");
  const [saveIssue, setSaveIssue] = useState<SaveIssue | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [useRequestedSymbol, setUseRequestedSymbol] = useState(true);
  const store = useRef<Awaited<ReturnType<typeof readChartPreferences>>["store"] | null>(null);

  useEffect(() => {
    let active = true;
    const identityLost = () => {
      active = false;
      store.current?.discard();
      store.current = null;
      setSelection(undefined);
    };
    window.addEventListener("terminal:identity-lost", identityLost);
    void readChartPreferences(issue => { if (active) setSaveIssue(issue); }).then(result => {
      if (!active) return;
      const saved = result.saved ?? defaultSelection;
      const symbol = (useRequestedSymbol ? requestedSymbol : "") || chartSymbolCode(saved.symbol) || defaultSelection.symbol;
      store.current = result.store;
      setSelection({ ...saved, symbol });
      setReadError("");
    }).catch(error => { if (active) setReadError(errorMessage(error)); });
    return () => {
      active = false;
      window.removeEventListener("terminal:identity-lost", identityLost);
      store.current?.leave();
      store.current = null;
    };
  }, [requestedSymbol, attempt, useRequestedSymbol]);

  function save(next: ChartSelection) {
    if (!store.current) return;
    store.current.set("chart", next);
    setSelection(next);
  }

  function reload() {
    if (saveIssue?.conflict) setUseRequestedSymbol(false);
    store.current?.discard();
    store.current = null;
    setSelection(undefined);
    setReadError("");
    setSaveIssue(null);
    setAttempt(value => value + 1);
  }

  return { selection, readError, saveIssue, save, reload, retry: () => void store.current?.retry() };
}

export function InvestmentPreview() {
  const [params] = useState(() => new URLSearchParams(location.search));
  const [theme, setTheme] = useState<Theme>(params.get("theme") === "dark" ? "dark" : "light");
  const requestedSymbol = chartSymbolCode(params.get("symbol") ?? "");
  const settings = useChartSelection(requestedSymbol);
  const tools = usePreviewLayout();
  const [stroke, setStroke] = useState<ActiveStroke>();
  const [selectedDrawingId, setSelectedDrawingId] = useState<string>();
  const [measuring, setMeasuring] = useState(false);
  const [magnet, setMagnet] = useState(false);
  const [hideDrawings, setHideDrawings] = useState(false);
  const [market, setMarket] = useState<{ status: MarketStatus; feed: PreviewMarket | null }>();
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [executions, setExecutions] = useState<Execution[]>();
  const [connection, setConnection] = useState<Connection>("connecting");
  const [watchlistOpen, setWatchlistOpen] = useState({ normal: true, compact: false });
  const [sideTool, setSideTool] = useState<"order" | "monitor" | null>(null);
  const [lastSideTab, setLastSideTab] = useState<SideTab>("watchlist");
  const [sideWidth, setSideWidth] = usePaneSize("workbench.tv.sideWidth", 296, 232, 480);
  const [detailsHeight, setDetailsHeight] = usePaneSize("workbench.tv.detailsHeight", 256, 150, 480);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [editingIndicatorId, setEditingIndicatorId] = useState<string | "new" | null>(null);
  const [rangeRequest, setRangeRequest] = useState<{ id: QuickRangeId; nonce: number }>();

  const [orderSeed, setOrderSeed] = useState<OrderDraftSeed>();
  const [monitorDraft, setMonitorDraft] = useState<MonitorDraft>();
  const [cancelTarget, setCancelTarget] = useState<ReviewedOrder>();
  const [tradingNotice, setTradingNotice] = useState<{ text: string; error?: boolean }>();
  const [reviewingOrder, setReviewingOrder] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const reviewRequest = useRef<AbortController | null>(null);
  const cancelPending = useRef(false);
  const cancelOpener = useRef<HTMLElement | null>(null);
  const orderNonce = useRef(0);

  const { symbol, resolution: savedResolution, session: savedSession } = settings.selection ?? defaultSelection;
  const night = market ? canShowNight(market.status, symbol) : false;
  const session = !night && (savedSession === "night" || savedSession === "equity24h") ? "regular" : savedSession;
  const enabled = Boolean(settings.selection);
  const provider = market?.status.provider;
  const resolution = fallbackIntraday(savedResolution, session, provider);
  const canTrade = Boolean(provider === "schwab" && market?.status.schwabConnected && !market.status.reauthorizationRequired);
  const feed = market?.feed ?? null;

  const trading = useTrading(canTrade);
  const [draftAccount, setDraftAccount] = useState<string>();
  if (draftAccount !== trading.state?.account) {
    setDraftAccount(trading.state?.account);
    setOrderSeed(undefined);
    setCancelTarget(undefined);
    setTradingNotice(undefined);
  }
  const activeQuotes = usePreviewQuotes(feed, enabled ? [symbol] : []);
  const currentQuote = activeQuotes.items?.get(symbol);

  useEffect(() => () => reviewRequest.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    let current: PreviewMarket | null = null;
    reportTerminal("progress");
    const identityLost = () => {
      controller.abort();
      current?.close();
      current = null;
      setMarket(undefined);
      setLocked(true);
      setError("登录用户已变更，请重新加载。");
      reportTerminal("failed");
    };
    const onError = (failure: unknown) => {
      if (controller.signal.aborted) return;
      setError(errorMessage(failure));
      reportTerminal("failed");
    };
    window.addEventListener("terminal:identity-lost", identityLost);
    void observeMarket(status => {
      current?.close();
      current = status.provider === "none" ? null : createPreviewMarket(status.provider);
      setMarket({ status, feed: current });
      setError("");
      if (!current) reportTerminal("ready");
    }, onError, controller.signal).catch(onError);
    return () => {
      controller.abort();
      current?.close();
      window.removeEventListener("terminal:identity-lost", identityLost);
    };
  }, [attempt]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const [hostAI, setHostAI] = useState({ show: false, open: false, busy: false });
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const sideMode = hostAI.show && hostAI.open && narrow ? "compact" : "normal";
  const sideTab = sideTool ?? (watchlistOpen[sideMode] ? "watchlist" : null);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const currentSymbol = locked ? undefined : settings.selection?.symbol;
  useEffect(() => {
    if (window.parent !== window) {
      window.parent.postMessage({ type: "workbench.terminal.symbol", symbol: currentSymbol }, location.origin);
    }
  }, [currentSymbol]);

  useEffect(() => {
    const receiveHostMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      if (event.data?.type === "workbench.theme") {
        if (event.data.theme === "light" || event.data.theme === "dark") setTheme(event.data.theme);
      } else if (event.data?.type === "workbench.ai-state") {
        setHostAI({
          show: event.data.showTrigger === true,
          open: event.data.open === true,
          busy: event.data.busy === true,
        });
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (window.parent === window || !isAIShortcut(event)) return;
      event.preventDefault();
      window.parent.postMessage({ type: "workbench.terminal.toggle-ai" }, location.origin);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", receiveHostMessage);
    if (window.parent !== window) {
      window.parent.postMessage({ type: "workbench.terminal.ai-sync" }, location.origin);
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", receiveHostMessage);
    };
  }, []);

  useEffect(() => {
    if (settings.readError) reportTerminal("failed");
  }, [settings.readError]);

  const activeStroke = stroke?.symbol === symbol && stroke.resolution === resolution ? stroke : undefined;
  const activeDrawingList = tools.layout?.drawings.filter(item =>
    item.symbol === symbol && (item.kind === "horizontal" || item.resolution === resolution)) ?? [];
  const selectedDrawing = !hideDrawings ? activeDrawingList.find(item => item.id === selectedDrawingId) : undefined;

  useEffect(() => {
    if (!activeStroke && !measuring && !selectedDrawing) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isEditableElement(event.target)) return;
      if (event.key === "Escape") {
        setStroke(undefined);
        setMeasuring(false);
        setSelectedDrawingId(undefined);
      } else if ((event.key === "Delete" || event.key === "Backspace") && selectedDrawing && tools.layout) {
        event.preventDefault();
        tools.save({ ...tools.layout, drawings: tools.layout.drawings.filter(item => item.id !== selectedDrawing.id) });
        setSelectedDrawingId(undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeStroke, measuring, selectedDrawing, tools]);

  function selectPeriod(nextResolution: Resolution) {
    const next = selectionForPeriod({ symbol, session, provider, nextResolution });
    if (resolution === nextResolution && session === next.session) return;
    setStroke(undefined);
    setMeasuring(false);
    setSelectedDrawingId(undefined);
    setRangeRequest(undefined);
    settings.save({ symbol, resolution: next.resolution, session: next.session });
  }

  function selectSymbol(code: string) {
    if (code === symbol) return;
    setMonitorDraft(undefined);
    if (!orderSeed?.original) {
      setOrderSeed(undefined);
      if (sideTab === "order") setTradingNotice({ text: "已切换至 " + code + "，请重新填写订单" });
    }
    setStroke(undefined);
    setMeasuring(false);
    setSelectedDrawingId(undefined);
    setRangeRequest(undefined);
    settings.save({
      symbol: code,
      resolution,
      session: !supportsNight(code) && (session === "night" || session === "equity24h") ? "regular" : session,
    });
  }

  function switchSideTab(tab: SideTab) {
    openSideTab(effectiveSideTab === tab ? null : tab);
  }

  function openSideTab(tab: SideTab | null) {
    if (tab) setLastSideTab(tab);
    // Keep active order and monitor drafts mounted when resizing across the breakpoint.
    if (tab === "order" || tab === "monitor") {
      setSideTool(tab);
      return;
    }
    setSideTool(null);
    setWatchlistOpen(current => ({ ...current, [sideMode]: tab === "watchlist" }));
  }

  function openOrderPanel(draft: Omit<OrderDraftSeed, "nonce">) {
    if (!canTrade) return;
    orderNonce.current += 1;
    setTradingNotice(undefined);
    setOrderSeed({ ...draft, nonce: orderNonce.current });
    openSideTab("order");
  }

  function addHorizontalAt(price: number) {
    if (!tools.layout || tools.layout.drawings.length >= maxDrawings) return;
    const drawing: LayoutDrawing = {
      id: layoutID(), symbol, resolution, color: "#2962ff", width: 1, style: "solid",
      kind: "horizontal", points: [{ price }],
    };
    tools.save({ ...tools.layout, drawings: [...tools.layout.drawings, drawing] });
    setSelectedDrawingId(drawing.id);
    if (hideDrawings) setHideDrawings(false);
  }

  function openMonitorFromPrice(price: number) {
    setMonitorDraft({ nonce: Date.now(), ...monitorThresholdAtPrice(price, currentQuote) });
    openSideTab("monitor");
  }

  async function reviewOrder(kind: "edit" | "cancel", orderId: string, trigger?: HTMLElement) {
    const { state } = trading;
    if (!state?.connected) return;
    const accountId = state.account;
    if (trigger) cancelOpener.current = trigger;
    const controller = new AbortController();
    reviewRequest.current?.abort();
    reviewRequest.current = controller;
    setReviewingOrder(true);
    setTradingNotice(undefined);
    try {
      const raw = await state.broker.orderForReview(accountId, orderId, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      const order = readReviewedOrder(raw, orderId, kind);
      if (kind === "edit") {
        orderInputFromReview(order);
        if (!controller.signal.aborted) {
          openOrderPanel({ symbol: order.orderLegCollection[0]!.instrument.symbol, original: order });
        }
      } else if (!controller.signal.aborted) {
        setCancelTarget(order);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setTradingNotice({ text: errorMessage(failure), error: true });
    } finally {
      if (!controller.signal.aborted) setReviewingOrder(false);
    }
  }

  async function confirmCancel(order: ReviewedOrder) {
    const { state } = trading;
    if (!state?.connected || cancelPending.current) return;
    cancelPending.current = true;
    setCanceling(true);
    setTradingNotice(undefined);
    try {
      await state.broker.cancelOrder(order.orderId, state.account, fresh => {
        const current = readReviewedOrder(fresh, order.orderId, "cancel");
        if (JSON.stringify(current) !== JSON.stringify(order)) throw new Error("订单已变化，请重新核对");
      });
      setTradingNotice({ text: "已提交撤单请求 · " + order.orderId });
    } catch (failure) {
      setTradingNotice({ text: errorMessage(failure), error: true });
    } finally {
      cancelPending.current = false;
      setCanceling(false);
      setCancelTarget(undefined);
    }
  }

  function applyQuickRange(rangeId: QuickRangeId) {
    const spec = quickRanges.find(item => item.id === rangeId);
    if (!spec || !enabled) return;
    const next = selectionForQuickRange({ symbol, session, provider, spec });
    setStroke(undefined);
    setMeasuring(false);
    setSelectedDrawingId(undefined);
    setRangeRequest(current => ({ id: rangeId, nonce: (current?.nonce ?? 0) + 1 }));
    if (resolution !== next.resolution || session !== next.session) {
      settings.save({ symbol, resolution: next.resolution, session: next.session });
    }
  }

  function toggleIndicatorVisibility(id: string) {
    if (!tools.layout) return;
    tools.save({
      ...tools.layout,
      indicators: tools.layout.indicators.map(item => item.id === id
        ? (item.visible === false ? { ...item, visible: undefined } : { ...item, visible: false })
        : item),
    });
  }

  function removeIndicatorInline(id: string) {
    if (!tools.layout) return;
    tools.save({
      ...tools.layout,
      indicators: tools.layout.indicators.filter(item => item.id !== id),
    });
    if (editingIndicatorId === id) setEditingIndicatorId(null);
  }

  function editIndicatorInline(id: string) {
    setEditingIndicatorId(id);
    setIndicatorsOpen(true);
  }

  function updateDrawing(updated: LayoutDrawing) {
    if (!tools.layout) return;
    tools.save({
      ...tools.layout,
      drawings: tools.layout.drawings.map(item => item.id === updated.id ? updated : item),
    });
  }

  function deleteDrawing(id: string) {
    if (!tools.layout) return;
    tools.save({
      ...tools.layout,
      drawings: tools.layout.drawings.filter(item => item.id !== id),
    });
    if (selectedDrawingId === id) setSelectedDrawingId(undefined);
  }

  if (locked) {
    return (
      <div className="tv-shell" style={{ padding: 16 }}>
        <Notice tone="danger" title={error} action={
          <Button type="button" variant="secondary" onClick={() => location.reload()}>重新加载</Button>
        } />
      </div>
    );
  }

  const effectiveSideTab: SideTab | null = sideTab === "order" && !canTrade ? "watchlist" : sideTab;
  const sideOpen = effectiveSideTab !== null;
  const marketKey = (provider ?? "none") + ":" + market?.status.overnightEnabled;
  const hasNotices = Boolean(error || settings.readError || settings.saveIssue || tools.readError || tools.saveIssue);
  const sessionOptions = sessions
    .filter(item => night || item.value === "regular" || item.value === "extended")
    .map(item => ({ value: item.value, label: "行情：" + item.name }));

  const normalizedSymbol = normalizeSymbol(symbol);
  const symbolPositions = canTrade
    ? (trading.snapshot?.positions.filter(item => normalizeSymbol(item.symbol) === normalizedSymbol) ?? [])
    : [];
  const symbolWorkingOrders = canTrade
    ? (trading.snapshot?.orders.filter(order => working(order.rawStatus) && normalizeSymbol(order.symbol) === normalizedSymbol) ?? [])
    : [];
  const activeAccount = trading.state?.accounts.find(entry => entry.id === trading.state?.account);

  function addAnchor(point: Anchor) {
    if (!activeStroke || !tools.layout || tools.layout.drawings.length >= maxDrawings) return;
    const { kind, first } = activeStroke;
    if (kind !== "horizontal" && !first) {
      setStroke({ ...activeStroke, first: point });
      return;
    }
    if (first?.time === point.time) return;
    const base = { id: layoutID(), symbol, resolution, color: "#2962ff", width: 1, style: "solid" } as const;
    const drawing: LayoutDrawing = kind === "horizontal"
      ? { ...base, kind, points: [{ price: point.price }] }
      : { ...base, kind, points: [first!, point] };
    tools.save({ ...tools.layout, drawings: [...tools.layout.drawings, drawing] });
    setSelectedDrawingId(drawing.id);
    setStroke(undefined);
    if (hideDrawings) setHideDrawings(false);
  }

  const connLabel = connection === "ready" ? "实时" : connection === "disconnected" ? "重连中" : "连接中";
  const bodyStyle = { "--tv-side-w": sideWidth + "px" } as CSSProperties;
  const detailsStyle = { "--tv-details-h": detailsHeight + "px" } as CSSProperties;

  return (
    <main className="tv-shell">
      <header className="tv-header">
        <div className="tv-header-group">
          <SymbolSearch key={marketKey} feed={enabled ? feed : null} symbol={symbol}
            provider={provider === "none" ? undefined : provider} onSelect={selectSymbol} />
          <div className="tv-sep" />
          <Select className="tv-select tv-period-menu" aria-label="周期" value={resolution} disabled={!enabled}
            options={periods.map(item => ({ value: item.value, label: item.name }))}
            onValueChange={value => {
              const item = periods.find(period => period.value === value);
              if (item) selectPeriod(item.value);
            }} />
          <div className="tv-header-group tv-period-buttons" role="group" aria-label="周期">
            {periods.map(item => {
              const next = selectionForPeriod({ symbol, session, provider, nextResolution: item.value });
              return (
              <button
                key={item.value}
                type="button"
                className="tv-tool-btn"
                title={next.sessionSwitched ? item.name + "（将切换至常规时段）" : item.name}
                aria-label={next.sessionSwitched ? item.name + "（将切换至常规时段）" : item.name}
                aria-pressed={resolution === item.value}
                disabled={!enabled}
                onClick={() => selectPeriod(item.value)}
              >
                {item.short}
              </button>
              );
            })}
          </div>
          <div className="tv-sep" />
          <IndicatorsDialog
            layout={tools.layout}
            disabled={!enabled}
            open={indicatorsOpen}
            onOpenChange={setIndicatorsOpen}
            editingId={editingIndicatorId}
            onEditingIdChange={setEditingIndicatorId}
            onSave={next => { setStroke(undefined); tools.save(next); }}
          />
          <div className="tv-sep" />
          <ChartTypeMenu
            value={resolvedChartType(tools.layout?.chartType)}
            disabled={!enabled || !tools.layout}
            onChange={chartType => {
              if (!tools.layout) return;
              tools.save({ ...tools.layout, chartType });
            }}
          />
          <ChartSettingsDialog
            settings={resolvedChartSettings(tools.layout?.chartSettings)}
            disabled={!enabled || !tools.layout}
            onChange={chartSettings => {
              if (!tools.layout) return;
              tools.save({ ...tools.layout, chartSettings: { ...tools.layout.chartSettings, ...chartSettings } });
            }}
          />
        </div>

        <div className="tv-header-group">
          <Select
            className="tv-select tv-session-menu"
            aria-label="行情时段"
            disabled={!enabled}
            value={session}
            options={sessionOptions}
            onValueChange={next => {
              const option = sessions.find(item => item.value === next);
              if (!option) return;
              setStroke(undefined);
              setMeasuring(false);
              setSelectedDrawingId(undefined);
              setRangeRequest(undefined);
              settings.save({
                symbol,
                session: option.value,
                resolution: fallbackIntraday(resolution, option.value, provider),
              });
            }}
          />
          {feed && (
            <span className="tv-conn" data-state={connection} role="status" title={"行情连接：" + connLabel}>
              <span className="tv-conn-dot" aria-hidden="true" />
              <span>{connLabel}</span>
            </span>
          )}
          <div className="tv-sep" />
          <button
            type="button"
            className="tv-tool-btn tv-tool-btn-icon"
            title={sideOpen ? "隐藏右侧栏" : "显示右侧栏"}
            aria-label={sideOpen ? "隐藏右侧栏" : "显示右侧栏"}
            aria-pressed={sideOpen}
            onClick={() => openSideTab(sideOpen ? null : (lastSideTab === "order" && !canTrade ? "watchlist" : lastSideTab))}
          >
            <PanelRight size={15} />
          </button>
          {hostAI.show && (
            <>
              <div className="tv-sep" />
              <button
                type="button"
                className="tv-tool-btn tv-ai-btn"
                data-ai-trigger=""
                title={`${hostAI.open ? "收起 AI" : "打开 AI"} (${aiShortcut.label})`}
                aria-label={
                  hostAI.open ? "收起 AI 工作区" : hostAI.busy ? "打开 AI 工作区（回复生成中）" : "打开 AI 工作区"
                }
                aria-expanded={hostAI.open}
                aria-keyshortcuts={aiShortcut.ariaKeyShortcuts}
                onClick={() => window.parent.postMessage({ type: "workbench.terminal.toggle-ai" }, location.origin)}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>AI</span>
                {!hostAI.open && hostAI.busy && <span className="tv-ai-dot" aria-hidden="true" />}
              </button>
            </>
          )}
        </div>
      </header>

      {hasNotices && (
        <div className="tv-notices">
          {error && <Notice tone="danger" title="无法读取行情源" action={
            <Button type="button" variant="secondary" size="sm" onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新读取</Button>
          }>{error}</Notice>}
          {settings.readError && <Notice tone="danger" title="无法读取图表偏好" action={
            <Button type="button" variant="secondary" size="sm" onClick={settings.reload}>重新读取</Button>
          }>{settings.readError}</Notice>}
          {settings.saveIssue && <SaveFeedback issue={settings.saveIssue} title="图表偏好未保存" retry={settings.retry} reload={settings.reload} />}
          {tools.readError && <Notice tone="danger" title="无法读取图表布局" action={
            <Button type="button" size="sm" variant="secondary" onClick={tools.reload}>重新读取</Button>
          }>{tools.readError}</Notice>}
          {tools.saveIssue && <SaveFeedback issue={tools.saveIssue} title="图表布局未保存" retry={tools.retry} reload={tools.reload} />}
        </div>
      )}

      <div className="tv-body" data-side={sideOpen ? "open" : "closed"} style={bodyStyle}>
        <DrawingRail
          layout={tools.layout}
          symbol={symbol}
          plotReady={Boolean(feed && enabled)}
          activeKind={activeStroke?.kind}
          measuring={measuring}
          magnet={magnet}
          hideDrawings={hideDrawings}
          onSave={next => { setStroke(undefined); tools.save(next); }}
          onArm={kind => {
            setMeasuring(false);
            setSelectedDrawingId(undefined);
            setHideDrawings(false);
            setStroke({ kind, symbol, resolution });
          }}
          onToggleMeasure={() => {
            setStroke(undefined);
            setSelectedDrawingId(undefined);
            setMeasuring(value => !value);
          }}
          onToggleMagnet={() => setMagnet(value => !value)}
          onToggleHideDrawings={() => {
            setSelectedDrawingId(undefined);
            setHideDrawings(value => !value);
          }}
          onCancelDrawing={() => { setStroke(undefined); setMeasuring(false); }}
        />

        <div className="tv-center">
          <div className="tv-stage">
            {provider === "none" && <div role="status" className="tv-empty-state">暂无可用行情源</div>}
            {!market && !error && <div role="status" className="tv-empty-state">正在读取行情源…</div>}
            {!enabled && !settings.readError && market && provider !== "none" && (
              <div role="status" className="tv-empty-state">正在读取图表偏好…</div>
            )}
            {feed && enabled && provider && provider !== "none" && (
              <MarketChart
                key={marketKey}
                provider={provider}
                feed={feed}
                selection={{ symbol, resolution, session }}
                theme={theme}
                quote={currentQuote}
                canTrade={canTrade}
                positions={symbolPositions}
                workingOrders={symbolWorkingOrders}
                executions={canTrade ? executions : undefined}
                layout={tools.layout ?? emptyLayout}
                activeStroke={activeStroke}
                measuring={measuring}
                magnet={magnet}
                hideDrawings={hideDrawings}
                selectedDrawing={selectedDrawing}
                rangeRequest={rangeRequest}
                onQuickRange={applyQuickRange}
                chartType={resolvedChartType(tools.layout?.chartType)}
                chartSettings={resolvedChartSettings(tools.layout?.chartSettings)}
                canAddLine={Boolean(tools.layout) && (tools.layout?.drawings.length ?? 0) < maxDrawings}
                onChartSettings={chartSettings => {
                  if (!tools.layout) return;
                  tools.save({ ...tools.layout, chartSettings: { ...tools.layout.chartSettings, ...chartSettings } });
                }}
                onQuickTrade={(side, price) => openOrderPanel({ symbol, side, type: 1, limitPrice: price })}
                onAddHorizontal={addHorizontalAt}
                onAddMonitor={openMonitorFromPrice}
                onClosePosition={pos => {
                  const isShort = pos.direction === "卖空";
                  const isOption = pos.assetTypeLabel === "期权";
                  openOrderPanel({
                    symbol: normalizeSymbol(pos.symbol),
                    side: isShort ? 1 : -1,
                    isClose: isShort || isOption,
                    type: 1,
                    qty: Math.abs(pos.qty),
                    limitPrice: currentQuote?.v.lp ?? pos.marketPrice ?? undefined,
                  });
                }}
                onEditOrder={id => void reviewOrder("edit", id)}
                onCancelOrder={(id, target) => void reviewOrder("cancel", id, target)}
                onToggleIndicator={toggleIndicatorVisibility}
                onEditIndicator={editIndicatorInline}
                onRemoveIndicator={removeIndicatorInline}
                onSelectDrawing={setSelectedDrawingId}
                onUpdateDrawing={updateDrawing}
                onDeleteDrawing={deleteDrawing}
                onCancelDrawing={() => { setStroke(undefined); setMeasuring(false); }}
                onConnectionChange={setConnection}
                onAnchor={activeStroke ? addAnchor : undefined}
              />
            )}
          </div>
          {canTrade && (
            <TradingDock
              trading={trading}
              symbol={symbol}
              notice={tradingNotice}
              reviewing={reviewingOrder}
              onSelectSymbol={selectSymbol}
              onExecutions={setExecutions}
              onOpenOrder={openOrderPanel}
              onEditOrder={id => void reviewOrder("edit", id)}
              onCancelOrder={(id, target) => void reviewOrder("cancel", id, target)}
            />
          )}
        </div>

        {sideOpen && (
          <>
            <PaneResizer
              orientation="vertical"
              label="调整右侧栏宽度"
              value={sideWidth}
              min={232}
              max={480}
              invert
              onChange={setSideWidth}
            />
            <aside className="tv-side" aria-label="终端侧栏" style={detailsStyle}>
              {effectiveSideTab === "watchlist" && (
                <>
                  <WatchlistsPanel feed={feed} symbol={enabled ? symbol : ""} onSelect={selectSymbol} />
                  {enabled && (
                    <>
                      <PaneResizer
                        orientation="horizontal"
                        label="调整报价详情高度"
                        value={detailsHeight}
                        min={150}
                        max={480}
                        invert
                        onChange={setDetailsHeight}
                      />
                      <QuoteDetails
                        symbol={symbol}
                        quote={currentQuote}
                        error={activeQuotes.error}
                        loading={Boolean(feed && !currentQuote)}
                        onRetry={activeQuotes.retry}
                        onOpenMonitor={() => openSideTab("monitor")}
                      />
                    </>
                  )}
                </>
              )}
              {effectiveSideTab === "order" && canTrade && (
                <OrderPanel
                  trading={trading}
                  symbol={symbol}
                  quote={currentQuote}
                  seed={orderSeed}
                  notice={tradingNotice}
                  onClearEdit={() => setOrderSeed(undefined)}
                  onResult={setTradingNotice}
                />
              )}
              {effectiveSideTab === "monitor" && (
                <MonitorSidePanel key={symbol} needsAuth={Boolean(market && (!market.status.schwabConnected || market.status.reauthorizationRequired))} symbol={symbol} onSelectSymbol={selectSymbol} draft={monitorDraft} />
              )}
            </aside>
          </>
        )}

        <nav className="tv-widget-bar" aria-label="右侧工具栏">
          <button
            type="button"
            className="tv-widget-btn"
            title="自选与报价详情"
            aria-label="自选与报价详情"
            aria-pressed={effectiveSideTab === "watchlist"}
            onClick={() => switchSideTab("watchlist")}
          >
            <Bookmark size={17} />
          </button>
          {canTrade && (
            <button
              type="button"
              className="tv-widget-btn"
              title="下单面板"
              aria-label="下单面板"
              aria-pressed={effectiveSideTab === "order"}
              onClick={() => switchSideTab("order")}
            >
              <ArrowLeftRight size={17} />
            </button>
          )}
          <button
            type="button"
            className="tv-widget-btn"
            title="价格监控"
            aria-label="价格监控"
            aria-pressed={effectiveSideTab === "monitor"}
            onClick={() => switchSideTab("monitor")}
          >
            <Bell size={17} />
          </button>
        </nav>
      </div>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="撤销订单"
        busy={canceling}
        confirmLabel="确认撤单"
        busyLabel="提交中…"
        description={cancelTarget ? [
          activeAccount?.name ?? "", "订单 " + cancelTarget.orderId,
          ...cancelTarget.orderLegCollection.map(leg => [
            leg.instrument.symbol, orderInstructions[leg.instruction] ?? leg.instruction, leg.quantity ?? "—",
          ].join(" · ")),
        ].filter(Boolean).join("\n") : undefined}
        onCancel={() => setCancelTarget(undefined)}
        onClosed={() => { if (cancelOpener.current?.isConnected) cancelOpener.current.focus(); }}
        onConfirm={() => { if (cancelTarget) void confirmCancel(cancelTarget); }}
      />
    </main>
  );
}

function TradingDock({
  trading, symbol, notice, reviewing,
  onSelectSymbol, onExecutions, onOpenOrder, onEditOrder, onCancelOrder,
}: {
  trading: TradingController;
  symbol: string;
  notice?: { text: string; error?: boolean };
  reviewing: boolean;
  onSelectSymbol(symbol: string): void;
  onExecutions(rows: Execution[] | undefined): void;
  onOpenOrder(draft: Omit<OrderDraftSeed, "nonce">): void;
  onEditOrder(orderId: string): void;
  onCancelOrder(orderId: string, trigger: HTMLElement): void;
}) {
  const [size, setSize] = useState<"closed" | "open" | "tall">("closed");
  const [started, setStarted] = useState(false);
  const [dockHeight, setDockHeight] = usePaneSize("workbench.tv.dockHeight", 248, 140, 560);

  function openDock() {
    setStarted(true);
    setSize("open");
  }

  const dockStyle = size === "open" ? { "--tv-dock-h": dockHeight + "px" } as CSSProperties : undefined;
  const posCount = trading.snapshot?.positions.length;
  const workCount = trading.snapshot?.orders.filter(order => working(order.rawStatus)).length;

  return (
    <>
      {size !== "closed" && (
        <PaneResizer
          orientation="horizontal"
          label="调整交易面板高度"
          value={dockHeight}
          min={140}
          max={560}
          invert
          onChange={next => {
            if (size === "tall") setSize("open");
            setDockHeight(next);
          }}
        />
      )}
      <section className="tv-dock" data-size={size} style={dockStyle} aria-label="交易面板">
        {size === "closed" ? (
          <div className="tv-dock-bar">
            <div className="tv-dock-tabs">
              <button type="button" className="tv-dock-tab" onClick={openDock}>
                <span>交易面板 · Schwab</span>
                {posCount != null && <span className="tv-muted tv-num">持仓 {posCount}</span>}
                {workCount != null && workCount > 0 && <span className="tv-muted tv-num">· 挂单 {workCount}</span>}
              </button>
            </div>
            <div className="tv-dock-meta">
              {trading.snapshot?.balances && (
                <div className="tv-dock-balances" aria-label="账户余额">
                  <div><span>净值</span><strong>{quotePrice(trading.snapshot.balances.equity)}</strong></div>
                  <div><span>购买力</span><strong>{quotePrice(trading.snapshot.balances.buyingPower)}</strong></div>
                </div>
              )}
              <button
                type="button"
                className="tv-icon-btn"
                title="展开交易面板"
                aria-label="展开交易面板"
                onClick={openDock}
              >
                <ChevronUp size={16} />
              </button>
            </div>
          </div>
        ) : (
          started && (
            <Suspense fallback={<p className="tv-dock-msg" role="status">正在加载交易面板…</p>}>
              <TradingPanel
                trading={trading}
                symbol={symbol}
                tall={size === "tall"}
                notice={notice}
                reviewing={reviewing}
                onToggleTall={() => setSize(current => current === "tall" ? "open" : "tall")}
                onCollapse={() => setSize("closed")}
                onSelectSymbol={onSelectSymbol}
                onExecutions={onExecutions}
                onOpenOrder={onOpenOrder}
                onEditOrder={onEditOrder}
                onCancelOrder={onCancelOrder}
              />
            </Suspense>
          )
        )}
      </section>
    </>
  );
}

function MarketChart({
  provider, feed, selection: { symbol, resolution, session }, theme, quote, canTrade,
  positions, workingOrders, layout, executions, activeStroke, measuring, magnet, hideDrawings,
  selectedDrawing, rangeRequest, chartType, chartSettings, canAddLine,
  onQuickRange, onQuickTrade, onAddHorizontal, onAddMonitor, onChartSettings, onClosePosition, onEditOrder, onCancelOrder,
  onToggleIndicator, onEditIndicator, onRemoveIndicator,
  onSelectDrawing, onUpdateDrawing, onDeleteDrawing, onCancelDrawing, onConnectionChange, onAnchor,
}: {
  provider: Provider; feed: PreviewMarket; selection: ChartSelection; theme: Theme;
  quote?: PreviewQuote; canTrade: boolean; positions: Position[]; workingOrders: OrderRow[];
  layout: PreviewLayout; executions?: Execution[];
  activeStroke?: ActiveStroke; measuring: boolean; magnet: boolean; hideDrawings: boolean;
  selectedDrawing?: LayoutDrawing;
  rangeRequest?: { id: QuickRangeId; nonce: number };
  chartType: ChartType; chartSettings: ReturnType<typeof resolvedChartSettings>; canAddLine: boolean;
  onQuickRange(id: QuickRangeId): void;
  onQuickTrade(side: 1 | -1, price?: number): void;
  onAddHorizontal(price: number): void;
  onAddMonitor(price: number): void;
  onChartSettings(patch: ChartSettings): void;
  onClosePosition(position: Position): void;
  onEditOrder(orderId: string): void;
  onCancelOrder(orderId: string, trigger: HTMLElement): void;
  onToggleIndicator(id: string): void; onEditIndicator(id: string): void; onRemoveIndicator(id: string): void;
  onSelectDrawing(id: string | undefined): void;
  onUpdateDrawing(drawing: LayoutDrawing): void;
  onDeleteDrawing(id: string): void;
  onCancelDrawing(): void; onConnectionChange(state: Connection): void; onAnchor?(point: Anchor): void;
}) {
  const chartElement = useRef<HTMLDivElement>(null);
  const drawing = useRef<Drawing | null>(null);
  const indicatorLayer = useRef<ReturnType<typeof attachIndicators> | null>(null);
  const earlier = useRef<((targetFrom?: number) => void) | null>(null);
  const orderedBarsRef = useRef<Bar[]>([]);
  const barsByTime = useRef<Map<Time, BarWithPrev>>(new Map());
  const pointerStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragSession = useRef<{
    id: number;
    handle: 0 | 1 | "body";
    originDrawing: LayoutDrawing;
    originAnchor: Anchor;
    latest?: LayoutDrawing;
    moved: boolean;
  } | null>(null);
  const onConnectionRef = useRef(onConnectionChange);
  const pendingRange = useRef<QuickRangeId | null>(null);
  const oldestSourceMs = useRef<number | undefined>(undefined);
  useEffect(() => { onConnectionRef.current = onConnectionChange; }, [onConnectionChange]);

  const [view, setView] = useState<ChartView>({ loading: true });
  const [hovered, setHovered] = useState<BarWithPrev>();
  const [studyData, setStudyData] = useState<Map<string, Map<Time, IndicatorReading>>>(() => new Map());
  const [offLatest, setOffLatest] = useState(false);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [attempt, setAttempt] = useState(0);
  const [hoverAnchor, setHoverAnchor] = useState<Anchor>();
  const [measureDraft, setMeasureDraft] = useState<{ first: Anchor; current: Anchor; locked: boolean }>();
  const [dragDraft, setDragDraft] = useState<LayoutDrawing>();
  const [seriesVersion, setSeriesVersion] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; price: number }>();
  const [volumeLegendTop, setVolumeLegendTop] = useState<number>();
  const familyRef = useRef(seriesFamily(chartType));
  const chartTypeRef = useRef(chartType);
  useEffect(() => { chartTypeRef.current = chartType; }, [chartType]);

  const daily = isLongPeriod(resolution);
  const scaleMode = chartSettings.scaleMode;
  const autoScale = chartSettings.autoScale;

  useEffect(() => {
    if (!chartElement.current) return;
    const chart = createChart(chartElement.current, {
      autoSize: true,
      crosshair: { mode: CrosshairMode.Normal },
      layout: { attributionLogo: true },
      timeScale: { rightOffset: 6, borderVisible: true },
      rightPriceScale: { borderVisible: true },
    });
    const candles = addPriceSeries(chart, chartType, theme, chartSettings);
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false,
    }, 1);
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0 } });
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.04 } });
    applyPriceVolumeStretch(chart);
    drawing.current = { chart, candles, volume, heikinBars: [] };
    familyRef.current = seriesFamily(chartType);
    chart.subscribeCrosshairMove(param => {
      setHovered(param.time !== undefined ? barsByTime.current.get(param.time) : undefined);
    });
    return () => {
      indicatorLayer.current?.dispose();
      indicatorLayer.current = null;
      drawing.current = null;
      chart.remove();
    };
    // The chart instance is created once; series, theme and settings are updated in later effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const dark = theme === "dark";
    const strong = chartSettings.gridContrast === "strong";
    const gridColor = dark ? (strong ? "#2a2e39" : "#1f2430") : (strong ? "#d8dee8" : "#f0f3fa");
    drawing.current?.chart.applyOptions({
      layout: { background: { color: dark ? "#131722" : "#ffffff" }, textColor: dark ? "#b2b5be" : "#131722" },
      grid: {
        vertLines: { color: gridColor, visible: chartSettings.grid },
        horzLines: { color: gridColor, visible: chartSettings.grid },
      },
      rightPriceScale: { borderColor: dark ? "#2a2e39" : "#e0e3eb" },
      timeScale: { borderColor: dark ? "#2a2e39" : "#e0e3eb" },
      crosshair: {
        vertLine: { color: dark ? "#758696" : "#9598a1", labelBackgroundColor: dark ? "#2a2e39" : "#131722" },
        horzLine: { color: dark ? "#758696" : "#9598a1", labelBackgroundColor: dark ? "#2a2e39" : "#131722" },
      },
    });
  }, [theme, chartSettings.grid, chartSettings.gridContrast]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const family = seriesFamily(chartType);
    if (familyRef.current !== family) {
      renderer.candles = replacePriceSeries(renderer.chart, renderer.candles, chartType, theme, chartSettings);
      applyPriceVolumeStretch(renderer.chart);
      familyRef.current = family;
      setSeriesVersion(value => value + 1);
    } else {
      renderer.candles.applyOptions(priceSeriesOptions(chartType, theme, chartSettings));
    }
    const bars = orderedBarsRef.current;
    setPriceData(renderer, bars, chartType);
    // Primitive fields are listed so a new settings object does not rebuild the series.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartType, theme, chartSettings.lastPriceLine, chartSettings.precision]);

  useEffect(() => {
    const mode = scaleMode === "percent"
      ? PriceScaleMode.Percentage
      : scaleMode === "log" ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal;
    drawing.current?.chart.priceScale("right").applyOptions({ mode, autoScale });
  }, [scaleMode, autoScale]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const layer = attachIndicators(
      renderer.chart,
      renderer.candles,
      layout.indicators,
      () => orderedBarsRef.current,
      daily,
      setStudyData,
    );
    indicatorLayer.current = layer;
    return () => {
      if (indicatorLayer.current !== layer) return;
      layer.dispose();
      indicatorLayer.current = null;
    };
  }, [layout.indicators, daily, seriesVersion]);

  const activeShapes = layout.drawings
    .filter(item => item.symbol === symbol && (item.kind === "horizontal" || item.resolution === resolution))
    .map(item => (dragDraft && dragDraft.id === item.id ? dragDraft : item));

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const shapes = layout.drawings
      .filter(item => item.symbol === symbol && (item.kind === "horizontal" || item.resolution === resolution))
      .map(item => (dragDraft && dragDraft.id === item.id ? dragDraft : item));
    const preview: DrawingPreview | undefined = activeStroke && hoverAnchor
      ? { kind: activeStroke.kind, first: activeStroke.first, current: hoverAnchor }
      : undefined;
    let measure: MeasureSpan | undefined;
    if (measuring && measureDraft) {
      const tMin = Math.min(measureDraft.first.time, measureDraft.current.time);
      const tMax = Math.max(measureDraft.first.time, measureDraft.current.time);
      let barsCount = 0;
      for (const time of barsByTime.current.keys()) {
        if (typeof time === "number" && time >= tMin && time <= tMax) barsCount++;
      }
      measure = { first: measureDraft.first, current: measureDraft.current, barsCount: Math.max(1, barsCount) };
    }
    const dispose = attachDrawings(renderer.chart, renderer.candles, shapes, {
      hidden: hideDrawings,
      selectedId: selectedDrawing?.id,
      preview,
      measure,
    });
    return () => { if (drawing.current === renderer) dispose(); };
  }, [layout.drawings, symbol, resolution, dragDraft, hideDrawings, selectedDrawing?.id, activeStroke, hoverAnchor, measuring, measureDraft, seriesVersion]);

  const quoteLastPrice = quote?.s === "ok" ? quote.v.lp : undefined;
  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer || !canTrade) return;
    const lines: IPriceLine[] = [];
    for (const pos of positions) {
      if (!Number.isFinite(pos.avgPrice) || pos.avgPrice <= 0) continue;
      const pnl = livePositionPnL(pos, quoteLastPrice);
      const pnlText = pnl != null ? ` · ${quoteChange(pnl)}` : "";
      lines.push(renderer.candles.createPriceLine({
        price: pos.avgPrice,
        color: "#2962ff",
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `${pos.direction} ${quoteNumber(Math.abs(pos.qty))}${pnlText}`,
      }));
    }
    for (const order of workingOrders) {
      const price = order.limitPrice ?? order.stopPrice;
      if (price == null || !Number.isFinite(price) || price <= 0) continue;
      const typeName = orderTypeLabels[order.rawType ?? ""] ?? "";
      const sideName = order.side === 1 ? "买" : "卖";
      lines.push(renderer.candles.createPriceLine({
        price,
        color: order.side === 1 ? positive : negative,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `${typeName}${sideName} ${quoteNumber(order.qty)}`,
      }));
    }
    return () => {
      if (drawing.current !== renderer) return;
      for (const line of lines) renderer.candles.removePriceLine(line);
    };
  }, [canTrade, positions, workingOrders, quoteLastPrice]);

  useEffect(() => {
    if (!rangeRequest) return;
    pendingRange.current = rangeRequest.id;
    const renderer = drawing.current;
    const latest = view.last;
    if (!renderer || !latest || view.loading) return;
    const latestSec = chartTime(latest.time);
    const fromSec = rangeStartSeconds(rangeRequest.id, latestSec);
    if (fromSec === null) {
      renderer.chart.timeScale().fitContent();
      pendingRange.current = null;
      return;
    }
    const oldestMs = oldestSourceMs.current ?? orderedBarsRef.current[0]?.time;
    const oldestSec = oldestMs === undefined ? latestSec : chartTime(oldestMs);
    if (oldestSec > fromSec && !view.oldest) {
      earlier.current?.(fromSec);
      return;
    }
    renderer.chart.timeScale().setVisibleRange({
      from: Math.max(oldestSec, fromSec) as UTCTimestamp,
      to: latestSec,
    });
    pendingRange.current = null;
  }, [rangeRequest, view.last, view.loading, view.oldest]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer || !executions?.length || session === "night") return;
    const fills = executions.filter(fill => normalizeSymbol(fill.symbol) === symbol).map(fill => ({
      ...fill, candleTime: chartTime((isLongPeriod(resolution) ? futuBarTime : getBucketTime)(resolution, fill.time * 1000)),
    })).sort((a, b) => a.candleTime - b.candleTime);
    if (!fills.length) return;
    const { candles } = renderer;
    const markers = createSeriesMarkers(candles, [], { autoScale: false });
    let populated = new Set<Time>();
    const show = () => {
      populated = new Set(candles.data().map(bar => bar.time));
      markers.setMarkers(fills.filter(fill => populated.has(fill.candleTime)).map(fill => ({
        time: fill.candleTime, id: fill.id, price: fill.price, position: "atPriceMiddle",
        shape: fill.side === 1 ? "arrowUp" : "arrowDown", color: fill.side === 1 ? "#2962ff" : "#cc6218",
      })));
    };
    const onData = (scope: "full" | "update") => {
      if (scope === "full") { show(); return; }
      const latestBar = orderedBarsRef.current.at(-1);
      if (!latestBar) return;
      const latest = chartTime(latestBar.time);
      if (!populated.has(latest) && fills.some(fill => fill.candleTime === latest)) show();
    };
    show();
    candles.subscribeDataChanged(onData);
    return () => {
      if (renderer !== drawing.current) return;
      candles.unsubscribeDataChanged(onData);
      markers.detach();
    };
  }, [executions, symbol, resolution, session, seriesVersion]);

  function resolvePointer(event: { clientX: number; clientY: number }) {
    const renderer = drawing.current;
    if (!renderer) return null;
    const { chart, candles } = renderer;
    const pane = chart.panes()[0]?.getHTMLElement()?.getBoundingClientRect();
    if (!pane) return null;
    const x = event.clientX - pane.left - chart.priceScale("left").width();
    const y = event.clientY - pane.top;
    const scale = chart.timeScale();
    const width = scale.width();
    const height = pane.height;
    if (x < 0 || x >= width || y < 0 || y >= height) return null;
    const time = scale.coordinateToTime(x);
    const rawPrice = candles.coordinateToPrice(y);
    if (typeof time !== "number" || rawPrice == null || !Number.isFinite(rawPrice)) return null;
    let price: number = rawPrice;
    if (magnet) {
      const entry = barsByTime.current.get(time)?.bar;
      if (entry) {
        const candidates = [entry.open, entry.high, entry.low, entry.close];
        let best = price;
        let bestDist = Infinity;
        for (const c of candidates) {
          const cy = candles.priceToCoordinate(c);
          if (cy !== null && Math.abs(cy - y) < bestDist) {
            bestDist = Math.abs(cy - y);
            best = c;
          }
        }
        price = best;
      }
    }
    return { x, y, width, height, anchor: { time, price: Number(price.toFixed(6)) } };
  }

  function openContextMenu(clientX: number, clientY: number) {
    if (activeStroke || measuring) return;
    const pt = resolvePointer({ clientX, clientY });
    if (!pt) return;
    setContextMenu({
      x: Math.min(clientX, window.innerWidth - 220),
      y: Math.min(clientY, window.innerHeight - 280),
      price: pt.anchor.price,
    });
  }

  const openContextMenuRef = useRef(openContextMenu);
  useEffect(() => { openContextMenuRef.current = openContextMenu; });
  useEffect(() => {
    const el = chartElement.current;
    if (!el) return;
    const onContextMenu = (event: globalThis.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      openContextMenuRef.current(event.clientX, event.clientY);
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.button !== 2) return;
      event.preventDefault();
      event.stopPropagation();
      openContextMenuRef.current(event.clientX, event.clientY);
    };
    const inChart = (event: globalThis.MouseEvent) => {
      const rect = el.getBoundingClientRect();
      return el.contains(event.target as Node) || (
        event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom
      );
    };
    const onDocMenu = (event: globalThis.MouseEvent) => {
      if (!inChart(event)) return;
      onContextMenu(event);
    };
    const onDocPointer = (event: globalThis.PointerEvent) => {
      if (event.button !== 2 || !inChart(event)) return;
      onPointerDown(event);
    };
    el.addEventListener("contextmenu", onContextMenu, { capture: true });
    el.addEventListener("pointerdown", onPointerDown, { capture: true });
    document.addEventListener("contextmenu", onDocMenu, { capture: true });
    document.addEventListener("pointerdown", onDocPointer, { capture: true });
    return () => {
      el.removeEventListener("contextmenu", onContextMenu, { capture: true });
      el.removeEventListener("pointerdown", onPointerDown, { capture: true });
      document.removeEventListener("contextmenu", onDocMenu, { capture: true });
      document.removeEventListener("pointerdown", onDocPointer, { capture: true });
    };
  }, []);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const update = () => {
      const pane = renderer.chart.panes()[1]?.getHTMLElement();
      const stage = chartElement.current?.parentElement;
      if (!pane || !stage) return;
      setVolumeLegendTop(pane.getBoundingClientRect().top - stage.getBoundingClientRect().top + 6);
    };
    update();
    const observer = new ResizeObserver(update);
    const pane = renderer.chart.panes()[1]?.getHTMLElement();
    if (pane) observer.observe(pane);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [seriesVersion, view.last, layout.indicators]);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    pointerStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (onAnchor || measuring || hideDrawings) return;
    const pt = resolvePointer(event);
    const renderer = drawing.current;
    if (!pt || !renderer) return;
    const hit = hitTestDrawing(renderer.chart, renderer.candles, activeShapes, pt.x, pt.y, pt.width, pt.height);
    if (!hit) return;
    const found = activeShapes.find(item => item.id === hit.id);
    if (!found) return;
    onSelectDrawing(found.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    renderer.chart.applyOptions({ handleScroll: false, handleScale: false });
    dragSession.current = { id: event.pointerId, handle: hit.handle, originDrawing: found, originAnchor: pt.anchor, moved: false };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const pt = resolvePointer(event);
    if (!pt) return;
    if (dragSession.current && dragSession.current.id === event.pointerId) {
      const sessionDrag = dragSession.current;
      const origin = sessionDrag.originDrawing;
      const dPrice = pt.anchor.price - sessionDrag.originAnchor.price;
      const dTime = pt.anchor.time - sessionDrag.originAnchor.time;
      let next: LayoutDrawing = origin;
      if (origin.kind === "horizontal") {
        next = { ...origin, points: [{ price: pt.anchor.price }] };
      } else if (sessionDrag.handle === 0) {
        if (pt.anchor.time !== origin.points[1].time) {
          next = { ...origin, points: [pt.anchor, origin.points[1]] };
        }
      } else if (sessionDrag.handle === 1) {
        if (pt.anchor.time !== origin.points[0].time) {
          next = { ...origin, points: [origin.points[0], pt.anchor] };
        }
      } else {
        const p0 = { time: Math.max(1, origin.points[0].time + dTime), price: Number((origin.points[0].price + dPrice).toFixed(6)) };
        const p1 = { time: Math.max(1, origin.points[1].time + dTime), price: Number((origin.points[1].price + dPrice).toFixed(6)) };
        if (p0.time !== p1.time) next = { ...origin, points: [p0, p1] };
      }
      sessionDrag.latest = next;
      sessionDrag.moved = true;
      setDragDraft(next);
      return;
    }
    if (activeStroke) {
      setHoverAnchor(pt.anchor);
    } else if (measuring && measureDraft && !measureDraft.locked) {
      setMeasureDraft({ ...measureDraft, current: pt.anchor });
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (dragSession.current && dragSession.current.id === event.pointerId) {
      const sessionDrag = dragSession.current;
      dragSession.current = null;
      drawing.current?.chart.applyOptions({ handleScroll: true, handleScale: true });
      if (sessionDrag.moved && sessionDrag.latest) onUpdateDrawing(sessionDrag.latest);
      setDragDraft(undefined);
      pointerStart.current = null;
      return;
    }
    const start = pointerStart.current;
    pointerStart.current = null;
    if (!start || start.id !== event.pointerId || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
    const pt = resolvePointer(event);
    if (!pt) return;
    if (onAnchor) {
      onAnchor(pt.anchor);
      setHoverAnchor(undefined);
      return;
    }
    if (measuring) {
      if (!measureDraft || measureDraft.locked) {
        setMeasureDraft({ first: pt.anchor, current: pt.anchor, locked: false });
      } else {
        setMeasureDraft({ first: measureDraft.first, current: pt.anchor, locked: true });
      }
      return;
    }
    if (!hideDrawings && drawing.current) {
      const hit = hitTestDrawing(drawing.current.chart, drawing.current.candles, activeShapes, pt.x, pt.y, pt.width, pt.height);
      onSelectDrawing(hit?.id);
    }
  }

  function handlePointerCancel() {
    if (dragSession.current) {
      dragSession.current = null;
      drawing.current?.chart.applyOptions({ handleScroll: true, handleScale: true });
      setDragDraft(undefined);
    }
    pointerStart.current = null;
  }

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const { chart, volume } = renderer;
    const selectionLife = new AbortController();
    let historyRequest: AbortController | undefined;
    let unsubscribe: (() => void) | undefined;
    let sourceBars: Bar[] = [];
    let orderedBars: Bar[] = [];
    let last: Bar | undefined;
    let oldestSource: Bar | undefined;
    let reachedStart = false;
    oldestSourceMs.current = undefined;
    let hasHistory = false;
    let autoLoadBlocked = false;
    let loadingLive: Map<number, Bar> | undefined;
    const days = periods.find(item => item.value === resolution)?.days ?? 7;
    const labelTime = (time: Time) => typeof time === "number"
      ? (daily ? calendarDate : marketTime).format(time * 1000) : String(time);

    function rebuildBarIndex(bars: Bar[]) {
      orderedBars = bars;
      orderedBarsRef.current = bars;
      const index = new Map<Time, BarWithPrev>();
      for (let i = 0; i < bars.length; i++) {
        const current = bars[i]!;
        index.set(chartTime(current.time), { bar: current, prevClose: i > 0 ? bars[i - 1]!.close : undefined });
      }
      barsByTime.current = index;
    }

    orderedBarsRef.current = orderedBars;
    barsByTime.current.clear();
    setHovered(undefined);
    setOffLatest(false);
    setMeasureDraft(undefined);
    setHoverAnchor(undefined);
    setPriceData(renderer, [], chartTypeRef.current);
    volume.setData([]);
    const sourceRes = hourSourceResolution(resolution);
    function paint(source: Bar[]) {
      sourceBars = source;
      const bars = aggregateBars(source, resolution);
      rebuildBarIndex(bars);
      const current = drawing.current;
      if (current) {
        setPriceData(current, bars, chartTypeRef.current);
        current.volume.setData(bars.map(volumeBar));
      }
      return bars;
    }
    indicatorLayer.current?.refresh();
    chart.applyOptions({
      localization: { timeFormatter: labelTime },
      timeScale: {
        timeVisible: !daily,
        tickMarkFormatter: (time: Time, type: TickMarkType) =>
          !daily && (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds) && typeof time === "number"
            ? marketClock.format(time * 1000) : null,
      },
    });

    function onBar(sourceBar: Bar) {
      if (selectionLife.signal.aborted) return;
      if (loadingLive) loadingLive.set(sourceBar.time, sourceBar);
      if (!hasHistory) return;
      const bar = updateDisplayBar(sourceBars, orderedBars, sourceBar, resolution);
      if (!bar) return;
      const prevBar = orderedBars.at(-2);
      barsByTime.current.set(chartTime(bar.time), { bar, prevClose: prevBar?.close });
      last = bar;
      const current = drawing.current;
      if (current) {
        updatePricePoint(current, bar, chartTypeRef.current);
        current.volume.update(volumeBar(bar));
      }
      indicatorLayer.current?.tick();
      setView(current => ({ ...current, last: bar, prevClose: prevBar?.close }));
    }

    async function start() {
      if (selectionLife.signal.aborted) return;
      setView({ loading: true });
      reportTerminal("progress");
      setConnection("connecting");
      onConnectionRef.current("connecting");
      const info = await feed.resolve(symbol, session, AbortSignal.any([selectionLife.signal, AbortSignal.timeout(requestTimeout)]));
      if (selectionLife.signal.aborted) return;
      if (info.subsession_id !== session) throw new Error("当前标的或行情源不支持所选时段。");

      async function history(older = false, targetFrom?: number) {
        if (selectionLife.signal.aborted || (older && (!oldestSource || reachedStart || historyRequest))) return;
        historyRequest?.abort();
        const request = new AbortController();
        historyRequest = request;
        const live = new Map<number, Bar>();
        if (!older) loadingLive = live;
        const to = older && oldestSource ? chartTime(oldestSource.time) : Math.floor(Date.now() / 1000) + 1;
        const span = targetFrom !== undefined ? Math.max(days * daySeconds, to - targetFrom + daySeconds) : days * daySeconds;
        const signal = AbortSignal.any([selectionLife.signal, request.signal, AbortSignal.timeout(requestTimeout)]);
        setView(current => ({ ...current, loading: !older, loadingEarlier: older, error: undefined }));
        try {
          const historyBars = await feed.read(info, sourceRes, { from: to - span, to }, signal);
          if (signal.aborted || request !== historyRequest) return;
          autoLoadBlocked = false;
          if (older) {
            const range = chart.timeScale().getVisibleLogicalRange();
            const unique = new Map<number, Bar>();
            for (const bar of historyBars) {
              if (bar.time < to * 1000) unique.set(bar.time, bar);
            }
            const additions = [...unique.values()].sort((a, b) => a.time - b.time);
            const previousDisplayCount = orderedBars.length;
            const combinedSource = [...additions, ...sourceBars.filter(bar => !unique.has(bar.time))];
            const combined = paint(combinedSource);
            oldestSource = sourceBars[0];
            oldestSourceMs.current = oldestSource?.time;
            reachedStart = additions.length === 0;
            if (pendingRange.current && last) {
              const requested = pendingRange.current;
              pendingRange.current = null;
              const latestSec = chartTime(last.time);
              const fromSec = rangeStartSeconds(requested, latestSec);
              if (fromSec === null) chart.timeScale().fitContent();
              else if (oldestSource) {
                chart.timeScale().setVisibleRange({ from: Math.max(chartTime(oldestSource.time), fromSec) as UTCTimestamp, to: latestSec });
              }
            } else if (range && combined.length > previousDisplayCount) {
              const added = combined.length - previousDisplayCount;
              chart.timeScale().setVisibleLogicalRange({
                from: range.from + added, to: range.to + added,
              });
            }
          } else {
            const merged = new Map<number, Bar>();
            for (const bar of historyBars) merged.set(bar.time, bar);
            for (const bar of live.values()) merged.set(bar.time, bar);
            const bars = paint([...merged.values()].sort((a, b) => a.time - b.time));
            const firstLoad = !last;
            oldestSource = sourceBars[0];
            oldestSourceMs.current = oldestSource?.time;
            last = bars.at(-1);
            reachedStart = !oldestSource;
            hasHistory = true;
            if (pendingRange.current && last && oldestSource) {
              const requested = pendingRange.current;
              const latestSec = chartTime(last.time);
              const fromSec = rangeStartSeconds(requested, latestSec);
              if (fromSec === null) {
                chart.timeScale().fitContent();
                pendingRange.current = null;
              } else if (chartTime(oldestSource.time) <= fromSec || reachedStart) {
                chart.timeScale().setVisibleRange({ from: Math.max(chartTime(oldestSource.time), fromSec) as UTCTimestamp, to: latestSec });
                pendingRange.current = null;
              }
            } else if (firstLoad) {
              chart.timeScale().fitContent();
            }
            reportTerminal("ready");
          }
          indicatorLayer.current?.refresh();
          const prevClose = orderedBars.length >= 2 ? orderedBars.at(-2)?.close : undefined;
          setView({ last, prevClose, oldest: reachedStart });
        } catch (failure) {
          if (selectionLife.signal.aborted || request.signal.aborted) return;
          if (older) autoLoadBlocked = true;
          const prevClose = orderedBars.length >= 2 ? orderedBars.at(-2)?.close : undefined;
          setView({ last, prevClose, oldest: reachedStart, error: errorMessage(failure) });
          if (!older) reportTerminal("failed");
        } finally {
          if (historyRequest === request) {
            historyRequest = undefined;
            loadingLive = undefined;
          }
        }
      }

      earlier.current = (targetFrom?: number) => {
        autoLoadBlocked = false;
        void history(true, targetFrom);
      };
      const onVisibleRange = (range: { from: number; to: number } | null) => {
        if (selectionLife.signal.aborted) return;
        setOffLatest(chart.timeScale().scrollPosition() < -2);
        if (range && range.from < 15 && hasHistory && !reachedStart && !historyRequest && !autoLoadBlocked) {
          void history(true);
        }
      };
      chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRange);
      selectionLife.signal.addEventListener("abort", () => {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRange);
      }, { once: true });

      unsubscribe = feed.subscribe(info, sourceRes, {
        onBar,
        onConnection(state) {
          if (selectionLife.signal.aborted) return;
          const next = state === "restored" ? "ready" : state;
          setConnection(next);
          onConnectionRef.current(next);
          if (state === "disconnected" && historyRequest) {
            historyRequest.abort();
            setView(current => ({ ...current, loading: false, loadingEarlier: false }));
          }
          if (state === "restored") void history();
        },
      });
      void history();
    }

    void Promise.resolve().then(start).catch(failure => {
      if (selectionLife.signal.aborted) return;
      setView({ error: errorMessage(failure) });
      reportTerminal("failed");
    });
    return () => {
      selectionLife.abort();
      oldestSourceMs.current = undefined;
      earlier.current = null;
      unsubscribe?.();
    };
  }, [feed, symbol, resolution, session, attempt, daily]);

  const activeBar = hovered?.bar ?? view.last;
  const activePrevClose = hovered ? hovered.prevClose : view.prevClose;
  const activeTime = activeBar ? chartTime(activeBar.time) : undefined;
  const barBase = activePrevClose ?? activeBar?.open;
  const barDiff = activeBar && barBase != null ? activeBar.close - barBase : undefined;
  const barPct = barDiff != null && barBase != null && barBase > 0 ? (barDiff / barBase) * 100 : undefined;
  const barTone = quoteTone(barDiff);
  const periodLabel = periods.find(item => item.value === resolution)?.short ?? resolution;
  const sessionLabel = sessions.find(item => item.value === session)?.short ?? session;
  const statusBanner = view.loading ? "正在读取 K 线…"
    : view.loadingEarlier ? "正在读取更早的 K 线…"
    : connection === "disconnected" ? "实时行情已断开，正在重连…"
    : !view.last && !view.error ? "暂无 K 线" : "";
  const drawingPrompt = activeStroke
    ? (activeStroke.first ? "点击主图确定终点（Esc 取消）" : "点击主图确定起点（Esc 取消）")
    : measuring
      ? (!measureDraft ? "点击起点开始测距（Esc 退出）" : measureDraft.locked ? "再次点击重新测距（Esc 退出）" : "点击终点锁定测距")
      : "";

  const qv = quote?.s === "ok" ? quote.v : undefined;
  const sellPrice = qv?.bid ?? qv?.lp ?? undefined;
  const buyPrice = qv?.ask ?? qv?.lp ?? undefined;
  const spread = qv?.bid != null && qv?.ask != null && qv.ask >= qv.bid ? qv.ask - qv.bid : undefined;
  const showQuickTrade = canTrade && Boolean(tradeSymbol(symbol)) && (sellPrice != null || buyPrice != null);

  return (
    <>
      <div className="tv-legend" aria-label="图表图例">
        <div className="tv-legend-row">
          <span className="tv-legend-title">
            <span>{symbol}</span>
            <span className="tv-legend-meta">· {periodLabel} · {sessionLabel}</span>
          </span>
          {activeBar && (
            <span className="tv-legend-ohlc">
              <span><b>开</b><span className={barTone}>{quotePrice(activeBar.open)}</span></span>
              <span><b>高</b><span className={barTone}>{quotePrice(activeBar.high)}</span></span>
              <span><b>低</b><span className={barTone}>{quotePrice(activeBar.low)}</span></span>
              <span><b>收</b><span className={barTone}>{quotePrice(activeBar.close)}</span></span>
              <span className={barTone}>{quoteChange(barDiff)} ({quoteChange(barPct, true)})</span>
              <span><b>量</b>{quoteVolume(activeBar.volume)}</span>
            </span>
          )}
        </div>

        {showQuickTrade && (
          <div className="tv-quick-trade" aria-label="快捷买卖">
            <button
              type="button"
              className="tv-qt-btn tv-qt-sell"
              title="按卖价下单卖出"
              onClick={() => onQuickTrade(-1, sellPrice)}
            >
              <strong className="tv-num">{quotePrice(sellPrice)}</strong>
              <span>卖出</span>
            </button>
            {spread != null && (
              <span className="tv-qt-spread tv-num" title="买卖价差">{quotePrice(spread)}</span>
            )}
            <button
              type="button"
              className="tv-qt-btn tv-qt-buy"
              title="按买价下单买入"
              onClick={() => onQuickTrade(1, buyPrice)}
            >
              <strong className="tv-num">{quotePrice(buyPrice)}</strong>
              <span>买入</span>
            </button>
          </div>
        )}

        {canTrade && (positions.length > 0 || workingOrders.length > 0) && (
          <div className="tv-chart-orders" aria-label="当前标的持仓与挂单">
            {positions.map(pos => {
              const pnl = livePositionPnL(pos, quoteLastPrice);
              return (
                <span key={pos.id} className="tv-chart-order-chip" data-kind="position">
                  <span>{pos.direction} {quoteNumber(Math.abs(pos.qty))} @ {quotePrice(pos.avgPrice)}</span>
                  {pnl != null && <strong className={"tv-num " + (quoteTone(pnl) ?? "")}>{quoteChange(pnl)}</strong>}
                  <button type="button" className="tv-chip-op pnl-up" onClick={() => onClosePosition(pos)}>平仓</button>
                </span>
              );
            })}
            {workingOrders.slice(0, 3).map(order => {
              const price = order.limitPrice ?? order.stopPrice;
              return (
                <span key={order.id} className="tv-chart-order-chip" data-side={order.side === 1 ? "buy" : "sell"}>
                  <span>
                    {orderTypeLabels[order.rawType ?? ""] ?? ""}{order.side === 1 ? "买" : "卖"} {quoteNumber(order.qty)}
                    {price != null ? ` @ ${quotePrice(price)}` : ""}
                  </span>
                  {order.editable !== false && (
                    <button type="button" className="tv-chip-op" onClick={() => onEditOrder(order.id)}>改</button>
                  )}
                  {order.cancelable !== false && (
                    <button
                      type="button"
                      className="tv-chip-op pnl-up"
                      onClick={event => onCancelOrder(order.id, event.currentTarget)}
                    >
                      撤
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {layout.indicators.length > 0 && (
          <div className="tv-legend-studies">
            {layout.indicators.map(item => {
              const hidden = item.visible === false;
              const label = indicatorSummary(item);
              const reading = !hidden && activeTime !== undefined ? studyData.get(item.id)?.get(activeTime) : undefined;
              return (
                <span key={item.id} className="tv-study-chip" data-hidden={hidden ? "true" : undefined}>
                  <span className="tv-study-swatch" style={{ background: item.color }} />
                  <span className="tv-study-name">{label}</span>
                  {formatReading(reading)}
                  <span className="tv-study-actions">
                    <button
                      type="button"
                      className="tv-study-btn"
                      title={hidden ? "显示指标" : "隐藏指标"}
                      aria-label={(hidden ? "显示 " : "隐藏 ") + label}
                      onClick={() => onToggleIndicator(item.id)}
                    >
                      {hidden ? <EyeOff size={11} /> : <Eye size={11} />}
                    </button>
                    <button
                      type="button"
                      className="tv-study-btn"
                      title="编辑指标"
                      aria-label={"编辑 " + label}
                      onClick={() => onEditIndicator(item.id)}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="tv-study-btn"
                      title="删除指标"
                      aria-label={"删除 " + label}
                      onClick={() => onRemoveIndicator(item.id)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {selectedDrawing && !drawingPrompt && (
        <SelectedDrawingToolbar
          drawing={selectedDrawing}
          onUpdate={onUpdateDrawing}
          onDelete={() => onDeleteDrawing(selectedDrawing.id)}
          onClose={() => onSelectDrawing(undefined)}
        />
      )}

      {drawingPrompt && (
        <div role="status" className="tv-float-banner">
          <span>{drawingPrompt}</span>
          <button
            type="button"
            className="tv-icon-btn"
            aria-label="取消绘制"
            onClick={() => { setMeasureDraft(undefined); setHoverAnchor(undefined); onCancelDrawing(); }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {!drawingPrompt && view.error && (
        <div role="alert" className="tv-float-banner" data-tone="error">
          <span>{view.error}</span>
          <button type="button" className="tv-link-btn" onClick={() => setAttempt(value => value + 1)}>重试</button>
        </div>
      )}

      {!drawingPrompt && !selectedDrawing && !view.error && statusBanner && (
        <div role="status" className="tv-float-banner">{statusBanner}</div>
      )}

      {offLatest && view.last && (
        <button
          type="button"
          className="tv-scroll-latest"
          title="回到最新 K 线"
          aria-label="回到最新 K 线"
          onClick={() => drawing.current?.chart.timeScale().scrollToRealTime()}
        >
          <ArrowRight size={14} />
        </button>
      )}

      <div
        ref={chartElement}
        className={onAnchor || measuring ? "tv-chart-canvas tv-drawing" : "tv-chart-canvas"}
        aria-label={symbol + " 行情图表"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={event => {
          event.preventDefault();
          event.stopPropagation();
          openContextMenu(event.clientX, event.clientY);
        }}
      />
      {contextMenu && (
        <ChartContextMenu
          position={{ x: contextMenu.x, y: contextMenu.y }}
          price={contextMenu.price}
          canTrade={canTrade}
          canAddLine={canAddLine}
          onBuy={() => onQuickTrade(1, contextMenu.price)}
          onSell={() => onQuickTrade(-1, contextMenu.price)}
          onAddLine={() => onAddHorizontal(contextMenu.price)}
          onAddMonitor={() => onAddMonitor(contextMenu.price)}
          onReset={() => {
            drawing.current?.chart.timeScale().fitContent();
            drawing.current?.chart.priceScale("right").applyOptions({ autoScale: true });
            if (!autoScale) onChartSettings({ autoScale: true });
          }}
          onClose={() => setContextMenu(undefined)}
        />
      )}

      {volumeLegendTop != null && activeBar && (
        <div className="tv-volume-legend" style={{ top: volumeLegendTop }}>
          <b>成交量</b>
          <span className="tv-num">{quoteVolume(activeBar.volume)}</span>
        </div>
      )}

      <footer className="tv-chart-footer">
        <div className="tv-chart-footer-group" role="group" aria-label="时间区间">
          {quickRanges.map(item => {
            const next = selectionForQuickRange({ symbol, session, provider, spec: item });
            return (
              <button
                key={item.id}
                type="button"
                className="tv-footer-btn"
                disabled={view.loading}
                aria-pressed={rangeRequest?.id === item.id}
                title={next.sessionSwitched ? item.label + "（将切换至常规时段）" : item.label}
                onClick={() => onQuickRange(item.id)}
              >
                {item.label}
              </button>
            );
          })}
          {view.last && (
            <>
              <span className="tv-footer-sep" aria-hidden="true" />
              <button
                type="button"
                className="tv-footer-btn"
                disabled={view.loading || view.loadingEarlier || view.oldest}
                onClick={() => earlier.current?.()}
              >
                {view.oldest ? "已全部加载" : "加载更早"}
              </button>
            </>
          )}
        </div>
        <div className="tv-chart-footer-group">
          <MarketClock />
          <span className="tv-footer-sep" aria-hidden="true" />
          <div className="tv-chart-footer-group" role="group" aria-label="价格坐标模式">
            <button
              type="button"
              className="tv-footer-btn"
              title="百分比坐标"
              aria-label="百分比坐标"
              aria-pressed={scaleMode === "percent"}
              onClick={() => onChartSettings({ scaleMode: scaleMode === "percent" ? "normal" : "percent" })}
            >
              %
            </button>
            <button
              type="button"
              className="tv-footer-btn"
              title="对数坐标"
              aria-label="对数坐标"
              aria-pressed={scaleMode === "log"}
              onClick={() => onChartSettings({ scaleMode: scaleMode === "log" ? "normal" : "log" })}
            >
              log
            </button>
            <button
              type="button"
              className="tv-footer-btn"
              title="自动缩放"
              aria-label="自动缩放"
              aria-pressed={autoScale}
              onClick={() => {
                const next = !autoScale;
                drawing.current?.chart.priceScale("right").applyOptions({ autoScale: next });
                onChartSettings({ autoScale: next });
              }}
            >
              auto
            </button>
          </div>
          <span className="tv-footer-sep tv-footer-hide-sm" aria-hidden="true" />
          <span className="tv-footer-hide-sm" title="行情源">
            {provider === "schwab" ? "Schwab" : "富途"}
          </span>
          <a className="tv-footer-hide-sm" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
            Lightweight Charts™
          </a>
        </div>
      </footer>
    </>
  );
}
