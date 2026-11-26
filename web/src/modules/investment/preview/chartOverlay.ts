import {
  HistogramSeries, LineSeries,
  type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive,
  type Time, type UTCTimestamp,
} from "lightweight-charts";
import type { Drawing, Indicator } from "./layoutSchema";

type Point = { time: Time; value: number };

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

export function attachIndicators(chart: IChartApi, candles: ISeriesApi<"Candlestick">, indicators: Indicator[]) {
  const disposables: (() => void)[] = [];
  const updates: ((values: number[], times: Time[]) => void)[] = [];
  let pane = 0;
  for (const item of indicators) {
    const index = item.kind === "ma" ? 0 : ++pane;
    const line = chart.addSeries(LineSeries, {
      color: item.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: true,
    }, index);
    disposables.push(() => chart.removeSeries(line));
    const seriesData = (values: (number | undefined)[], times: Time[]): Point[] =>
      values.flatMap((value, i) => value === undefined ? [] : [{ time: times[i]!, value }]);
    if (item.kind === "macd") {
      const signal = chart.addSeries(LineSeries, { color: "#f59e0b", lineWidth: 1, priceLineVisible: false }, index);
      const volume = chart.addSeries(HistogramSeries, { priceLineVisible: false }, index);
      disposables.push(() => chart.removeSeries(signal), () => chart.removeSeries(volume));
      updates.push((values, times) => {
        const data = movingAverageConvergence(values, item.fast, item.slow, item.signal);
        line.setData(seriesData(data.macd, times));
        signal.setData(seriesData(data.average, times));
        volume.setData(seriesData(data.histogram, times).map(point => ({
          ...point, color: point.value >= 0 ? "#d94d5a" : "#089981",
        })));
      });
    } else {
      updates.push((values, times) => {
        const calculated = item.kind === "ma" ? movingAverage(values, item.length) : relativeStrength(values, item.length);
        line.setData(seriesData(calculated, times));
      });
    }
  }
  if (pane) {
    const [main, ...studies] = chart.panes();
    main?.setStretchFactor(Math.max(3, studies.length));
    for (const study of studies) study.setStretchFactor(1);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!updates.length) return;
    const data = candles.data().flatMap(bar => "close" in bar ? [{ time: bar.time, close: bar.close }] : []);
    const values = data.map(bar => bar.close), times = data.map(bar => bar.time);
    for (const update of updates) update(values, times);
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
const dash = { solid: [], dashed: [6, 4], dotted: [2, 3] };

export function attachDrawings(chart: IChartApi, candles: ISeriesApi<"Candlestick">, drawings: Drawing[]) {
  if (drawings.length === 0) return () => {};
  const renderer: IPrimitivePaneRenderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        for (const item of drawings) {
          const [first, second] = item.points;
          const y = candles.priceToCoordinate(first.price);
          if (y === null) continue;
          context.strokeStyle = item.color;
          context.lineWidth = item.width;
          context.setLineDash(dash[item.style]);
          const segment = (x1: number, y1: number, x2: number, y2: number) => {
            context.beginPath();
            context.moveTo(x1, y1);
            context.lineTo(x2, y2);
            context.stroke();
          };
          if (item.kind === "horizontal") {
            segment(0, y, mediaSize.width, y);
            continue;
          }
          if (!("time" in first) || !second) continue;
          const x1 = chart.timeScale().timeToCoordinate(first.time as UTCTimestamp);
          const x2 = chart.timeScale().timeToCoordinate(second.time as UTCTimestamp);
          if (x1 === null || x2 === null) continue;
          if (item.kind === "trend") {
            const y2 = candles.priceToCoordinate(second.price);
            if (y2 !== null) segment(x1, y, x2, y2);
          } else {
            for (const ratio of ratios) {
              const fraction = item.reverse ? ratio : 1 - ratio;
              const level = first.price + fraction * (second.price - first.price);
              const top = candles.priceToCoordinate(level);
              if (top === null) continue;
              segment(x1, top, x2, top);
              context.fillStyle = item.color;
              context.font = "11px system-ui";
              context.fillText(String(ratio), Math.min(x1, x2) + 4, top - 3);
            }
          }
        }
        context.restore();
      });
    },
  };
  const view = { renderer: () => renderer, zOrder: () => "top" as const };
  const layer: ISeriesPrimitive = { paneViews: () => [view] };
  candles.attachPrimitive(layer);
  return () => candles.detachPrimitive(layer);
}
