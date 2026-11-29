import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
});
after(() => server.close());

const { bollingerBands, ema, movingAverage, movingAverageConvergence, relativeStrength, volumeWeightedAverage } =
  await server.ssrLoadModule("/src/modules/investment/preview/chartOverlay.ts");
const { previewLayoutSchema, savedPreviewLayoutSchema } =
  await server.ssrLoadModule("/src/modules/investment/preview/layoutSchema.ts");
const { convertLegacyLayout } =
  await server.ssrLoadModule("/src/modules/investment/preview/legacyLayout.ts");
const { orderInputFromReview, readReviewedOrder, tradeReviewText, tradeSymbol, working } =
  await server.ssrLoadModule("/src/modules/investment/preview/tradingSchema.ts");
const { monitorThresholdAtPrice, quoteChange, quoteNumber, quotePrice, quoteVolume } =
  await server.ssrLoadModule("/src/modules/investment/preview/quoteFormat.ts");

test("indicator calculations produce expected SMA, RSI, EMA and MACD values", () => {
  assert.deepEqual(movingAverage([10, 20, 30, 40], 3), [undefined, undefined, 20, 30]);
  assert.deepEqual(movingAverage([], 5), []);

  const rising = relativeStrength([10, 11, 12, 13], 2);
  assert.equal(rising[0], undefined);
  assert.equal(rising[1], undefined);
  assert.equal(rising[2], 100);
  assert.equal(rising[3], 100);

  const mixed = relativeStrength([10, 12, 10, 12], 2);
  assert.equal(mixed[2], 50);
  assert.ok(mixed[3] > 50 && mixed[3] < 100);

  assert.deepEqual(ema([], 3), []);
  assert.deepEqual(ema([10, 20], 3), [10, 15]);

  const macd = movingAverageConvergence([10, 11, 12, 13, 14], 2, 4, 2);
  assert.equal(macd.macd.length, 5);
  assert.equal(macd.macd[0], 0);
  assert.ok(macd.macd[4] > 0);
  assert.equal(macd.histogram[4], macd.macd[4] - macd.average[4]);

  const boll = bollingerBands([10, 10, 10, 12], 3, 2);
  assert.equal(boll.middle[0], undefined);
  assert.equal(boll.middle[2], 10);
  assert.equal(boll.upper[2], 10);
  assert.equal(boll.lower[2], 10);
  assert.ok(boll.upper[3] > boll.middle[3] && boll.lower[3] < boll.middle[3]);

  const day1 = Date.parse("2026-11-04T15:00:00Z");
  const day2 = Date.parse("2026-11-05T15:00:00Z");
  const vwap = volumeWeightedAverage([
    { time: day1, open: 100, high: 103, low: 97, close: 100, volume: 100 },
    { time: day1 + 60_000, open: 110, high: 113, low: 107, close: 110, volume: 300 },
    { time: day2, open: 200, high: 200, low: 200, close: 200, volume: 50 },
  ], false);
  assert.equal(vwap[0], 100);
  assert.equal(vwap[1], 107.5);
  assert.equal(vwap[2], 200);
});

test("previewLayoutSchema validates ids, MACD periods, drawing anchors and optional fields", () => {
  const valid = {
    version: 1,
    sourceRevision: 3,
    indicators: [
      { id: "ma-1", kind: "ma", length: 20, color: "#2962ff" },
      { id: "ema-1", kind: "ema", length: 12, color: "#f59e0b" },
      { id: "boll-1", kind: "boll", length: 20, mult: 2, color: "#8b5cf6" },
      { id: "vwap-1", kind: "vwap", color: "#06b6d4" },
      { id: "macd-1", kind: "macd", fast: 12, slow: 26, signal: 9, color: "#1655ef", visible: false },
    ],
    drawings: [
      { id: "h-1", kind: "horizontal", symbol: "AAPL", resolution: "1D", color: "#f6902a", width: 2, style: "solid", points: [{ price: 100 }] },
      { id: "r-1", kind: "ray", symbol: "AAPL", resolution: "1D", color: "#2962ff", width: 1, style: "solid",
        points: [{ time: 1700000000, price: 95 }, { time: 1700086400, price: 110 }] },
      { id: "rect-1", kind: "rect", symbol: "AAPL", resolution: "1D", color: "#089981", width: 1, style: "dashed",
        points: [{ time: 1700000000, price: 95 }, { time: 1700086400, price: 110 }] },
      { id: "f-1", kind: "fib", symbol: "AAPL", resolution: "1D", color: "#406aab", width: 1, style: "dashed", reverse: true,
        points: [{ time: 1700000000, price: 95 }, { time: 1700086400, price: 110 }] },
    ],
  };
  assert.equal(previewLayoutSchema.safeParse(valid).success, true);

  const oldAppearance = { ...valid, chartType: "", chartSettings: { grid: false, scaleMode: "", precision: null } };
  assert.equal(previewLayoutSchema.safeParse(oldAppearance).success, false);
  const restored = savedPreviewLayoutSchema.parse(oldAppearance);
  assert.deepEqual(restored.chartSettings, { grid: false });
  assert.deepEqual(restored.drawings, valid.drawings);
  assert.equal(restored.chartType, undefined);
  assert.equal(savedPreviewLayoutSchema.parse({ ...valid, chartSettings: null }).chartSettings, undefined);

  // Duplicate ID across indicators and drawings
  assert.equal(previewLayoutSchema.safeParse({
    ...valid,
    drawings: [{ ...valid.drawings[0], id: "ma-1" }],
  }).success, false);

  // MACD fast >= slow
  assert.equal(previewLayoutSchema.safeParse({
    ...valid,
    indicators: [{ id: "bad", kind: "macd", fast: 26, slow: 12, signal: 9, color: "#1655ef" }],
  }).success, false);

  // Identical anchor timestamps for trend/fib
  assert.equal(previewLayoutSchema.safeParse({
    ...valid,
    drawings: [{ ...valid.drawings[1], points: [{ time: 1700000000, price: 95 }, { time: 1700000000, price: 110 }] }],
  }).success, false);

  // Null sourceRevision rejected
  assert.equal(previewLayoutSchema.safeParse({ ...valid, sourceRevision: null }).success, false);
});

test("convertLegacyLayout imports supported studies and drawings and reports skipped items", () => {
  const raw = {
    charts: [
      {
        panes: [{
          sources: [
            { type: "MainSeries", state: { symbol: "NASDAQ:AAPL", interval: "1D" } },
            { type: "study_Volume" },
            { type: "Study", metaInfo: { id: "Moving Average@tv-basicstudies-1" },
              state: { inputs: { length: 13, source: "close" }, styles: { plot_0: { color: "#ea26ec" } } } },
            { type: "Study", metaInfo: { id: "Moving Average@tv-basicstudies-1" },
              state: { visible: false, inputs: { length: 50, source: "close" } } },
            { type: "Study", metaInfo: { id: "Moving Average Convergence/Divergence@tv-basicstudies-1" },
              state: { inputs: { in_0: 12, in_1: 26, in_2: 9, in_3: "close" }, styles: { plot_0: { color: "#1655ef" } } } },
            { type: "LineToolHorzLine", state: { linecolor: "#f6902a", linewidth: 2 }, points: [{ price: 101.25 }] },
            { type: "LineToolTrendLine", state: { linecolor: "#406aab", linestyle: 2, extendRight: true },
              points: [{ time_t: 1762093800, price: 100 }, { time_t: 1762266600, price: 110 }] },
            { type: "LineToolFibRetracement", state: { linecolor: "#406aab", linestyle: 1, reverse: true },
              points: [
                { interval: "1D", time_t: Date.parse("2026-11-02T14:30:00Z") / 1000, price: 99, offset: 0 },
                { interval: "1D", time_t: Date.parse("2026-11-04T14:30:00Z") / 1000, price: 106, offset: 0 },
              ] },
            { type: "LineToolPitchfork", state: {} },
          ],
        }],
      },
      { panes: [{ sources: [] }] },
    ],
  };

  const report = convertLegacyLayout(raw, 4);
  assert.equal(report.layout.sourceRevision, 4);
  assert.equal(report.layout.indicators.length, 2);
  assert.equal(report.layout.indicators[0].kind, "ma");
  assert.equal(report.layout.indicators[1].kind, "macd");
  assert.equal(report.layout.drawings.length, 2);
  assert.equal(report.layout.drawings[0].kind, "horizontal");
  assert.equal(report.layout.drawings[1].kind, "fib");
  assert.equal(report.layout.drawings[1].style, "dotted");
  assert.equal(report.layout.drawings[1].reverse, true);
  assert.deepEqual(report.layout.drawings[1].points.map(point => point.time), [
    Date.parse("2026-11-02T00:00:00Z") / 1000,
    Date.parse("2026-11-04T00:00:00Z") / 1000,
  ]);
  assert.ok(report.skipped.some(item => item.includes("其余图表")));
  assert.ok(report.skipped.some(item => item.includes("已隐藏")));
  assert.ok(report.skipped.some(item => item.includes("LineToolTrendLine")));
  assert.ok(report.skipped.some(item => item.includes("LineToolPitchfork")));
  assert.throws(() => convertLegacyLayout({ charts: [] }, 1), /旧布局格式无法识别/);
});

test("tradingSchema validates symbols, order review guards and edit conversion", () => {
  assert.equal(tradeSymbol("AAPL"), "AAPL");
  assert.equal(tradeSymbol("BRK.B"), "BRK.B");
  assert.equal(tradeSymbol("AAPL 261218C00200000"), "AAPL  261218C00200000");
  assert.equal(tradeSymbol("/ES"), "");
  assert.equal(tradeSymbol("$SPX"), "");

  assert.equal(working("WORKING"), true);
  assert.equal(working("PENDING_CANCEL"), true);
  assert.equal(working("FILLED"), false);
  assert.equal(working("CANCELED"), false);

  const baseOrder = {
    orderId: 41,
    status: "WORKING",
    editable: true,
    cancelable: true,
    orderStrategyType: "SINGLE",
    session: "AM",
    duration: "GOOD_TILL_CANCEL",
    orderType: "LIMIT",
    price: 123.4,
    quantity: 2,
    filledQuantity: 0,
    orderLegCollection: [{ instruction: "SELL", quantity: 2, instrument: { symbol: "AAPL", assetType: "EQUITY" } }],
  };

  const reviewed = readReviewedOrder(baseOrder, "41", "edit");
  const input = orderInputFromReview(reviewed);
  assert.deepEqual(input, {
    symbol: "AAPL",
    side: -1,
    isClose: false,
    type: 1,
    qty: 2,
    limitPrice: 123.4,
    stopPrice: undefined,
    session: "AM",
    duration: { type: "GTC" },
  });

  const text = tradeReviewText("Schwab …1111", {
    orderType: "LIMIT",
    session: "AM",
    duration: "GOOD_TILL_CANCEL",
    price: 123.4,
    orderLegCollection: [{ instruction: "SELL", quantity: 2, instrument: { assetType: "EQUITY", symbol: "AAPL" } }],
  });
  assert.match(text, /Schwab …1111/);
  assert.match(text, /AAPL · 卖出 · 2 · 限价/);
  assert.match(text, /限价 \$123\.4/);
  assert.match(text, /盘前 · 撤销前有效/);

  // Reject mismatched ID, pending cancel, non-editable, partial fills, multi-leg, trailing stop
  assert.throws(() => readReviewedOrder(baseOrder, "42", "edit"), /订单状态已变化/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, status: "PENDING_CANCEL" }, "41", "cancel"), /订单状态已变化/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, editable: false }, "41", "edit"), /订单状态已变化/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, cancelable: false }, "41", "cancel"), /订单状态已变化/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, filledQuantity: 1 }, "41", "edit"), /请在 Schwab 修改/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, orderStrategyType: "OCO" }, "41", "edit"), /请在 Schwab 修改/);
  assert.throws(() => readReviewedOrder({ ...baseOrder, stopPriceOffset: 1 }, "41", "edit"), /请在 Schwab 修改/);
});

test("quoteFormat formats prices, changes, compact volumes and quantities consistently", () => {
  assert.equal(quotePrice(185), "185.00");
  assert.equal(quotePrice(185.5), "185.50");
  assert.equal(quotePrice(0.0456), "0.0456");
  assert.equal(quotePrice(null), "—");
  assert.equal(quoteChange(1.5), "+1.50");
  assert.equal(quoteChange(-0.5, true), "-0.50%");
  assert.equal(quoteChange(0, true), "0.00%");
  assert.equal(quoteVolume(850), "850");
  assert.equal(quoteVolume(2500), "2.50K");
  assert.equal(quoteVolume(48_291_034), "48.29M");
  assert.equal(quoteVolume(1_240_000_000), "1.24B");
  assert.equal(quoteNumber(10), "10");
});

test("monitor drafts use yesterday's close and leave unavailable thresholds blank", () => {
  const quote = { s: "ok", n: "AAPL", v: { lp: 110, prev_close_price: 100 } };
  assert.deepEqual(monitorThresholdAtPrice(115, quote), { direction: "up", threshold: "15.00" });
  assert.deepEqual(monitorThresholdAtPrice(95, quote), { direction: "down", threshold: "5.00" });
  assert.equal(monitorThresholdAtPrice(100, quote).threshold, "");
  assert.equal(monitorThresholdAtPrice(115, { ...quote, v: { lp: 110 } }).threshold, "");
});
