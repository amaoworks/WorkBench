const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
export function quoteNumber(value: number | null | undefined) {
  return value == null ? "—" : number.format(value);
}

export function quoteChange(value: number | null | undefined, percent = false) {
  if (value == null) return "—";
  return (value > 0 ? "+" : "") + quoteNumber(value) + (percent ? "%" : "");
}

export function quoteTone(value: number | null | undefined) {
  return value && value > 0 ? "pnl-up" : value && value < 0 ? "pnl-down" : undefined;
}

