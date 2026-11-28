import { z } from "zod";
import { chartSelectionSchema, chartSymbolCodePattern } from "../schema";

const id = z.string().regex(/^[\da-z_-]{1,128}$/i);
export const colorSchema = z.string().regex(/^#[\da-f]{6}$/i);
const period = z.int().min(1).max(500);
const mult = z.number().min(0.1).max(10);
const time = z.int().positive().max(253402300799);
const point = z.object({ time, price: z.number() }).strict();

const study = z.object({ id, color: colorSchema, visible: z.boolean().optional() });
export const indicatorSchema = z.discriminatedUnion("kind", [
  study.extend({ kind: z.literal("ma"), length: period }).strict(),
  study.extend({ kind: z.literal("ema"), length: period }).strict(),
  study.extend({ kind: z.literal("boll"), length: period, mult }).strict(),
  study.extend({ kind: z.literal("vwap") }).strict(),
  study.extend({ kind: z.literal("rsi"), length: period }).strict(),
  study.extend({
    kind: z.literal("macd"), fast: period, slow: period, signal: period,
  }).strict().refine(item => item.fast < item.slow),
]);

const drawing = z.object({
  id, symbol: z.string().regex(chartSymbolCodePattern), resolution: chartSelectionSchema.shape.resolution, color: colorSchema,
  width: z.int().min(1).max(4), style: z.enum(["solid", "dashed", "dotted"]),
});
export const drawingSchema = z.discriminatedUnion("kind", [
  drawing.extend({ kind: z.literal("horizontal"), points: z.tuple([z.object({ price: z.number() }).strict()]) }).strict(),
  drawing.extend({ kind: z.literal("trend"), points: z.tuple([point, point]) }).strict(),
  drawing.extend({ kind: z.literal("ray"), points: z.tuple([point, point]) }).strict(),
  drawing.extend({ kind: z.literal("rect"), points: z.tuple([point, point]) }).strict(),
  drawing.extend({ kind: z.literal("fib"), points: z.tuple([point, point]), reverse: z.boolean().optional() }).strict(),
]).refine(item => item.kind === "horizontal" || item.points[0].time !== item.points[1].time);

export const maxIndicators = 12;
export const maxDrawings = 250;
export const previewLayoutName = "lwc:layout";
export const previewLayoutSchema = z.object({
  version: z.literal(1),
  sourceRevision: z.int().positive().optional(),
  indicators: z.array(indicatorSchema).max(maxIndicators),
  drawings: z.array(drawingSchema).max(maxDrawings),
}).strict().refine(({ indicators, drawings }) => {
  const ids = [...indicators, ...drawings].map(item => item.id);
  return new Set(ids).size === ids.length;
});

export type PreviewLayout = z.infer<typeof previewLayoutSchema>;
export type Indicator = z.infer<typeof indicatorSchema>;
export type Drawing = z.infer<typeof drawingSchema>;
export type Anchor = z.infer<typeof point>;

export const emptyLayout: PreviewLayout = { version: 1, indicators: [], drawings: [] };
export const indicatorNames = {
  ma: "移动平均线 (MA)",
  ema: "指数均线 (EMA)",
  boll: "布林带 (BOLL)",
  vwap: "成交量加权均价 (VWAP)",
  rsi: "相对强弱指标 (RSI)",
  macd: "MACD",
} as const;
export const drawingNames = {
  horizontal: "水平线",
  trend: "趋势线",
  ray: "射线",
  rect: "价格区间",
  fib: "斐波那契回撤",
} as const;

export function indicatorSummary(item: Indicator) {
  switch (item.kind) {
    case "ma": return `MA (${item.length})`;
    case "ema": return `EMA (${item.length})`;
    case "boll": return `BOLL (${item.length}, ${item.mult})`;
    case "vwap": return "VWAP";
    case "rsi": return `RSI (${item.length})`;
    case "macd": return `MACD (${item.fast}, ${item.slow}, ${item.signal})`;
  }
}

export function layoutID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
}
