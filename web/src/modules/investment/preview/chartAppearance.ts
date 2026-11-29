import {
  defaultChartSettings, defaultChartType,
  type ChartSettings, type ChartType,
} from "./layoutSchema";

export const chartTypeOptions: ReadonlyArray<{ value: ChartType; name: string; short: string }> = [
  { value: "candles", name: "蜡烛图", short: "蜡烛" },
  { value: "hollow", name: "空心蜡烛", short: "空心" },
  { value: "bars", name: "美国线", short: "美国线" },
  { value: "line", name: "折线图", short: "折线" },
  { value: "area", name: "面积图", short: "面积" },
  { value: "heikin", name: "平均 K 线 (Heikin Ashi)", short: "平均K" },
];

export function resolvedChartType(value?: ChartType) {
  return value ?? defaultChartType;
}

export function resolvedChartSettings(value?: ChartSettings): Required<Omit<ChartSettings, "precision">> & Pick<ChartSettings, "precision"> {
  return {
    grid: value?.grid ?? defaultChartSettings.grid,
    lastPriceLine: value?.lastPriceLine ?? defaultChartSettings.lastPriceLine,
    scaleMode: value?.scaleMode ?? defaultChartSettings.scaleMode,
    autoScale: value?.autoScale ?? defaultChartSettings.autoScale,
    gridContrast: value?.gridContrast ?? defaultChartSettings.gridContrast,
    precision: value?.precision,
  };
}
