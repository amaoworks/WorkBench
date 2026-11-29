import { z } from "zod";

export const priceRuleSchema = z.object({
  id: z.string(), symbol: z.string(), direction: z.enum(["up", "down"]), thresholdPercent: z.number(), enabled: z.boolean(),
  price: z.number().nullable(), previousClose: z.number().nullable(), changePercent: z.number().nullable(),
  quoteAt: z.string().nullable(), checkedAt: z.string().nullable(), lastError: z.string()
});
export const priceMonitorSchema = z.object({
  items: z.array(priceRuleSchema), status: z.enum(["idle", "waiting", "monitoring", "closed", "error", "stale"]),
  checkedAt: z.string().nullable(), lastError: z.string(), intervalSeconds: z.number()
});
export const priceHistorySchema = z.object({
  items: z.array(z.object({ id: z.string(), ruleId: z.string(), symbol: z.string(), direction: z.enum(["up", "down"]),
    thresholdPercent: z.number(), price: z.number(), previousClose: z.number(), changePercent: z.number(),
    quoteAt: z.string(), triggeredAt: z.string(), tradingDate: z.string(), notificationId: z.string() })),
  nextCursor: z.string()
});
export type PriceRule = z.infer<typeof priceRuleSchema>;
export type PriceRuleInput = Pick<PriceRule, "symbol" | "direction" | "thresholdPercent" | "enabled">;

export const schwabSettingsSchema = z.object({
  configured: z.boolean(),
  appKey: z.string(),
  callbackUrl: z.string(),
  hasAppSecret: z.boolean(),
  connected: z.boolean(),
  reauthorizationRequired: z.boolean(),
  tokenExpiresAt: z.string().optional(),
  lastError: z.string()
});
export type SchwabSettings = z.infer<typeof schwabSettingsSchema>;
export type SchwabSettingsInput = { appKey: string; appSecret: string; callbackUrl: string };

export const marketDataStatusSchema = z.object({
  provider: z.enum(["schwab", "futu", "none"]),
  schwabConnected: z.boolean(),
  reauthorizationRequired: z.boolean(),
  futuEnabled: z.boolean(),
  overnightEnabled: z.boolean(),
});
export type MarketDataStatus = z.infer<typeof marketDataStatusSchema>;

export const futuSettingsSchema = z.object({
  enabled: z.boolean(),
  overnightEnabled: z.boolean(),
  managed: z.boolean(),
  serviceState: z.enum(["external", "stopped", "installing", "starting", "running", "stopping", "error"]),
  serviceError: z.string(),
  account: z.string(),
  hasPassword: z.boolean(),
  connected: z.boolean(),
  qotLogined: z.boolean(),
  lastError: z.string(),
  subUsed: z.number().optional(),
  subRemain: z.number().optional(),
  historyRemain: z.number().optional()
});
export type FutuSettings = z.infer<typeof futuSettingsSchema>;
export type FutuSettingsInput = { enabled: boolean; account: string; password: string; clearPassword: boolean };

export const overnightSettingsSchema = z.object({ enabled: z.boolean(), provider: z.literal("futu"), providerEnabled: z.boolean() });

export const investmentViewSchema = z.object({ tab: z.enum(["terminal", "monitor"]), expanded: z.boolean() });
export const investmentViewPreferencesSchema = z.object({
  entries: z.object({
    view: z.object({
      revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      value: investmentViewSchema.nullable(),
    }).optional(),
  }),
});
export const investmentPreferenceSavedSchema = z.object({
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type InvestmentView = z.infer<typeof investmentViewSchema>;

// Overview cards (GET /api/modules/investment/overview/*).
const overviewStatus = z.enum(["ok", "disconnected", "reauth", "error"]);
export const overviewSessionSchema = z.enum(["pre", "regular", "post", "overnight", "closed"]);
export type OverviewSession = z.infer<typeof overviewSessionSchema>;
export const overviewSnapshotSchema = z.object({
  status: overviewStatus, message: z.string().optional(), stale: z.boolean().optional(),
  netWorth: z.number(), dayPnl: z.number(), dayPnlPct: z.number(), cash: z.number(), buyingPower: z.number(), invested: z.number(),
  accounts: z.number(), positions: z.number(),
  movers: z.array(z.object({ symbol: z.string(), description: z.string(), marketValue: z.number(), dayPnl: z.number(), dayPnlPct: z.number() })),
  symbols: z.array(z.string()), updatedAt: z.string().optional()
});
export type OverviewSnapshot = z.infer<typeof overviewSnapshotSchema>;
export const overviewQuotesSchema = z.object({
  status: overviewStatus, provider: z.enum(["schwab", "futu", "none"]), message: z.string().optional(), session: overviewSessionSchema,
  items: z.array(z.object({
    symbol: z.string(), description: z.string(), price: z.number(), changePct: z.number().optional(), session: overviewSessionSchema,
    extChangePct: z.number().optional(), held: z.boolean(), watched: z.boolean(), spark: z.array(z.number()).optional()
  })),
  updatedAt: z.string().optional()
});
export type OverviewQuotes = z.infer<typeof overviewQuotesSchema>;
export const overviewAlertsSchema = z.object({
  schwab: z.object({
    status: z.enum(["connected", "reauth", "disconnected", "unconfigured"]), lastError: z.string().optional(),
    tokenExpiresAt: z.string().optional(), refreshExpiresAt: z.string().optional()
  }),
  futu: z.object({ enabled: z.boolean(), serviceState: z.string().optional(), connected: z.boolean(), qotLogined: z.boolean(), lastError: z.string().optional() }),
  triggers: z.array(z.object({
    id: z.string(), symbol: z.string(), direction: z.enum(["up", "down"]), thresholdPercent: z.number(),
    price: z.number(), changePercent: z.number(), triggeredAt: z.string()
  }))
});
export type OverviewAlerts = z.infer<typeof overviewAlertsSchema>;

const portfolioStatus = z.enum(["ready", "unconfigured", "reauth", "error"]);
const nullableNumber = z.number().nullable();
export const portfolioPositionSchema = z.object({
  accountHash: z.string(), accountLabel: z.string(), symbol: z.string(), description: z.string(), assetType: z.string(),
  quantity: nullableNumber, averagePrice: nullableNumber, lastPrice: nullableNumber, marketValue: nullableNumber,
  dayPnl: nullableNumber, dayPnlPct: nullableNumber, unrealizedPnl: nullableNumber, unrealizedPnlPct: nullableNumber, weight: nullableNumber,
});
export const positionsResponseSchema = z.object({
  status: portfolioStatus, message: z.string().optional(), updatedAt: z.string().optional(),
  accounts: z.array(z.object({
    accountHash: z.string(), label: z.string(), netWorth: nullableNumber, cash: nullableNumber, invested: nullableNumber, dayPnl: nullableNumber,
  })),
  items: z.array(portfolioPositionSchema),
});
export type PortfolioPositions = z.infer<typeof positionsResponseSchema>;
export const portfolioOrderSchema = z.object({
  id: z.string(), accountHash: z.string(), accountLabel: z.string(), orderType: z.string(), duration: z.string(),
  legs: z.array(z.object({
    symbol: z.string(), instruction: z.string(), quantity: nullableNumber, filledQuantity: nullableNumber, averageFill: nullableNumber,
  })),
  quantity: nullableNumber, filledQuantity: nullableNumber, price: nullableNumber, stopPrice: nullableNumber, averageFill: nullableNumber,
  status: z.string(), group: z.enum(["working", "filled", "canceled", "other"]), enteredAt: z.string(), closedAt: z.string(),
});
export const ordersResponseSchema = z.object({
  status: portfolioStatus, message: z.string().optional(), updatedAt: z.string().optional(), items: z.array(portfolioOrderSchema),
});

export const netWorthPointSchema = z.object({
  day: z.string(), accountHashes: z.array(z.string()),
  netWorth: nullableNumber, cash: nullableNumber, invested: nullableNumber, dayPnl: nullableNumber,
});
export type NetWorthPoint = z.infer<typeof netWorthPointSchema>;
export const netWorthHistorySchema = z.object({
  status: portfolioStatus, message: z.string().optional(), currency: z.literal("USD"), range: z.enum(["1m", "3m", "1y", "all"]),
  account: z.string().optional(), accounts: z.array(z.string()), accountLabels: z.record(z.string(), z.string()),
  points: z.array(netWorthPointSchema), updatedAt: z.string().optional(),
});

export const previewSymbolSchema = z.object({
  symbol: z.string().min(1), description: z.string(), exchange: z.string(), type: z.string(),
});
export const previewQuoteSchema = z.object({
  s: z.enum(["ok", "error"]), n: z.string(), v: z.object({
    lp: z.number().nullish(), ch: z.number().nullish(), chp: z.number().nullish(),
    open_price: z.number().nullish(), high_price: z.number().nullish(), low_price: z.number().nullish(),
    prev_close_price: z.number().nullish(), volume: z.number().nullish(),
    bid: z.number().nullish(), ask: z.number().nullish(),
    rtc: z.number().nullish(), rch: z.number().nullish(), rchp: z.number().nullish(), rtc_time: z.number().nullish(),
    ntc: z.number().nullish(), nch: z.number().nullish(), nchp: z.number().nullish(), ntc_time: z.number().nullish(),
    cs: z.string().optional(), description: z.string().optional(), exchange: z.string().optional(),
  }),
});

export const chartSymbolCodePattern = /^[A-Z0-9$/.][A-Z0-9$./ _-]{0,199}$/;
export function chartSymbolCode(symbol: string) {
  if (symbol.startsWith("###")) return "";
  const code = symbol.split(":").at(-1)?.trim().toUpperCase() ?? "";
  return chartSymbolCodePattern.test(code) ? code : "";
}

export const chartSelectionSchema = z.object({
  symbol: z.string().trim().min(1).max(200),
  resolution: z.enum(["1", "5", "15", "30", "60", "120", "240", "1D", "1W", "1M"]),
  session: z.enum(["regular", "extended", "night", "equity24h"]),
});

export const watchlistsStateSchema = z.object({
  lists: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), symbols: z.array(z.string().min(1)) })),
  activeId: z.string(),
}).refine(({ lists, activeId }) => lists.length ? lists.some(list => list.id === activeId) : activeId === "");

export type PreviewSymbol = z.infer<typeof previewSymbolSchema>;
export type PreviewQuote = z.infer<typeof previewQuoteSchema>;
export type ChartSelection = z.infer<typeof chartSelectionSchema>;
export type WatchlistsState = z.infer<typeof watchlistsStateSchema>;
