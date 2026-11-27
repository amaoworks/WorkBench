import { ChevronUp, PanelRight, X } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent } from "react";
import {
  CandlestickSeries, createChart, createSeriesMarkers, CrosshairMode, HistogramSeries, TickMarkType,
  type IChartApi, type ISeriesApi, type Time, type UTCTimestamp,
} from "lightweight-charts";
import {
  createPreviewMarket, futuBarTime, getBucketTime, observeMarket, supportsNight,
  type Bar, type Connection, type MarketStatus, type PreviewMarket, type Provider, type Resolution, type Session,
} from "./market.js";

import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { chartSymbolCode, type ChartSelection } from "../schema";
import { defaultSelection, errorMessage, readChartPreferences, type SaveIssue } from "./queries";
import { SymbolSearch } from "./SymbolSearch";
import { WatchlistsPanel } from "./WatchlistsPanel";
import { QuoteDetails } from "./QuoteDetails";
import { SaveFeedback } from "./SaveFeedback";
import { DrawingRail, IndicatorsDialog } from "./ChartTools";
import { attachDrawings, attachIndicators } from "./chartOverlay";
import { usePreviewLayout } from "./usePreviewLayout";
import {
  emptyLayout, indicatorSummary, layoutID, maxDrawings,
  type Anchor, type Drawing as LayoutDrawing, type PreviewLayout,
} from "./layoutSchema";
import { quoteChange, quoteNumber, quoteTone } from "./quoteFormat";
import type { Execution } from "./tradingSchema";

type Theme = "light" | "dark";
const TradingPanel = lazy(() => import("./TradingPanel"));
type ChartView = { last?: Bar; loading?: boolean; loadingEarlier?: boolean; oldest?: boolean; error?: string };
type Drawing = { chart: IChartApi; candles: ISeriesApi<"Candlestick">; volume: ISeriesApi<"Histogram"> };

const periods: ReadonlyArray<{ value: Resolution; short: string; name: string; days: number }> = [
  { value: "1", short: "1m", name: "1 分钟", days: 7 },
  { value: "5", short: "5m", name: "5 分钟", days: 14 },
  { value: "15", short: "15m", name: "15 分钟", days: 21 },
  { value: "30", short: "30m", name: "30 分钟", days: 28 },
  { value: "1D", short: "日", name: "日线", days: 365 },
  { value: "1W", short: "周", name: "周线", days: 365 * 3 },
  { value: "1M", short: "月", name: "月线", days: 365 * 8 },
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
const calendarDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
});

function canShowNight(market: MarketStatus, symbol: string) {
  return market.overnightEnabled && supportsNight(symbol);
}

function isLongPeriod(resolution: Resolution) {
  return resolution.endsWith("D") || resolution.endsWith("W") || resolution.endsWith("M");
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
    color: bar.close >= bar.open ? "rgba(217, 77, 90, 0.45)" : "rgba(8, 153, 129, 0.45)",
  };
}

function reportTerminal(state: "progress" | "ready" | "failed") {
  if (window.parent !== window) window.parent.postMessage({ type: "workbench.terminal." + state }, location.origin);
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
  const [stroke, setStroke] = useState<{ kind: LayoutDrawing["kind"]; symbol: string; resolution: Resolution; first?: Anchor }>();
  const [market, setMarket] = useState<{ status: MarketStatus; feed: PreviewMarket | null }>();
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [executions, setExecutions] = useState<Execution[]>();
  const [connection, setConnection] = useState<Connection>("connecting");
  const [sideOpen, setSideOpen] = useState(true);

  const { symbol, resolution, session: savedSession } = settings.selection ?? defaultSelection;
  const night = market ? canShowNight(market.status, symbol) : false;
  const session = !night && (savedSession === "night" || savedSession === "equity24h") ? "regular" : savedSession;
  const enabled = Boolean(settings.selection);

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

  useEffect(() => {
    const receiveTheme = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== "workbench.theme") return;
      if (event.data.theme === "light" || event.data.theme === "dark") setTheme(event.data.theme);
    };
    window.addEventListener("message", receiveTheme);
    return () => window.removeEventListener("message", receiveTheme);
  }, []);

  useEffect(() => {
    if (settings.readError) reportTerminal("failed");
  }, [settings.readError]);

  function selectSymbol(code: string) {
    if (code === symbol) return;
    setStroke(undefined);
    settings.save({
      symbol: code,
      resolution,
      session: !supportsNight(code) && (session === "night" || session === "equity24h") ? "regular" : session,
    });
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

  const provider = market?.status.provider;
  const canTrade = provider === "schwab" && market?.status.schwabConnected && !market.status.reauthorizationRequired;
  const feed = market?.feed ?? null;
  const marketKey = (provider ?? "none") + ":" + market?.status.overnightEnabled;
  const activeStroke = stroke?.symbol === symbol && stroke.resolution === resolution ? stroke : undefined;
  const hasNotices = Boolean(error || settings.readError || settings.saveIssue || tools.readError || tools.saveIssue);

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
    setStroke(undefined);
  }

  const connLabel = connection === "ready" ? "实时" : connection === "disconnected" ? "重连中" : "连接中";

  return (
    <main className="tv-shell">
      <header className="tv-header">
        <div className="tv-header-group">
          <SymbolSearch key={marketKey} feed={enabled ? feed : null} symbol={symbol}
            provider={provider === "none" ? undefined : provider} onSelect={selectSymbol} />
          <div className="tv-sep" />
          <div className="tv-header-group" role="group" aria-label="周期">
            {periods.map(item => (
              <button
                key={item.value}
                type="button"
                className="tv-tool-btn"
                title={item.name}
                aria-label={item.name}
                aria-pressed={resolution === item.value}
                disabled={!enabled || (session !== "regular" && isLongPeriod(item.value))}
                onClick={() => {
                  if (resolution === item.value) return;
                  setStroke(undefined);
                  settings.save({ symbol, resolution: item.value, session });
                }}
              >
                {item.short}
              </button>
            ))}
          </div>
          <div className="tv-sep" />
          <IndicatorsDialog
            layout={tools.layout}
            disabled={!enabled}
            onSave={next => { setStroke(undefined); tools.save(next); }}
          />
        </div>

        <div className="tv-header-group">
          <select
            className="tv-session-select"
            aria-label="行情时段"
            disabled={!enabled}
            value={session}
            onChange={event => {
              const option = sessions.find(item => item.value === event.target.value);
              if (!option) return;
              setStroke(undefined);
              settings.save({
                symbol,
                session: option.value,
                resolution: option.value !== "regular" && isLongPeriod(resolution) ? "5" : resolution,
              });
            }}
          >
            {sessions
              .filter(item => night || item.value === "regular" || item.value === "extended")
              .map(item => <option key={item.value} value={item.value}>行情：{item.name}</option>)}
          </select>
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
            onClick={() => setSideOpen(value => !value)}
          >
            <PanelRight size={15} />
          </button>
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

      <div className="tv-body" data-side={sideOpen ? "open" : "closed"}>
        <DrawingRail
          layout={tools.layout}
          plotReady={Boolean(feed && enabled)}
          activeKind={activeStroke?.kind}
          onSave={next => { setStroke(undefined); tools.save(next); }}
          onArm={kind => setStroke({ kind, symbol, resolution })}
          onCancelDrawing={() => setStroke(undefined)}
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
                executions={canTrade ? executions : undefined}
                layout={tools.layout ?? emptyLayout}
                drawingPrompt={activeStroke ? (activeStroke.first ? "点击主图选择终点锚点" : "点击主图选择锚点") : ""}
                onCancelDrawing={() => setStroke(undefined)}
                onConnectionChange={setConnection}
                onAnchor={activeStroke ? addAnchor : undefined}
              />
            )}
          </div>
          {canTrade && <TradingDock symbol={symbol} onSelectSymbol={selectSymbol} onExecutions={setExecutions} />}
        </div>

        {sideOpen && (
          <aside className="tv-side" aria-label="自选与详情">
            <WatchlistsPanel feed={feed} symbol={enabled ? symbol : ""} onSelect={selectSymbol} />
            {enabled && <QuoteDetails feed={feed} symbol={symbol} />}
          </aside>
        )}
      </div>
    </main>
  );
}

function TradingDock({ symbol, onSelectSymbol, onExecutions }: {
  symbol: string; onSelectSymbol(symbol: string): void; onExecutions(rows: Execution[] | undefined): void;
}) {
  const [size, setSize] = useState<"closed" | "open" | "tall">("closed");
  const [started, setStarted] = useState(false);

  function openDock() {
    setStarted(true);
    setSize("open");
  }

  return (
    <section className="tv-dock" data-size={size} aria-label="交易面板">
      {size === "closed" ? (
        <div className="tv-dock-bar">
          <div className="tv-dock-tabs">
            <button type="button" className="tv-dock-tab" onClick={openDock}>
              <span>交易面板 · Schwab</span>
            </button>
          </div>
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
      ) : (
        started && (
          <Suspense fallback={<p className="tv-dock-msg" role="status">正在加载交易面板…</p>}>
            <TradingPanel
              symbol={symbol}
              tall={size === "tall"}
              onToggleTall={() => setSize(current => current === "tall" ? "open" : "tall")}
              onCollapse={() => setSize("closed")}
              onSelectSymbol={onSelectSymbol}
              onExecutions={onExecutions}
            />
          </Suspense>
        )
      )}
    </section>
  );
}

function MarketChart({
  provider, feed, selection: { symbol, resolution, session }, theme, layout, executions,
  drawingPrompt, onCancelDrawing, onConnectionChange, onAnchor,
}: {
  provider: Provider; feed: PreviewMarket; selection: ChartSelection; theme: Theme;
  layout: PreviewLayout; executions?: Execution[]; drawingPrompt: string;
  onCancelDrawing(): void; onConnectionChange(state: Connection): void; onAnchor?(point: Anchor): void;
}) {
  const chartElement = useRef<HTMLDivElement>(null);
  const drawing = useRef<Drawing | null>(null);
  const indicatorLayer = useRef<ReturnType<typeof attachIndicators> | null>(null);
  const earlier = useRef<(() => void) | null>(null);
  const barsByTime = useRef<Map<Time, Bar>>(new Map());
  const pointerStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const onConnectionRef = useRef(onConnectionChange);
  useEffect(() => { onConnectionRef.current = onConnectionChange; }, [onConnectionChange]);

  const [view, setView] = useState<ChartView>({ loading: true });
  const [hovered, setHovered] = useState<Bar>();
  const [connection, setConnection] = useState<Connection>("connecting");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!chartElement.current) return;
    const chart = createChart(chartElement.current, {
      autoSize: true,
      crosshair: { mode: CrosshairMode.Normal },
      layout: { attributionLogo: true },
      timeScale: { rightOffset: 6, borderVisible: true },
      rightPriceScale: { borderVisible: true },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: positive, downColor: negative, wickUpColor: positive, wickDownColor: negative, borderVisible: false,
    });
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "" });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.1, bottom: 0.2 } });
    drawing.current = { chart, candles, volume };
    chart.subscribeCrosshairMove(param => {
      setHovered(param.time !== undefined ? barsByTime.current.get(param.time) : undefined);
    });
    return () => {
      indicatorLayer.current?.dispose();
      indicatorLayer.current = null;
      drawing.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const dark = theme === "dark";
    drawing.current?.chart.applyOptions({
      layout: { background: { color: dark ? "#131722" : "#ffffff" }, textColor: dark ? "#b2b5be" : "#131722" },
      grid: { vertLines: { color: dark ? "#1f2430" : "#f0f3fa" }, horzLines: { color: dark ? "#1f2430" : "#f0f3fa" } },
      rightPriceScale: { borderColor: dark ? "#2a2e39" : "#e0e3eb" },
      timeScale: { borderColor: dark ? "#2a2e39" : "#e0e3eb" },
      crosshair: {
        vertLine: { color: dark ? "#758696" : "#9598a1", labelBackgroundColor: dark ? "#2a2e39" : "#131722" },
        horzLine: { color: dark ? "#758696" : "#9598a1", labelBackgroundColor: dark ? "#2a2e39" : "#131722" },
      },
    });
  }, [theme]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const layer = attachIndicators(renderer.chart, renderer.candles, layout.indicators);
    indicatorLayer.current = layer;
    return () => {
      if (indicatorLayer.current !== layer) return;
      layer.dispose();
      indicatorLayer.current = null;
    };
  }, [layout.indicators]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const shapes = layout.drawings.filter(item => item.symbol === symbol && (item.kind === "horizontal" || item.resolution === resolution));
    const dispose = attachDrawings(renderer.chart, renderer.candles, shapes);
    return () => { if (drawing.current === renderer) dispose(); };
  }, [layout.drawings, symbol, resolution]);

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer || !executions?.length || session === "night") return;
    const fills = executions.filter(fill => fill.symbol.trim().replace(/ +/g, " ") === symbol).map(fill => ({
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
      const latest = candles.data().at(-1)?.time;
      if (latest !== undefined && !populated.has(latest) && fills.some(fill => fill.candleTime === latest)) show();
    };
    show();
    candles.subscribeDataChanged(onData);
    return () => {
      if (renderer !== drawing.current) return;
      candles.unsubscribeDataChanged(onData);
      markers.detach();
    };
  }, [executions, symbol, resolution, session]);

  function placeAnchor(event: PointerEvent<HTMLDivElement>) {
    const start = pointerStart.current;
    pointerStart.current = null;
    const renderer = drawing.current;
    if (!onAnchor || !renderer || start?.id !== event.pointerId ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
    const { chart, candles } = renderer;
    const pane = chart.panes()[0]?.getHTMLElement()?.getBoundingClientRect();
    if (!pane) return;
    const x = event.clientX - pane.left - chart.priceScale("left").width();
    const y = event.clientY - pane.top;
    const scale = chart.timeScale();
    if (x < 0 || x >= scale.width() || y < 0 || y >= pane.height) return;
    const time = scale.coordinateToTime(x);
    const price = candles.coordinateToPrice(y);
    if (typeof time === "number" && price != null && Number.isFinite(price)) {
      onAnchor({ time, price: Number(price.toFixed(6)) });
    }
  }

  useEffect(() => {
    const renderer = drawing.current;
    if (!renderer) return;
    const { chart, candles, volume } = renderer;
    const selectionLife = new AbortController();
    let historyRequest: AbortController | undefined;
    let unsubscribe: (() => void) | undefined;
    let last: Bar | undefined;
    let oldest: Bar | undefined;
    let reachedStart = false;
    let hasHistory = false;
    let loadingLive: Map<number, Bar> | undefined;
    const days = periods.find(item => item.value === resolution)?.days ?? 7;
    const daily = isLongPeriod(resolution);
    const labelTime = (time: Time) => typeof time === "number"
      ? (daily ? calendarDate : marketTime).format(time * 1000) : String(time);

    barsByTime.current.clear();
    setHovered(undefined);
    candles.setData([]);
    volume.setData([]);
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

    function onBar(bar: Bar) {
      if (selectionLife.signal.aborted) return;
      if (loadingLive) loadingLive.set(bar.time, bar);
      if (!hasHistory || (last && bar.time < last.time)) return;
      last = bar;
      barsByTime.current.set(chartTime(bar.time), bar);
      candles.update(candle(bar));
      volume.update(volumeBar(bar));
      indicatorLayer.current?.tick();
      setView(current => ({ ...current, last: bar }));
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

      async function history(older = false) {
        if (selectionLife.signal.aborted || (older && (!oldest || reachedStart || historyRequest))) return;
        historyRequest?.abort();
        const request = new AbortController();
        historyRequest = request;
        const live = new Map<number, Bar>();
        if (!older) loadingLive = live;
        const to = older && oldest ? chartTime(oldest.time) : Math.floor(Date.now() / 1000) + 1;
        const signal = AbortSignal.any([selectionLife.signal, request.signal, AbortSignal.timeout(requestTimeout)]);
        setView(current => ({ ...current, loading: !older, loadingEarlier: older, error: undefined }));
        try {
          const historyBars = await feed.read(info, resolution, { from: to - days * daySeconds, to }, signal);
          if (signal.aborted || request !== historyRequest) return;
          if (older) {
            const range = chart.timeScale().getVisibleLogicalRange();
            const unique = new Map<UTCTimestamp, Bar>();
            for (const bar of historyBars) {
              if (bar.time < to * 1000) unique.set(chartTime(bar.time), bar);
            }
            const additions = [...unique.values()].sort((a, b) => a.time - b.time);
            for (const bar of additions) barsByTime.current.set(chartTime(bar.time), bar);
            const chartCandles = candles.data();
            const chartVolume = volume.data();
            candles.setData([...additions.map(candle), ...chartCandles]);
            volume.setData([...additions.map(volumeBar), ...chartVolume]);
            if (additions[0]) oldest = additions[0];
            reachedStart = additions.length === 0;
            if (range && additions.length) {
              chart.timeScale().setVisibleLogicalRange({
                from: range.from + additions.length, to: range.to + additions.length,
              });
            }
          } else {
            const merged = new Map<UTCTimestamp, Bar>();
            for (const bar of historyBars) merged.set(chartTime(bar.time), bar);
            for (const bar of live.values()) merged.set(chartTime(bar.time), bar);
            const bars = [...merged.values()].sort((a, b) => a.time - b.time);
            barsByTime.current = new Map(bars.map(bar => [chartTime(bar.time), bar]));
            const firstLoad = !last;
            candles.setData(bars.map(candle));
            volume.setData(bars.map(volumeBar));
            oldest = bars[0];
            last = bars.at(-1);
            reachedStart = !oldest;
            hasHistory = true;
            if (firstLoad) chart.timeScale().fitContent();
            reportTerminal("ready");
          }
          indicatorLayer.current?.refresh();
          setView({ last, oldest: reachedStart });
        } catch (failure) {
          if (selectionLife.signal.aborted || request.signal.aborted) return;
          setView({ last, oldest: reachedStart, error: errorMessage(failure) });
          if (!older) reportTerminal("failed");
        } finally {
          if (historyRequest === request) {
            historyRequest = undefined;
            loadingLive = undefined;
          }
        }
      }

      earlier.current = () => { void history(true); };
      unsubscribe = feed.subscribe(info, resolution, {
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
      earlier.current = null;
      unsubscribe?.();
    };
  }, [feed, symbol, resolution, session, attempt]);

  const activeBar = hovered ?? view.last;
  const barDiff = activeBar ? activeBar.close - activeBar.open : undefined;
  const barPct = activeBar && activeBar.open > 0 ? ((activeBar.close - activeBar.open) / activeBar.open) * 100 : undefined;
  const barTone = quoteTone(barDiff);
  const periodLabel = periods.find(item => item.value === resolution)?.short ?? resolution;
  const sessionLabel = sessions.find(item => item.value === session)?.short ?? session;
  const statusBanner = view.loading ? "正在读取 K 线…"
    : view.loadingEarlier ? "正在读取更早的 K 线…"
    : connection === "disconnected" ? "实时行情已断开，正在重连…"
    : !view.last && !view.error ? "暂无 K 线" : "";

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
              <span><b>开</b><span className={barTone}>{quoteNumber(activeBar.open)}</span></span>
              <span><b>高</b><span className={barTone}>{quoteNumber(activeBar.high)}</span></span>
              <span><b>低</b><span className={barTone}>{quoteNumber(activeBar.low)}</span></span>
              <span><b>收</b><span className={barTone}>{quoteNumber(activeBar.close)}</span></span>
              <span className={barTone}>{quoteChange(barDiff)} ({quoteChange(barPct, true)})</span>
              <span><b>量</b>{quoteNumber(activeBar.volume)}</span>
            </span>
          )}
        </div>
        {layout.indicators.length > 0 && (
          <div className="tv-legend-studies">
            {layout.indicators.map(item => (
              <span key={item.id} className="tv-study-chip">
                <span className="tv-study-swatch" style={{ background: item.color }} />
                <span>{indicatorSummary(item)}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {drawingPrompt && (
        <div role="status" className="tv-float-banner">
          <span>{drawingPrompt}</span>
          <button type="button" className="tv-icon-btn" aria-label="取消绘制" onClick={onCancelDrawing}><X size={13} /></button>
        </div>
      )}

      {!drawingPrompt && view.error && (
        <div role="alert" className="tv-float-banner" data-tone="error">
          <span>{view.error}</span>
          <button type="button" className="tv-link-btn" onClick={() => setAttempt(value => value + 1)}>重试</button>
        </div>
      )}

      {!drawingPrompt && !view.error && statusBanner && (
        <div role="status" className="tv-float-banner">{statusBanner}</div>
      )}

      <div
        ref={chartElement}
        className={onAnchor ? "tv-chart-canvas tv-drawing" : "tv-chart-canvas"}
        aria-label={symbol + " 行情图表"}
        onPointerDown={onAnchor && (event => {
          if (event.isPrimary && event.button === 0) {
            pointerStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          }
        })}
        onPointerUp={onAnchor && placeAnchor}
        onPointerCancel={onAnchor && (() => { pointerStart.current = null; })}
      />

      <footer className="tv-chart-footer">
        <div className="tv-chart-footer-group">
          <span>行情源：{provider === "schwab" ? "Schwab" : "富途"}</span>
          {view.last && (
            <button
              type="button"
              className="tv-link-btn"
              disabled={view.loading || view.loadingEarlier || view.oldest}
              onClick={() => earlier.current?.()}
            >
              {view.oldest ? "已加载全部" : "加载更早"}
            </button>
          )}
        </div>
        <span>
          <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a> © 2025 TradingView, Inc.
        </span>
      </footer>
    </>
  );
}
