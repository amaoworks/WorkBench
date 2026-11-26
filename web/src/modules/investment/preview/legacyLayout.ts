import { z } from "zod";
import { chartSelectionSchema, chartSymbolCode } from "../schema";
import { futuBarTime } from "./market.js";
import {
  colorSchema, drawingSchema, emptyLayout, indicatorSchema, maxDrawings, maxIndicators,
  type Drawing, type Indicator, type PreviewLayout,
} from "./layoutSchema";

const record = z.record(z.string(), z.unknown());
const sourceSchema = z.object({
  type: z.string(), state: record.optional(), points: z.array(z.unknown()).optional(),
  metaInfo: z.object({ id: z.string() }).optional(),
});
const chartSchema = z.object({ panes: z.array(z.object({ sources: z.array(z.unknown()) })) });
const legacySchema = z.object({ charts: z.array(z.unknown()).min(1) });
const legacyPoint = z.object({ time_t: z.int().positive().max(253402300799), price: z.number(), offset: z.number().optional() });

export type ImportReport = { layout: PreviewLayout; skipped: string[]; notes: string[] };
type Source = z.infer<typeof sourceSchema>;

function color(value: unknown, fallback: string) {
  const result = colorSchema.safeParse(value);
  return result.success ? result.data : fallback;
}

function legacyIndicator(source: Source, id: string): Indicator | null {
  const name = source.metaInfo?.id.toLowerCase().split("@")[0];
  const inputs = record.safeParse(source.state?.inputs);
  if (!inputs.success) return null;
  const values = inputs.data;
  if (values.symbol || (values.source && values.source !== "close") || (values.offset && values.offset !== 0)) return null;
  const styles = record.safeParse(source.state?.styles);
  const first = styles.success ? record.safeParse(Object.values(styles.data)[0]) : null;
  const lineColor = color(first?.data?.color, "#2962ff");
  let item: unknown;
  if (name === "moving average" || name === "relative strength index") {
    item = { id, kind: name === "moving average" ? "ma" : "rsi", length: values.length, color: lineColor };
  } else if (name === "moving average convergence/divergence") {
    if ((values.in_3 && values.in_3 !== "close") || (values.oscillatorMAType && values.oscillatorMAType !== "EMA") ||
        (values.signalLineMAType && values.signalLineMAType !== "EMA")) return null;
    item = { id, kind: "macd", fast: values.in_0, slow: values.in_1, signal: values.in_2, color: lineColor };
  }
  const parsed = indicatorSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
}

function legacyDrawing(source: Source, id: string, fallback: Record<string, unknown>): Drawing | null {
  const kinds = { LineToolHorzLine: "horizontal", LineToolTrendLine: "trend", LineToolFibRetracement: "fib" } as const;
  const kind = Object.entries(kinds).find(([type]) => type === source.type)?.[1];
  if (!kind) return null;
  const state = source.state ?? {};
  if (state.extendLeft === true || state.extendRight === true) return null;
  const rawSymbol = state.symbol ?? fallback.symbol;
  const symbol = typeof rawSymbol === "string" ? chartSymbolCode(rawSymbol) : "";
  const points = source.points ?? [];
  const selectedResolution = chartSelectionSchema.shape.resolution.safeParse(state.interval ??
    record.safeParse(points[0]).data?.interval ?? fallback.interval);
  if (!symbol || !selectedResolution.success) return null;
  const resolution = selectedResolution.data;
  const style = state.linestyle === 1 ? "dotted" : state.linestyle === 2 ? "dashed" : "solid";
  const width = typeof state.linewidth === "number" ? state.linewidth : 1;
  const base = { id, kind, symbol, resolution, color: color(state.linecolor, "#2962ff"), width, style };
  if (kind === "horizontal") {
    const value = record.safeParse(points[0]).data?.price;
    const parsed = drawingSchema.safeParse({ ...base, points: points.length === 1 ? [{ price: value }] : [] });
    return parsed.success ? parsed.data : null;
  }
  const parsedPoints = legacyPoint.array().safeParse(points);
  if (!parsedPoints.success || parsedPoints.data.some(point => point.offset && point.offset !== 0)) return null;
  const anchors = parsedPoints.data.map(point => ({ time: futuBarTime(resolution, point.time_t * 1000) / 1000, price: point.price }));
  const parsed = drawingSchema.safeParse({
    ...base, points: anchors, ...(kind === "fib" && state.reverse === true ? { reverse: true } : {}),
  });
  return parsed.success ? parsed.data : null;
}

export function convertLegacyLayout(value: unknown, revision: number): ImportReport {
  const legacy = legacySchema.safeParse(value);
  const chart = chartSchema.safeParse(legacy.data?.charts[0]);
  if (!legacy.success || !chart.success) throw new Error("旧布局格式无法识别。");
  const layout: PreviewLayout = { ...emptyLayout, sourceRevision: revision, indicators: [], drawings: [] };
  const skipped: string[] = [];
  const notes = new Set<string>();
  if (legacy.data.charts.length > 1) skipped.push("其余图表 · 预览支持单图");
  const sources = chart.data.panes.flatMap(pane => pane.sources);
  const main = sources.map(source => sourceSchema.safeParse(source).data).find(source => source?.type === "MainSeries")?.state ?? {};
  for (const [index, raw] of sources.entries()) {
    const parsed = sourceSchema.safeParse(raw);
    if (!parsed.success) {
      skipped.push("未知对象 · 格式无法识别");
      continue;
    }
    const source = parsed.data;
    if (source.type === "MainSeries" || source.type === "study_Volume") continue;
    const name = source.metaInfo?.id.split("@")[0] ?? source.type;
    if (source.state?.visible === false) {
      skipped.push(name + " · 已隐藏");
      continue;
    }
    const id = "legacy-" + index;
    const indicator = source.type === "Study" ? legacyIndicator(source, id) : null;
    const drawing = legacyDrawing(source, id, main);
    if (indicator && layout.indicators.length < maxIndicators) {
      layout.indicators.push(indicator);
      notes.add("指标保留核心参数，副线及其他专有显示设置使用预览样式。");
    } else if (drawing && layout.drawings.length < maxDrawings) {
      layout.drawings.push(drawing);
      if (drawing.kind === "fib") notes.add("斐波那契回撤使用预览的标准比例线和共用线条样式。");
    } else {
      skipped.push(name + (indicator || drawing ? " · 达到数量上限" : " · 类型、参数或锚点暂不支持"));
    }
  }
  return { layout, skipped, notes: [...notes] };
}
