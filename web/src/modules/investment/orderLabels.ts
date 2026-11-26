export const orderStatusLabels: Record<string, string> = {
  FILLED: "已成交", WORKING: "进行中", QUEUED: "排队中", ACCEPTED: "已受理", PENDING_ACTIVATION: "待激活", NEW: "新订单",
  CANCELED: "已撤销", REJECTED: "已拒绝", EXPIRED: "已过期", REPLACED: "已改单", PENDING_CANCEL: "撤单中", PENDING_REPLACE: "改单中",
  AWAITING_PARENT_ORDER: "等待母单", AWAITING_CONDITION: "等待条件", AWAITING_STOP_CONDITION: "等待触发", AWAITING_MANUAL_REVIEW: "人工审核",
};

export const orderInstructions: Record<string, string> = {
  BUY: "买入", SELL: "卖出", BUY_TO_COVER: "买入平仓", SELL_SHORT: "卖空", BUY_TO_OPEN: "买入开仓", BUY_TO_CLOSE: "买入平仓",
  SELL_TO_OPEN: "卖出开仓", SELL_TO_CLOSE: "卖出平仓",
};

export const orderTypeLabels: Record<string, string> = {
  MARKET: "市价", LIMIT: "限价", STOP: "止损", STOP_LIMIT: "止损限价", TRAILING_STOP: "追踪止损", MARKET_ON_CLOSE: "收盘市价",
  LIMIT_ON_CLOSE: "收盘限价", NET_DEBIT: "净借", NET_CREDIT: "净贷", NET_ZERO: "净零",
};
