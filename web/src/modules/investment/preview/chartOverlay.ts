import {
  HistogramSeries, LineSeries, LineStyle,
  type IChartApi, type IPriceLine, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive,
  type Time, type UTCTimestamp,
} from "lightweight-charts";
import type { Anchor, Drawing, Indicator } from "./layoutSchema";
import { applyPriceVolumeStretch } from "./chartHelpers.js";
import { quoteChange, quotePrice } from "./quoteFormat";

type Point = { time: Time; value: number };
export type OHLCVBar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type PriceSeries = ISeriesApi<"Candlestick"> | ISeriesApi<"Bar"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;

export type IndicatorReading =
  | { kind: "ma" | "ema" | "vwap" | "rsi"; value: number }
  | { kind: "boll"; upper: number; middle: number; lower: number }
  | { kind: "macd"; macd: number; signal: number; histogram: number };

export type DrawingPreview = { kind: Drawing["kind"]; first?: Anchor; current: Anchor };
export type MeasureSpan = { first: Anchor; current: Anchor; barsCount: number };
export type DrawingHit = { id: string; handle: 0 | 1 | "body" };

export function movingAverage(values: number[], length: number) {
  let total = 0;
  return values.map((value, index) => {
    total += value - (values[index - length] ?? 0);
    return index + 1 < length ? undefined : total / length;
  });
}

export function relativeStrength(values: number[], length: number) {
  let gain = 0, loss = 0;
  return values.map((value, index) => {
    if (!index) return undefined;
    const delta = value - values[index - 1]!;
    const up = Math.max(0, delta), down = Math.max(0, -delta);
    if (index <= length) {
      gain += up / length;
      loss += down / length;
    } else {
      gain = (gain * (length - 1) + up) / length;
      loss = (loss * (length - 1) + down) / length;
    }
    if (index < length) return undefined;
    return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  });
}

export function ema(values: number[], length: number) {
  const weight = 2 / (length + 1);
  let last = values[0] ?? 0;
  return values.map(value => {
    last += weight * (value - last);
    return last;
  });
}

export function movingAverageConvergence(values: number[], fast: number, slow: number, signal: number) {
  const short = ema(values, fast), long = ema(values, slow);
  const macd = short.map((value, index) => value - long[index]!);
  const average = ema(macd, signal);
  return { macd, average, histogram: macd.map((value, index) => value - average[index]!) };
}

export function bollingerBands(values: number[], length: number, mult: number) {
  const middle = movingAverage(values, length);
  const upper: (number | undefined)[] = [];
  const lower: (number | undefined)[] = [];
  for (let i = 0; i < values.length; i++) {
    const avg = middle[i];
    if (avg === undefined) {
      upper.push(undefined);
      lower.push(undefined);
      continue;
    }
    let variance = 0;
    for (let j = i - length + 1; j <= i; j++) {
      const diff = values[j]! - avg;
      variance += diff * diff;
    }
    const dev = Math.sqrt(variance / length) * mult;
    upper.push(avg + dev);
    lower.push(avg - dev);
  }
  return { upper, middle, lower };
}

const etDayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export function volumeWeightedAverage(bars: ReadonlyArray<OHLCVBar>, daily: boolean) {
  let pv = 0;
  let vol = 0;
  let currentDay = "";
  return bars.map(bar => {
    if (!daily) {
      const day = etDayFormatter.format(bar.time);
      if (day !== currentDay) {
        currentDay = day;
        pv = 0;
        vol = 0;
      }
    }
    const typical = (bar.high + bar.low + bar.close) / 3;
    const weight = bar.volume > 0 ? bar.volume : 0;
    pv += typical * weight;
    vol += weight;
    return vol > 0 ? pv / vol : typical;
  });
}

export function attachIndicators(
  chart: IChartApi,
  candles: PriceSeries,
  indicators: Indicator[],
  getBars: () => ReadonlyArray<OHLCVBar>,
  daily: boolean,
  onUpdated?: (readings: Map<string, Map<Time, IndicatorReading>>) => void,
) {
  const disposables: (() => void)[] = [];
  const updates: ((bars: ReadonlyArray<OHLCVBar>, values: number[], times: Time[]) => void)[] = [];
  const readings = new Map<string, Map<Time, IndicatorReading>>();
  let pane = 1; // pane 0 is price, pane 1 is volume; oscillators start at 2
  for (const item of indicators) {
    if (item.visible === false) continue;
    const isOverlay = item.kind === "ma" || item.kind === "ema" || item.kind === "boll" || item.kind === "vwap";
    const index = isOverlay ? 0 : ++pane;
    const line = chart.addSeries(LineSeries, {
      color: item.color, lineWidth: item.kind === "boll" ? 1 : 2, priceLineVisible: false, lastValueVisible: true,
    }, index);
    disposables.push(() => chart.removeSeries(line));
    const bucket = new Map<Time, IndicatorReading>();
    readings.set(item.id, bucket);
    const seriesData = (values: (number | undefined)[], times: Time[]): Point[] =>
      values.flatMap((value, i) => value === undefined ? [] : [{ time: times[i]!, value }]);

    if (item.kind === "macd") {
      const signal = chart.addSeries(LineSeries, { color: "#f59e0b", lineWidth: 1, priceLineVisible: false }, index);
      const volume = chart.addSeries(HistogramSeries, { priceLineVisible: false }, index);
      disposables.push(() => chart.removeSeries(signal), () => chart.removeSeries(volume));
      updates.push((_bars, values, times) => {
        bucket.clear();
        const data = movingAverageConvergence(values, item.fast, item.slow, item.signal);
        line.setData(seriesData(data.macd, times));
        signal.setData(seriesData(data.average, times));
        volume.setData(seriesData(data.histogram, times).map(point => ({
          ...point, color: point.value >= 0 ? "#d94d5a" : "#089981",
        })));
        for (let i = 0; i < times.length; i++) {
          bucket.set(times[i]!, { kind: "macd", macd: data.macd[i]!, signal: data.average[i]!, histogram: data.histogram[i]! });
        }
      });
    } else if (item.kind === "boll") {
      const upper = chart.addSeries(LineSeries, {
        color: item.color, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false,
      }, index);
      const lower = chart.addSeries(LineSeries, {
        color: item.color, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false,
      }, index);
      disposables.push(() => chart.removeSeries(upper), () => chart.removeSeries(lower));
      updates.push((_bars, values, times) => {
        bucket.clear();
        const data = bollingerBands(values, item.length, item.mult);
        line.setData(seriesData(data.middle, times));
        upper.setData(seriesData(data.upper, times));
        lower.setData(seriesData(data.lower, times));
        for (let i = 0; i < times.length; i++) {
          const m = data.middle[i], u = data.upper[i], l = data.lower[i];
          if (m !== undefined && u !== undefined && l !== undefined) {
            bucket.set(times[i]!, { kind: "boll", upper: u, middle: m, lower: l });
          }
        }
      });
    } else if (item.kind === "vwap") {
      updates.push((bars, _values, times) => {
        bucket.clear();
        const calculated = volumeWeightedAverage(bars, daily);
        line.setData(seriesData(calculated, times));
        for (let i = 0; i < times.length; i++) {
          const val = calculated[i];
          if (val !== undefined) bucket.set(times[i]!, { kind: "vwap", value: val });
        }
      });
    } else {
      if (item.kind === "rsi") {
        const guide = { color: "rgba(120, 123, 134, 0.45)", lineWidth: 1 as const, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "" };
        line.createPriceLine({ ...guide, price: 70 });
        line.createPriceLine({ ...guide, price: 30 });
      }
      updates.push((_bars, values, times) => {
        bucket.clear();
        const calculated = item.kind === "ma"
          ? movingAverage(values, item.length)
          : item.kind === "ema"
            ? ema(values, item.length)
            : relativeStrength(values, item.length);
        line.setData(seriesData(calculated, times));
        for (let i = 0; i < times.length; i++) {
          const val = calculated[i];
          if (val !== undefined) bucket.set(times[i]!, { kind: item.kind, value: val });
        }
      });
    }
  }
  applyPriceVolumeStretch(chart);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const emit = () => {
    if (!onUpdated) return;
    const snapshot = new Map<string, Map<Time, IndicatorReading>>();
    for (const [id, bucket] of readings) snapshot.set(id, new Map(bucket));
    onUpdated(snapshot);
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!updates.length) {
      emit();
      return;
    }
    const rawBars = getBars();
    if (rawBars.length > 0) {
      const values = rawBars.map(bar => bar.close);
      const times = rawBars.map(bar => Math.floor(bar.time / 1000) as UTCTimestamp);
      for (const update of updates) update(rawBars, values, times);
    } else {
      const data = candles.data().flatMap(bar => "close" in bar ? [{
        time: typeof bar.time === "number" ? bar.time * 1000 : 0,
        open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: 0,
      }] : []);
      const values = data.map(bar => bar.close);
      const times = candles.data().map(bar => bar.time);
      for (const update of updates) update(data, values, times);
    }
    emit();
  };
  refresh();
  return {
    refresh,
    tick() {
      if (updates.length && timer === undefined) timer = setTimeout(refresh, 500);
    },
    dispose() {
      clearTimeout(timer);
      for (const remove of disposables.reverse()) remove();
    },
  };
}

const ratios = [0, .236, .382, .5, .618, .786, 1];
const fibBandColors = [
  "rgba(120, 123, 134, 0.08)",
  "rgba(242, 54, 69, 0.08)",
  "rgba(245, 158, 11, 0.08)",
  "rgba(8, 153, 129, 0.08)",
  "rgba(41, 98, 255, 0.08)",
  "rgba(139, 92, 246, 0.08)",
];
const dash = { solid: [], dashed: [6, 4], dotted: [2, 3] };
const lineStyles = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted } as const;

function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function extendRay(x1: number, y1: number, x2: number, y2: number, width: number, height: number): [number, number] {
  const dx = x2 - x1, dy = y2 - y1;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return [x2, y2];
  const candidates: number[] = [];
  if (dx > 0) candidates.push((width - x1) / dx);
  else if (dx < 0) candidates.push((0 - x1) / dx);
  if (dy > 0) candidates.push((height - y1) / dy);
  else if (dy < 0) candidates.push((0 - y1) / dy);
  const t = Math.max(1, ...candidates.filter(v => Number.isFinite(v) && v > 0));
  return [x1 + dx * t, y1 + dy * t];
}

function formatDuration(seconds: number) {
  const abs = Math.abs(seconds);
  const days = Math.floor(abs / 86_400);
  const hours = Math.floor((abs % 86_400) / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}天 ${hours}时` : `${days}天`;
  if (hours > 0) return mins > 0 ? `${hours}时 ${mins}分` : `${hours}时`;
  return `${Math.max(1, mins)}分`;
}

export function hitTestDrawing(
  chart: IChartApi,
  candles: PriceSeries,
  drawings: ReadonlyArray<Drawing>,
  x: number,
  y: number,
  canvasWidth: number,
  canvasHeight: number,
): DrawingHit | null {
  const threshold = 7;
  for (let i = drawings.length - 1; i >= 0; i--) {
    const item = drawings[i]!;
    const [first, second] = item.points;
    const y1 = candles.priceToCoordinate(first.price);
    if (y1 === null) continue;
    if (item.kind === "horizontal") {
      if (Math.abs(y - y1) <= threshold) return { id: item.id, handle: 0 };
      continue;
    }
    if (!("time" in first) || !second) continue;
    const x1 = chart.timeScale().timeToCoordinate(first.time as UTCTimestamp);
    const x2 = chart.timeScale().timeToCoordinate(second.time as UTCTimestamp);
    const y2 = candles.priceToCoordinate(second.price);
    if (x1 === null || x2 === null || y2 === null) continue;
    if (Math.hypot(x - x1, y - y1) <= 9) return { id: item.id, handle: 0 };
    if (Math.hypot(x - x2, y - y2) <= 9) return { id: item.id, handle: 1 };
    if (item.kind === "trend") {
      if (pointToSegmentDist(x, y, x1, y1, x2, y2) <= threshold) return { id: item.id, handle: "body" };
    } else if (item.kind === "ray") {
      const [rx, ry] = extendRay(x1, y1, x2, y2, canvasWidth, canvasHeight);
      if (pointToSegmentDist(x, y, x1, y1, rx, ry) <= threshold) return { id: item.id, handle: "body" };
    } else if (item.kind === "rect") {
      const left = Math.min(x1, x2), right = Math.max(x1, x2);
      const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
      if (x >= left - 4 && x <= right + 4 && y >= top - 4 && y <= bottom + 4) return { id: item.id, handle: "body" };
    } else if (item.kind === "fib") {
      const left = Math.min(x1, x2), right = Math.max(x1, x2);
      if (x >= left - 4 && x <= right + 4) {
        for (const ratio of ratios) {
          const fraction = item.reverse ? ratio : 1 - ratio;
          const level = first.price + fraction * (second.price - first.price);
          const ly = candles.priceToCoordinate(level);
          if (ly !== null && Math.abs(y - ly) <= threshold) return { id: item.id, handle: "body" };
        }
      }
    }
  }
  return null;
}

export function attachDrawings(
  chart: IChartApi,
  candles: PriceSeries,
  drawings: Drawing[],
  options?: {
    hidden?: boolean;
    selectedId?: string;
    preview?: DrawingPreview;
    measure?: MeasureSpan;
  },
) {
  const hidden = options?.hidden === true;
  const visibleDrawings = hidden ? [] : drawings;
  const priceLines: IPriceLine[] = [];

  // Native right-axis price tags for horizontal drawings.
  for (const item of visibleDrawings) {
    if (item.kind !== "horizontal") continue;
    priceLines.push(candles.createPriceLine({
      price: item.points[0].price,
      color: item.color,
      lineWidth: item.width as 1 | 2 | 3 | 4,
      lineStyle: lineStyles[item.style],
      axisLabelVisible: true,
      title: "",
    }));
  }

  const drawHandle = (context: CanvasRenderingContext2D, x: number, y: number, color: string) => {
    context.save();
    context.beginPath();
    context.arc(x, y, 4.5, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = color;
    context.stroke();
    context.restore();
  };

  const drawShape = (
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    kind: Drawing["kind"],
    first: { price: number; time?: number },
    second: Anchor | undefined,
    color: string,
    lineWidth: number,
    style: Drawing["style"],
    reverse: boolean | undefined,
    selected: boolean,
    isPreview: boolean,
  ) => {
    const y1 = candles.priceToCoordinate(first.price);
    if (y1 === null) return;
    context.save();
    if (isPreview) context.globalAlpha = 0.72;
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.setLineDash(isPreview ? [5, 4] : dash[style]);

    const segment = (ax: number, ay: number, bx: number, by: number) => {
      context.beginPath();
      context.moveTo(ax, ay);
      context.lineTo(bx, by);
      context.stroke();
    };

    if (kind === "horizontal") {
      if (isPreview) segment(0, y1, width, y1);
      if (selected) {
        drawHandle(context, Math.min(width - 24, width * 0.5), y1, color);
      }
      context.restore();
      return;
    }

    if (first.time === undefined || !second) {
      context.restore();
      return;
    }
    const x1 = chart.timeScale().timeToCoordinate(first.time as UTCTimestamp);
    const x2 = chart.timeScale().timeToCoordinate(second.time as UTCTimestamp);
    const y2 = candles.priceToCoordinate(second.price);
    if (x1 === null || x2 === null || y2 === null) {
      context.restore();
      return;
    }

    if (kind === "trend") {
      segment(x1, y1, x2, y2);
    } else if (kind === "ray") {
      const [rx, ry] = extendRay(x1, y1, x2, y2, width, height);
      segment(x1, y1, rx, ry);
    } else if (kind === "rect") {
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const rectW = Math.abs(x2 - x1), rectH = Math.abs(y2 - y1);
      context.save();
      context.globalAlpha = isPreview ? 0.1 : 0.14;
      context.fillStyle = color;
      context.fillRect(left, top, rectW, rectH);
      context.restore();
      context.strokeRect(left, top, rectW, rectH);
    } else if (kind === "fib") {
      const left = Math.min(x1, x2), right = Math.max(x1, x2);
      const levelYs: { ratio: number; level: number; y: number }[] = [];
      for (const ratio of ratios) {
        const fraction = reverse ? ratio : 1 - ratio;
        const level = first.price + fraction * (second.price - first.price);
        const ly = candles.priceToCoordinate(level);
        if (ly !== null) levelYs.push({ ratio, level, y: ly });
      }
      for (let i = 0; i < levelYs.length - 1; i++) {
        const a = levelYs[i]!, b = levelYs[i + 1]!;
        context.save();
        context.fillStyle = fibBandColors[i % fibBandColors.length]!;
        context.fillRect(left, Math.min(a.y, b.y), right - left, Math.abs(b.y - a.y));
        context.restore();
      }
      for (const entry of levelYs) {
        segment(left, entry.y, right, entry.y);
        context.fillStyle = color;
        context.font = "11px system-ui";
        context.fillText(`${entry.ratio} (${quotePrice(entry.level)})`, left + 4, entry.y - 3);
      }
    }

    if (selected) {
      drawHandle(context, x1, y1, color);
      drawHandle(context, x2, y2, color);
    }
    context.restore();
  };

  const drawMeasure = (context: CanvasRenderingContext2D, width: number, span: MeasureSpan) => {
    const x1 = chart.timeScale().timeToCoordinate(span.first.time as UTCTimestamp);
    const x2 = chart.timeScale().timeToCoordinate(span.current.time as UTCTimestamp);
    const y1 = candles.priceToCoordinate(span.first.price);
    const y2 = candles.priceToCoordinate(span.current.price);
    if (x1 === null || x2 === null || y1 === null || y2 === null) return;
    const diff = span.current.price - span.first.price;
    const pct = span.first.price > 0 ? (diff / span.first.price) * 100 : 0;
    const positive = diff >= 0;
    const accent = positive ? "#d94d5a" : "#089981";
    const fill = positive ? "rgba(217, 77, 90, 0.14)" : "rgba(8, 153, 129, 0.14)";
    const left = Math.min(x1, x2), top = Math.min(y1, y2);
    const rectW = Math.abs(x2 - x1), rectH = Math.abs(y2 - y1);

    context.save();
    context.fillStyle = fill;
    context.fillRect(left, top, rectW, rectH);
    context.strokeStyle = accent;
    context.lineWidth = 1;
    context.setLineDash([4, 3]);
    context.strokeRect(left, top, rectW, rectH);

    // Center crosshair arrows inside box.
    context.setLineDash([]);
    const midX = left + rectW / 2, midY = top + rectH / 2;
    context.beginPath();
    context.moveTo(left, midY);
    context.lineTo(left + rectW, midY);
    context.moveTo(midX, top);
    context.lineTo(midX, top + rectH);
    context.stroke();

    const line1 = `${quoteChange(diff)} (${quoteChange(pct, true)})`;
    const line2 = `${span.barsCount} 根 K 线 · ${formatDuration(span.current.time - span.first.time)}`;
    context.font = "600 11.5px system-ui";
    const w1 = context.measureText(line1).width;
    context.font = "11px system-ui";
    const w2 = context.measureText(line2).width;
    const boxW = Math.max(w1, w2) + 18;
    const boxH = 38;
    const boxX = Math.max(6, Math.min(width - boxW - 6, midX - boxW / 2));
    const boxY = positive ? Math.max(6, top - boxH - 8) : top + rectH + 8;

    context.fillStyle = accent;
    context.beginPath();
    context.roundRect(boxX, boxY, boxW, boxH, 5);
    context.fill();
    context.fillStyle = "#ffffff";
    context.textAlign = "center";
    context.font = "600 11.5px system-ui";
    context.fillText(line1, boxX + boxW / 2, boxY + 16);
    context.font = "11px system-ui";
    context.fillText(line2, boxX + boxW / 2, boxY + 31);
    context.restore();
  };

  const hasCanvasWork = visibleDrawings.length > 0 || Boolean(options?.preview) || Boolean(options?.measure);
  let layer: ISeriesPrimitive | undefined;
  if (hasCanvasWork) {
    const renderer: IPrimitivePaneRenderer = {
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          for (const item of visibleDrawings) {
            const [first, second] = item.points;
            drawShape(
              context, mediaSize.width, mediaSize.height, item.kind, first, second,
              item.color, item.width, item.style, item.kind === "fib" ? item.reverse : undefined,
              item.id === options?.selectedId, false,
            );
          }
          if (options?.preview) {
            const prev = options.preview;
            if (prev.kind === "horizontal") {
              drawShape(context, mediaSize.width, mediaSize.height, "horizontal", prev.current, undefined, "#2962ff", 1, "dashed", false, false, true);
            } else if (prev.first) {
              drawShape(context, mediaSize.width, mediaSize.height, prev.kind, prev.first, prev.current, "#2962ff", 1, "dashed", false, false, true);
            }
          }
          if (options?.measure) {
            drawMeasure(context, mediaSize.width, options.measure);
          }
        });
      },
    };
    const view = { renderer: () => renderer, zOrder: () => "top" as const };
    layer = { paneViews: () => [view] };
    candles.attachPrimitive(layer);
  }

  return () => {
    if (layer) candles.detachPrimitive(layer);
    for (const line of priceLines) candles.removePriceLine(line);
  };
}
