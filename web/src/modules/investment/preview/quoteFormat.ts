import type { PreviewQuote } from "../schema";

const plainNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const standardPrice = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const subDollarPrice = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function quoteNumber(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : plainNumber.format(value);
}

export function quotePrice(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  return (abs > 0 && abs < 1 ? subDollarPrice : standardPrice).format(value);
}

export function quoteChange(value: number | null | undefined, percent = false) {
  if (value == null || !Number.isFinite(value)) return "—";
  const prefix = value > 0 ? "+" : "";
  const formatted = percent ? standardPrice.format(value) : quotePrice(value);
  return prefix + formatted + (percent ? "%" : "");
}

export function quoteVolume(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return (value / 1_000_000_000).toFixed(2) + "B";
  if (abs >= 1_000_000) return (value / 1_000_000).toFixed(2) + "M";
  if (abs >= 1_000) return (value / 1_000).toFixed(2) + "K";
  return plainNumber.format(value);
}

export function quoteTone(value: number | null | undefined) {
  return value && value > 0 ? "pnl-up" : value && value < 0 ? "pnl-down" : undefined;
}

export function monitorThresholdAtPrice(price: number, quote?: PreviewQuote) {
  const previousClose = quote?.s === "ok" ? quote.v.prev_close_price : undefined;
  if (previousClose == null || previousClose <= 0) return { direction: "up" as const, threshold: "" };
  const percent = (price / previousClose - 1) * 100;
  const threshold = Math.abs(percent).toFixed(2);
  return {
    direction: percent < 0 ? "down" as const : "up" as const,
    threshold: threshold === "0.00" ? "" : threshold,
  };
}
