import { ChevronDown, Maximize2, Minimize2, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { Select } from "../../../components/ui/Select";
import { formatDateTime } from "../../../shared/format";
import { orderInstructions, orderStatusLabels, orderTypeLabels } from "../orderLabels";
import type { OrderDraftSeed } from "./OrderPanel";
import { errorMessage } from "./queries";
import { quoteChange, quoteNumber, quotePrice, quoteTone } from "./quoteFormat";
import { SaveFeedback } from "./SaveFeedback";
import { executionsSchema, tradeSymbol, working, type Execution, type TradingSnapshot } from "./tradingSchema";
import type { TradingController } from "./useTrading";

type TradingTab = "positions" | "working" | "history" | "executions";
type Position = TradingSnapshot["positions"][number];

function normalizeSymbol(code: string) {
  return code.trim().replace(/ +/g, " ");
}

export default function TradingPanel({
  trading, symbol, tall, notice, reviewing,
  onToggleTall, onCollapse, onSelectSymbol, onExecutions,
  onOpenOrder, onEditOrder, onCancelOrder,
}: {
  trading: TradingController;
  symbol: string;
  tall: boolean;
  notice?: { text: string; error?: boolean };
  reviewing: boolean;
  onToggleTall(): void;
  onCollapse(): void;
  onSelectSymbol(symbol: string): void;
  onExecutions(rows: Execution[] | undefined): void;
  onOpenOrder(draft: Omit<OrderDraftSeed, "nonce">): void;
  onEditOrder(orderId: string): void;
  onCancelOrder(orderId: string, trigger: HTMLElement): void;
}) {
  const { state, snapshot } = trading;
  const [tab, setTab] = useState<TradingTab>("positions");
  const account = state?.accounts.find(entry => entry.id === state.account);
  const positions = snapshot?.positions ?? [];
  const workingOrders = snapshot?.orders.filter(order => working(order.rawStatus)) ?? [];
  const historyOrders = snapshot?.orders.filter(order => !working(order.rawStatus)) ?? [];

  function openPositionOrder(position: Position, mode: "close" | "add") {
    const code = normalizeSymbol(position.symbol);
    const isShort = position.direction === "卖空";
    const isOption = position.assetTypeLabel === "期权";
    onSelectSymbol(code);
    if (mode === "close") {
      onOpenOrder({
        symbol: code,
        side: isShort ? 1 : -1,
        isClose: isShort || isOption,
        type: 1,
        qty: Math.abs(position.qty),
        limitPrice: position.marketPrice ?? undefined,
      });
    } else {
      onOpenOrder({
        symbol: code,
        side: isShort ? -1 : 1,
        isClose: false,
        type: 1,
        limitPrice: position.marketPrice ?? undefined,
      });
    }
  }

  return (
    <>
      <div className="tv-dock-bar">
        <div className="tv-dock-tabs" role="group" aria-label="交易面板视图">
          {([
            ["positions", "持仓", snapshot ? positions.length : undefined],
            ["working", "当前订单", snapshot ? workingOrders.length : undefined],
            ["history", "历史订单", snapshot ? historyOrders.length : undefined],
            ["executions", "成交", undefined],
          ] as const).map(([id, title, count]) => (
            <button
              key={id}
              type="button"
              className="tv-dock-tab"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              <span>{title}</span>
              {count !== undefined && <span className="tv-muted tv-num">({count})</span>}
            </button>
          ))}
        </div>
        <div className="tv-dock-meta">
          {state && account && (
            <>
              <Select
                className="tv-select"
                aria-label="交易账户"
                value={account.id}
                options={state.accounts.map(item => ({ value: item.id, label: item.name }))}
                onValueChange={next => trading.choose(next)}
              />
              {snapshot?.balances && (
                <div className="tv-dock-balances" aria-label="账户余额">
                  <div><span>净值</span><strong>{quotePrice(snapshot.balances.equity)}</strong></div>
                  <div><span>现金</span><strong>{quotePrice(snapshot.balances.cash)}</strong></div>
                  <div><span>购买力</span><strong>{quotePrice(snapshot.balances.buyingPower)}</strong></div>
                </div>
              )}
            </>
          )}
          <button
            type="button"
            className="tv-icon-btn"
            title={tall ? "恢复默认高度" : "加高交易面板"}
            aria-label={tall ? "恢复默认高度" : "加高交易面板"}
            onClick={onToggleTall}
          >
            {tall ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            className="tv-icon-btn"
            title="收起交易面板"
            aria-label="收起交易面板"
            onClick={onCollapse}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      </div>

      <div className="tv-dock-body">
        {trading.issue && (
          <div className="tv-dock-alert">
            <SaveFeedback issue={trading.issue} title="交易账户偏好未保存" retry={trading.retry} reload={trading.reload} />
          </div>
        )}
        {trading.error && (
          <div className="tv-dock-alert">
            <Notice tone="danger" title="交易数据读取失败" action={
              <Button size="sm" variant="secondary" onClick={() => state?.connected ? state.broker.refresh() : trading.reload()}>重试</Button>
            }>{trading.error}</Notice>
          </div>
        )}
        {!state && !trading.error && <p className="tv-dock-msg" role="status">正在读取 Schwab 账户…</p>}
        {state && account && (
          <>
            <div className="tv-dock-alert preview-row-controls">
              <Button
                size="sm"
                disabled={!state.connected || !snapshot || !tradeSymbol(symbol)}
                onClick={() => onOpenOrder({ symbol })}
              >
                <Plus size={13} aria-hidden="true" />下单 {tradeSymbol(symbol) ? symbol : ""}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => state.broker.refresh()}>
                <RefreshCw size={12} aria-hidden="true" />刷新
              </Button>
              {!state.connected && <span role="status" className="tv-muted">正在恢复交易连接…</span>}
              {reviewing && <span role="status" className="tv-muted">正在核对订单…</span>}
              {notice && (
                <span role={notice.error ? "alert" : "status"} className={notice.error ? "pnl-up" : "tv-muted"}>
                  {notice.text}
                </span>
              )}
            </div>

            {!snapshot && <p className="tv-dock-msg" role="status">正在读取持仓和订单…</p>}

            {snapshot && tab === "positions" && (
              positions.length === 0 ? <p className="tv-dock-msg">暂无持仓</p> : (
                <table className="tv-table" aria-label="Schwab 持仓">
                  <thead>
                    <tr>
                      <th>标的</th>
                      <th>方向</th>
                      <th className="num">数量</th>
                      <th className="num">均价</th>
                      <th className="num">现价</th>
                      <th className="num">市值</th>
                      <th className="num">未实现盈亏</th>
                      <th className="num">当日盈亏</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {positions.map(position => {
                      const mult = position.assetTypeLabel === "期权" ? 100 : 1;
                      const marketValue = position.marketPrice != null ? Math.abs(position.qty) * position.marketPrice * mult : null;
                      const costBasis = Math.abs(position.qty) * position.avgPrice * mult;
                      const plPct = position.pl != null && costBasis > 0 ? (position.pl / costBasis) * 100 : null;
                      const canTradePos = state.connected && Boolean(tradeSymbol(normalizeSymbol(position.symbol)));
                      return (
                        <tr key={position.id}>
                          <td>
                            <button
                              type="button"
                              className="tv-wl-sym"
                              onClick={() => onSelectSymbol(normalizeSymbol(position.symbol))}
                            >
                              {position.symbol}
                            </button>
                          </td>
                          <td>
                            <span>{position.direction}</span>
                            {position.assetTypeLabel && <span className="tv-muted"> · {position.assetTypeLabel}</span>}
                          </td>
                          <td className="num">{quoteNumber(position.qty)}</td>
                          <td className="num">{quotePrice(position.avgPrice)}</td>
                          <td className="num">{quotePrice(position.marketPrice)}</td>
                          <td className="num">{quotePrice(marketValue)}</td>
                          <td className={"num " + (quoteTone(position.pl) ?? "")}>
                            {quotePrice(position.pl)}
                            {plPct != null && <span className="tv-pl-pct"> ({quoteChange(plPct, true)})</span>}
                          </td>
                          <td className={"num " + (quoteTone(position.dailyPnL) ?? "")}>{quotePrice(position.dailyPnL)}</td>
                          <td>
                            <div className="preview-row-controls">
                              <button
                                type="button"
                                className="tv-link-btn"
                                disabled={!canTradePos}
                                onClick={() => openPositionOrder(position, "add")}
                              >
                                加仓
                              </button>
                              <button
                                type="button"
                                className="tv-link-btn pnl-up"
                                disabled={!canTradePos}
                                onClick={() => openPositionOrder(position, "close")}
                              >
                                平仓
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            )}

            {tab === "executions" && (
              <Executions
                key={symbol}
                account={account.id}
                symbol={symbol}
                broker={state.broker}
                connected={state.connected}
                onExecutions={onExecutions}
                fillVersion={snapshot?.orders.reduce((sum, order) => sum + (order.filledQty ?? 0), 0) ?? 0}
              />
            )}

            {snapshot && (tab === "working" || tab === "history") && (
              (tab === "working" ? workingOrders : historyOrders).length === 0 ? <p className="tv-dock-msg">暂无订单</p> : (
                <table className="tv-table" aria-label={tab === "working" ? "Schwab 当前订单" : "Schwab 历史订单"}>
                  <thead>
                    <tr>
                      <th>标的</th>
                      <th>状态</th>
                      <th>方向</th>
                      <th>类型</th>
                      <th className="num">限价</th>
                      <th className="num">止损价</th>
                      <th className="num">委托 / 成交</th>
                      <th className="num">成交均价</th>
                      <th>更新时间</th>
                      {tab === "working" && <th>操作</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(tab === "working" ? workingOrders : historyOrders).map(order => (
                      <tr key={order.id}>
                        <td>
                          <button
                            type="button"
                            className="tv-wl-sym"
                            onClick={() => onSelectSymbol(normalizeSymbol(order.symbol))}
                          >
                            {order.symbol}
                          </button>
                        </td>
                        <td>{orderStatusLabels[order.rawStatus ?? ""] ?? order.rawStatus ?? "—"}</td>
                        <td>{orderInstructions[order.instruction ?? ""] ?? order.instruction ?? "—"}</td>
                        <td>{orderTypeLabels[order.rawType ?? ""] ?? order.rawType ?? "—"}</td>
                        <td className="num">{quotePrice(order.limitPrice)}</td>
                        <td className="num">{quotePrice(order.stopPrice)}</td>
                        <td className="num">{quoteNumber(order.qty)} / {quoteNumber(order.filledQty)}</td>
                        <td className="num">{quotePrice(order.avgPrice)}</td>
                        <td className="tv-muted">{formatDateTime(order.updateTime)}</td>
                        {tab === "working" && (
                          <td>
                            <div className="preview-row-controls">
                              {order.editable !== false && (
                                <button
                                  type="button"
                                  className="tv-link-btn"
                                  aria-label={"改单 " + order.id}
                                  disabled={!state.connected || reviewing}
                                  onClick={() => onEditOrder(order.id)}
                                >
                                  改单
                                </button>
                              )}
                              {order.cancelable !== false && (
                                <button
                                  type="button"
                                  className="tv-link-btn pnl-up"
                                  aria-label={"撤单 " + order.id}
                                  disabled={!state.connected || reviewing}
                                  onClick={event => onCancelOrder(order.id, event.currentTarget)}
                                >
                                  撤单
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            )}
          </>
        )}
      </div>
    </>
  );
}

function Executions({ account, symbol, broker, connected, fillVersion, onExecutions }: {
  account: string; symbol: string; broker: NonNullable<TradingController["state"]>["broker"];
  connected: boolean; fillVersion: number; onExecutions(rows: Execution[] | undefined): void;
}) {
  const [rows, setRows] = useState<ReturnType<typeof executionsSchema.parse>>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => () => onExecutions(undefined), [onExecutions]);
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void broker.executions(tradeSymbol(symbol) || symbol, account, signal).then(raw => {
      const parsed = executionsSchema.parse(raw);
      if (!controller.signal.aborted) {
        setRows(parsed.sort((a, b) => b.time - a.time));
        onExecutions(parsed);
        setError("");
      }
    }).catch(failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [account, symbol, broker, connected, fillVersion, attempt, onExecutions]);

  if (error) {
    return (
      <div className="tv-dock-alert">
        <Notice tone="danger" title="无法读取成交" action={
          <Button size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>重试</Button>
        }>{error}</Notice>
      </div>
    );
  }
  if (!rows) return <p className="tv-dock-msg" role="status">正在读取 {symbol} 成交…</p>;
  if (rows.length === 0) return <p className="tv-dock-msg">暂无 {symbol} 成交</p>;
  return (
    <table className="tv-table" aria-label={symbol + " 成交"}>
      <thead>
        <tr>
          <th>标的</th>
          <th>方向</th>
          <th className="num">数量</th>
          <th className="num">成交价</th>
          <th>成交时间</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.id}>
            <td><strong>{row.symbol}</strong></td>
            <td className={row.side === 1 ? "pnl-up" : "pnl-down"}>{row.side === 1 ? "买入" : "卖出"}</td>
            <td className="num">{quoteNumber(row.qty)}</td>
            <td className="num">{quotePrice(row.price)}</td>
            <td className="tv-muted">{formatDateTime(row.time * 1000)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
