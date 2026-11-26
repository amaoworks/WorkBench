import { z } from "zod";
import { chartSymbolCodePattern } from "../schema";
import { orderInstructions, orderTypeLabels } from "../orderLabels";

const amount = z.number().nullish();
export const tradingAccountsSchema = z.array(z.object({ id: z.string().min(1), name: z.string().min(1) }));
export type TradingAccount = z.infer<typeof tradingAccountsSchema>[number];
export const tradingSnapshotSchema = z.object({
  account: z.string().min(1),
  balances: z.object({ equity: amount, cash: amount, buyingPower: amount }).optional(),
  positions: z.array(z.object({
    id: z.string(), symbol: z.string(), direction: z.string(), qty: z.number(), avgPrice: z.number(),
    marketPrice: amount, pl: amount, dailyPnL: amount, assetTypeLabel: z.string(),
  })),
  orders: z.array(z.object({
    id: z.string().min(1), symbol: z.string(), rawStatus: z.string().nullish(), rawType: z.string().nullish(),
    instruction: z.string().nullish(), side: z.number(), qty: z.number(), filledQty: amount, avgPrice: amount, limitPrice: amount, stopPrice: amount,
    updateTime: z.number(), editable: z.boolean().nullish(), cancelable: z.boolean().nullish(),
    legs: z.array(z.object({ symbol: z.string().nullish(), instruction: z.string().nullish(), quantity: amount })),
  })),
});
export type TradingSnapshot = z.infer<typeof tradingSnapshotSchema>;
export const executionsSchema = z.array(z.object({
  id: z.string(), symbol: z.string(), price: z.number(), qty: z.number(), time: z.number(), side: z.union([z.literal(1), z.literal(-1)]),
}));
export type Execution = z.infer<typeof executionsSchema>[number];

export const orderTypes = { 1: orderTypeLabels.LIMIT, 2: orderTypeLabels.MARKET, 3: orderTypeLabels.STOP, 4: orderTypeLabels.STOP_LIMIT };
const rawTypes = { LIMIT: 1, MARKET: 2, STOP: 3, STOP_LIMIT: 4 } as const;
export const orderSessions = { NORMAL: "常规", AM: "盘前", PM: "盘后", SEAMLESS: "延长时段" } as const;
export const orderDurations = { DAY: "当天有效", GTC: "撤销前有效", FOK: "立即全部成交，否则取消", IOC: "立即成交，否则取消" } as const;
const rawDurations = { DAY: "DAY", GOOD_TILL_CANCEL: "GTC", FILL_OR_KILL: "FOK", IMMEDIATE_OR_CANCEL: "IOC" } as const;

const terminal = new Set(["CANCELED", "EXPIRED", "REPLACED", "FILLED", "REJECTED"]);
const pending = new Set(["PENDING_CANCEL", "PENDING_REPLACE"]);
export const working = (status?: string | null) => status != null && !terminal.has(status);
const sessionSchema = z.enum(["NORMAL", "AM", "PM", "SEAMLESS"]);
const durationSchema = z.enum(["DAY", "GTC", "FOK", "IOC"]);
const rawTypeSchema = z.enum(["LIMIT", "MARKET", "STOP", "STOP_LIMIT"]);
const rawDurationSchema = z.enum(["DAY", "GOOD_TILL_CANCEL", "FILL_OR_KILL", "IMMEDIATE_OR_CANCEL"]);

const positive = z.number().positive();
export const orderInputSchema = z.object({
  symbol: z.string().regex(chartSymbolCodePattern), side: z.union([z.literal(1), z.literal(-1)]), isClose: z.boolean(),
  type: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  qty: positive, limitPrice: positive.optional(), stopPrice: positive.optional(),
  session: sessionSchema, duration: z.object({ type: durationSchema }),
});
export type OrderInput = z.infer<typeof orderInputSchema>;

export function tradeSymbol(symbol: string) {
  const option = /^([A-Z0-9]{1,6}) +(\d{6}[CP]\d{8})$/.exec(symbol);
  if (option) return option[1]!.padEnd(6, " ") + option[2];
  return /^[A-Z][A-Z0-9.-]{0,14}$/.test(symbol) ? symbol : "";
}

export const tradePayloadSchema = z.object({
  orderType: rawTypeSchema, session: sessionSchema, duration: rawDurationSchema,
  price: amount, stopPrice: amount,
  orderLegCollection: z.tuple([z.object({
    instruction: z.string().min(1), quantity: positive, instrument: z.object({ assetType: z.enum(["EQUITY", "OPTION"]), symbol: z.string().min(1) }),
  })]),
});
export type TradePayload = z.infer<typeof tradePayloadSchema>;

const rawOrderSchema = z.object({
  orderId: z.union([z.string().min(1), z.int().positive()]).transform(String),
  status: z.string(), editable: z.boolean().optional(), cancelable: z.boolean().optional(), orderStrategyType: z.string().nullish(),
  session: z.string().nullish(), duration: z.string().nullish(), orderType: z.string().nullish(),
  price: amount, stopPrice: amount, quantity: amount, filledQuantity: amount, remainingQuantity: amount,
  specialInstruction: z.string().nullish(), stopPriceLinkBasis: z.string().nullish(), stopPriceLinkType: z.string().nullish(),
  stopPriceOffset: amount, priceLinkBasis: z.string().nullish(), priceLinkType: z.string().nullish(),
  orderLegCollection: z.array(z.object({
    instruction: z.string(), quantity: amount, instrument: z.object({ symbol: z.string(), assetType: z.string() }),
  })).default([]),
  childOrderStrategies: z.array(z.unknown()).nullish(),
});
export type ReviewedOrder = z.infer<typeof rawOrderSchema>;

export function readReviewedOrder(raw: unknown, id: string, action: "edit" | "cancel") {
  const order = rawOrderSchema.parse(raw);
  const allowed = action === "edit" ? order.editable : order.cancelable;
  if (order.orderId !== id || !working(order.status) || pending.has(order.status) || allowed === false) {
    throw new Error("订单状态已变化，请刷新后核对");
  }
  if (action === "edit") {
    const leg = order.orderLegCollection[0];
    if (order.orderStrategyType !== "SINGLE" || order.orderLegCollection.length !== 1 || order.childOrderStrategies?.length ||
        (order.filledQuantity ?? 0) > 0 || !leg || !Object.hasOwn(orderInstructions, leg.instruction) ||
        (order.specialInstruction && order.specialInstruction !== "NONE") || order.stopPriceOffset ||
        (order.stopPriceLinkBasis && order.stopPriceLinkBasis !== "MANUAL") ||
        (order.priceLinkBasis && order.priceLinkBasis !== "MANUAL")) {
      throw new Error("此订单请在 Schwab 修改");
    }
  }
  return order;
}

export function orderInputFromReview(order: ReviewedOrder) {
  const leg = order.orderLegCollection[0];
  const duration = rawDurationSchema.parse(order.duration);
  const type = rawTypeSchema.parse(order.orderType);
  return orderInputSchema.parse({
    symbol: leg?.instrument.symbol, side: leg?.instruction.startsWith("BUY") ? 1 : -1, isClose: false,
    type: rawTypes[type], qty: order.quantity ?? leg?.quantity, limitPrice: type.includes("LIMIT") ? order.price : undefined,
    stopPrice: type.includes("STOP") ? order.stopPrice : undefined, session: order.session, duration: { type: rawDurations[duration] },
  });
}

export function tradeReviewText(account: string, payload: TradePayload) {
  const { instruction, instrument, quantity } = payload.orderLegCollection[0];
  return [
    account, [instrument.symbol, orderInstructions[instruction] ?? instruction, quantity, orderTypes[rawTypes[payload.orderType]]].join(" · "),
    payload.price == null ? "" : "限价 $" + payload.price,
    payload.stopPrice == null ? "" : "止损价 $" + payload.stopPrice,
    [orderSessions[payload.session], orderDurations[rawDurations[payload.duration]]].join(" · "),
  ].filter(Boolean).join("\n");
}
