import { ChevronDown, Maximize2, Minimize2, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { formatDateTime } from "../../../shared/format";
import { orderInstructions, orderStatusLabels, orderTypeLabels } from "../orderLabels";
import { OrderTicket } from "./OrderTicket";
import { errorMessage } from "./queries";
import { quoteNumber, quoteTone } from "./quoteFormat";
import { SaveFeedback } from "./SaveFeedback";
import {
  executionsSchema, orderInputFromReview, readReviewedOrder, tradeSymbol, working,
  type Execution, type ReviewedOrder, type TradingSnapshot,
} from "./tradingSchema";
import { useTrading } from "./useTrading";

type Ticket = { kind: "new"; symbol: string } | { kind: "edit" | "cancel"; order: ReviewedOrder };
type TradingTab = "positions" | "working" | "history" | "executions";

export default function TradingPanel({ symbol, tall, onToggleTall, onCollapse, onSelectSymbol, onExecutions }: {
  symbol: string; tall: boolean; onToggleTall(): void; onCollapse(): void;
  onSelectSymbol(symbol: string): void; onExecutions(rows: Execution[] | undefined): void;
}) {
  const trading = useTrading();
  const { state, snapshot } = trading;
  const [tab, setTab] = useState<TradingTab>("positions");
  const account = state?.accounts.find(entry => entry.id === state.account);
  const positions = snapshot?.positions ?? [];
  const workingOrders = snapshot?.orders.filter(order => working(order.rawStatus)) ?? [];
  const historyOrders = snapshot?.orders.filter(order => !working(order.rawStatus)) ?? [];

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
              <select
                aria-label="交易账户"
                value={account.id}
                onChange={event => trading.choose(event.target.value)}
              >
                {state.accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              {snapshot?.balances && (
                <div className="tv-dock-balances" aria-label="账户余额">
                  <div><span>净值</span><strong>{quoteNumber(snapshot.balances.equity)}</strong></div>
                  <div><span>现金</span><strong>{quoteNumber(snapshot.balances.cash)}</strong></div>
                  <div><span>购买力</span><strong>{quoteNumber(snapshot.balances.buyingPower)}</strong></div>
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
          <AccountTrading
            key={account.id}
            account={account}
            broker={state.broker}
            connected={state.connected}
            snapshot={snapshot}
            symbol={symbol}
            tab={tab}
            positions={positions}
            orders={tab === "working" ? workingOrders : historyOrders}
            onSelectSymbol={onSelectSymbol}
            onExecutions={onExecutions}
          />
        )}
      </div>
    </>
  );
}

type Account = NonNullable<ReturnType<typeof useTrading>["state"]>;
function AccountTrading({ account, broker, connected, snapshot, symbol, tab, positions, orders, onSelectSymbol, onExecutions }: {
  account: Account["accounts"][number]; broker: Account["broker"]; connected: boolean; snapshot?: TradingSnapshot;
  symbol: string; tab: TradingTab; positions: TradingSnapshot["positions"]; orders: TradingSnapshot["orders"];
  onSelectSymbol(symbol: string): void; onExecutions(rows: Execution[] | undefined): void;
}) {
  const [ticket, setTicket] = useState<Ticket>();
  const [result, setResult] = useState<{ text: string; error?: boolean }>();
  const [reading, setReading] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const cancelPending = useRef(false);
  const request = useRef<AbortController | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => () => request.current?.abort(), []);

  function restoreFocus() {
    if (opener.current?.isConnected) opener.current.focus();
    else heading.current?.focus();
  }

  async function review(event: MouseEvent<HTMLButtonElement>, kind: "edit" | "cancel", id: string) {
    opener.current = event.currentTarget;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setReading(true);
    setResult(undefined);
    try {
      const raw = await broker.orderForReview(account.id, id, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      const order = readReviewedOrder(raw, id, kind);
      if (kind === "edit") orderInputFromReview(order);
      if (!controller.signal.aborted) setTicket({ kind, order });
    } catch (error) {
      if (!controller.signal.aborted) setResult({ text: errorMessage(error), error: true });
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  }

  async function cancel(order: ReviewedOrder) {
    if (!connected || cancelPending.current) return;
    cancelPending.current = true;
    setCanceling(true);
    setResult(undefined);
    try {
      await broker.cancelOrder(order.orderId, account.id, fresh => {
        const current = readReviewedOrder(fresh, order.orderId, "cancel");
        if (JSON.stringify(current) !== JSON.stringify(order)) throw new Error("订单已变化，请重新核对");
      });
      setResult({ text: "已提交撤单请求 · " + order.orderId });
    } catch (error) {
      setResult({ text: errorMessage(error), error: true });
    } finally {
      cancelPending.current = false;
      setCanceling(false);
      setTicket(undefined);
    }
  }

  return (
    <>
      <div className="tv-dock-alert preview-row-controls" ref={heading} tabIndex={-1}>
        <Button
          size="sm"
          disabled={!connected || !snapshot || !tradeSymbol(symbol)}
          onClick={event => {
            opener.current = event.currentTarget;
            setResult(undefined);
            setTicket({ kind: "new", symbol });
          }}
        >
          <Plus size={13} aria-hidden="true" />下单 {tradeSymbol(symbol) ? symbol : ""}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => broker.refresh()}>
          <RefreshCw size={12} aria-hidden="true" />刷新
        </Button>
        {!connected && <span role="status" className="tv-muted">正在恢复交易连接…</span>}
        {reading && <span role="status" className="tv-muted">正在核对订单…</span>}
        {result && <span role={result.error ? "alert" : "status"} className={result.error ? "pnl-up" : "tv-muted"}>{result.text}</span>}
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
                <th className="num">未实现盈亏</th>
                <th className="num">当日盈亏</th>
                <th>类型</th>
              </tr>
            </thead>
            <tbody>
              {positions.map(position => (
                <tr key={position.id}>
                  <td>
                    <button
                      type="button"
                      className="tv-wl-sym"
                      onClick={() => onSelectSymbol(position.symbol.trim().replace(/ +/g, " "))}
                    >
                      {position.symbol}
                    </button>
                  </td>
                  <td>{position.direction}</td>
                  <td className="num">{quoteNumber(position.qty)}</td>
                  <td className="num">{quoteNumber(position.avgPrice)}</td>
                  <td className="num">{quoteNumber(position.marketPrice)}</td>
                  <td className={"num " + (quoteTone(position.pl) ?? "")}>{quoteNumber(position.pl)}</td>
                  <td className={"num " + (quoteTone(position.dailyPnL) ?? "")}>{quoteNumber(position.dailyPnL)}</td>
                  <td className="tv-muted">{position.assetTypeLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}

      {tab === "executions" && (
        <Executions
          key={symbol}
          account={account.id}
          symbol={symbol}
          broker={broker}
          connected={connected}
          onExecutions={onExecutions}
          fillVersion={snapshot?.orders.reduce((sum, order) => sum + (order.filledQty ?? 0), 0) ?? 0}
        />
      )}

      {snapshot && (tab === "working" || tab === "history") && (
        orders.length === 0 ? <p className="tv-dock-msg">暂无订单</p> : (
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
              {orders.map(order => (
                <tr key={order.id}>
                  <td>
                    <button
                      type="button"
                      className="tv-wl-sym"
                      onClick={() => onSelectSymbol(order.symbol.trim().replace(/ +/g, " "))}
                    >
                      {order.symbol}
                    </button>
                  </td>
                  <td>{orderStatusLabels[order.rawStatus ?? ""] ?? order.rawStatus ?? "—"}</td>
                  <td>{orderInstructions[order.instruction ?? ""] ?? order.instruction ?? "—"}</td>
                  <td>{orderTypeLabels[order.rawType ?? ""] ?? order.rawType ?? "—"}</td>
                  <td className="num">{quoteNumber(order.limitPrice)}</td>
                  <td className="num">{quoteNumber(order.stopPrice)}</td>
                  <td className="num">{quoteNumber(order.qty)} / {quoteNumber(order.filledQty)}</td>
                  <td className="num">{quoteNumber(order.avgPrice)}</td>
                  <td className="tv-muted">{formatDateTime(order.updateTime)}</td>
                  {tab === "working" && (
                    <td>
                      <div className="preview-row-controls">
                        {order.editable !== false && (
                          <button
                            type="button"
                            className="tv-link-btn"
                            aria-label={"改单 " + order.id}
                            disabled={!connected || reading}
                            onClick={event => void review(event, "edit", order.id)}
                          >
                            改单
                          </button>
                        )}
                        {order.cancelable !== false && (
                          <button
                            type="button"
                            className="tv-link-btn pnl-up"
                            aria-label={"撤单 " + order.id}
                            disabled={!connected || reading}
                            onClick={event => void review(event, "cancel", order.id)}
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

      {ticket?.kind === "new" && (
        <OrderTicket
          account={account}
          broker={broker}
          connected={connected}
          symbol={ticket.symbol}
          onClose={() => setTicket(undefined)}
          onClosed={restoreFocus}
          onResult={setResult}
        />
      )}
      {ticket?.kind === "edit" && (
        <OrderTicket
          account={account}
          broker={broker}
          connected={connected}
          original={ticket.order}
          symbol={ticket.order.orderLegCollection[0]!.instrument.symbol}
          onClose={() => setTicket(undefined)}
          onClosed={restoreFocus}
          onResult={setResult}
        />
      )}
      <ConfirmDialog
        open={ticket?.kind === "cancel"}
        title="撤销订单"
        busy={canceling}
        confirmLabel="确认撤单"
        busyLabel="提交中…"
        description={ticket?.kind === "cancel" ? [
          account.name, "订单 " + ticket.order.orderId,
          ...ticket.order.orderLegCollection.map(leg => [
            leg.instrument.symbol, orderInstructions[leg.instruction] ?? leg.instruction, leg.quantity ?? "—",
          ].join(" · ")),
        ].join("\n") : undefined}
        onCancel={() => setTicket(undefined)}
        onClosed={restoreFocus}
        onConfirm={() => { if (ticket?.kind === "cancel") void cancel(ticket.order); }}
      />
    </>
  );
}

function Executions({ account, symbol, broker, connected, fillVersion, onExecutions }: {
  account: string; symbol: string; broker: Account["broker"]; connected: boolean; fillVersion: number;
  onExecutions(rows: Execution[] | undefined): void;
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
            <td className="num">{quoteNumber(row.price)}</td>
            <td className="tv-muted">{formatDateTime(row.time * 1000)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
