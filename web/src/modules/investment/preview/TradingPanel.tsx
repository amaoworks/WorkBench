import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { formatDateTime } from "../../../shared/format";
import { orderInstructions, orderStatusLabels, orderTypeLabels } from "../orderLabels";
import { OrderTicket } from "./OrderTicket";
import { errorMessage } from "./queries";
import { quoteNumber } from "./quoteFormat";
import { SaveFeedback } from "./SaveFeedback";
import {
  executionsSchema, orderInputFromReview, readReviewedOrder, tradeSymbol, working,
  type Execution, type ReviewedOrder, type TradingSnapshot,
} from "./tradingSchema";
import { useTrading } from "./useTrading";

type Ticket = { kind: "new"; symbol: string } | { kind: "edit" | "cancel"; order: ReviewedOrder };
type TradingTab = "positions" | "working" | "history" | "executions";

export default function TradingPanel({ symbol, onSelectSymbol, onExecutions }: {
  symbol: string; onSelectSymbol(symbol: string): void; onExecutions(rows: Execution[] | undefined): void;
}) {
  const trading = useTrading();
  const { state, snapshot } = trading;
  const [tab, setTab] = useState<TradingTab>("positions");
  const account = state?.accounts.find(entry => entry.id === state.account);
  return <div className="preview-tool-form">
    {trading.issue && <SaveFeedback issue={trading.issue} title="交易账户偏好未保存" retry={trading.retry} reload={trading.reload} />}
    {trading.error && <Notice tone="danger" title="交易数据读取失败" action={
      <Button size="sm" variant="secondary" onClick={() => state?.connected ? state.broker.refresh() : trading.reload()}>重试</Button>
    }>{trading.error}</Notice>}
    {!state && !trading.error && <p role="status">正在读取 Schwab 账户…</p>}
    {state && account && <>
      <label>交易账户 <select value={account.id} onChange={event => trading.choose(event.target.value)}>
        {state.accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      {!state.connected && <p role="status">正在恢复交易连接…</p>}
      {snapshot?.balances && <dl className="preview-quote-fields">
        <dt>净值</dt><dd>{quoteNumber(snapshot.balances.equity)}</dd>
        <dt>现金</dt><dd>{quoteNumber(snapshot.balances.cash)}</dd>
        <dt>购买力</dt><dd>{quoteNumber(snapshot.balances.buyingPower)}</dd>
      </dl>}
      <AccountTrading key={account.id} account={account} broker={state.broker} connected={state.connected} snapshot={snapshot}
        symbol={symbol} tab={tab} setTab={setTab} onSelectSymbol={onSelectSymbol} onExecutions={onExecutions} />
    </>}
  </div>;
}

type Account = NonNullable<ReturnType<typeof useTrading>["state"]>;
function AccountTrading({ account, broker, connected, snapshot, symbol, tab, setTab, onSelectSymbol, onExecutions }: {
  account: Account["accounts"][number]; broker: Account["broker"]; connected: boolean; snapshot?: TradingSnapshot;
  symbol: string; tab: TradingTab; setTab(value: TradingTab): void; onSelectSymbol(symbol: string): void;
  onExecutions(rows: Execution[] | undefined): void;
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

  const positions = snapshot?.positions ?? [];
  const orders = snapshot?.orders.filter(order => working(order.rawStatus) === (tab === "working")) ?? [];
  return <>
    <div className="preview-row-controls" ref={heading} tabIndex={-1}>
      <Button size="sm" disabled={!connected || !snapshot || !tradeSymbol(symbol)} onClick={event => {
        opener.current = event.currentTarget;
        setResult(undefined);
        setTicket({ kind: "new", symbol });
      }}>新建订单</Button>
      <Button size="sm" variant="ghost" onClick={() => broker.refresh()}>刷新交易数据</Button>
    </div>
    {result && <p role={result.error ? "alert" : "status"}>{result.text}</p>}
    <div className="preview-row-controls" role="group" aria-label="交易列表">
      {([["positions", "持仓"], ["working", "当前订单"], ["history", "历史订单"], ["executions", "成交"]] as const).map(([id, title]) =>
        <Button size="sm" variant="secondary" aria-pressed={tab === id} key={id} onClick={() => setTab(id)}>{title}</Button>)}
    </div>
    {reading && <p role="status">正在核对订单…</p>}
    {!snapshot && <p role="status">正在读取持仓和订单…</p>}
    {snapshot && tab === "positions" && (positions.length === 0 ?
      <p>暂无持仓</p> : <ul className="preview-trading-list" aria-label="Schwab 持仓">{positions.map(position =>
        <li key={position.id}>
          <Button size="sm" variant="ghost" onClick={() => onSelectSymbol(position.symbol.trim().replace(/ +/g, " "))}>{position.symbol}</Button>
          <span>{position.direction} {quoteNumber(position.qty)} · {position.assetTypeLabel}</span>
          <dl className="preview-quote-fields">
            <dt>均价</dt><dd>{quoteNumber(position.avgPrice)}</dd><dt>现价</dt><dd>{quoteNumber(position.marketPrice)}</dd>
            <dt>未实现盈亏</dt><dd>{quoteNumber(position.pl)}</dd><dt>今日盈亏</dt><dd>{quoteNumber(position.dailyPnL)}</dd>
          </dl>
        </li>)}</ul>)}
    {tab === "executions" && <Executions key={symbol} account={account.id} symbol={symbol} broker={broker}
      connected={connected} onExecutions={onExecutions}
      fillVersion={snapshot?.orders.reduce((sum, order) => sum + (order.filledQty ?? 0), 0) ?? 0} />}
    {snapshot && (tab === "working" || tab === "history") && (orders.length === 0 ? <p>暂无订单</p> :
      <ul className="preview-trading-list" aria-label={tab === "working" ? "Schwab 当前订单" : "Schwab 历史订单"}>{orders.map(order =>
        <li key={order.id}>
          <div className="preview-row-controls">
            <Button size="sm" variant="ghost" onClick={() => onSelectSymbol(order.symbol.trim().replace(/ +/g, " "))}>{order.symbol}</Button>
            <span>{orderStatusLabels[order.rawStatus ?? ""] ?? order.rawStatus ?? "—"}</span>
          </div>
          <dl className="preview-quote-fields">
            <dt>订单</dt><dd>{order.id}</dd>
            <dt>方向</dt><dd>{orderInstructions[order.instruction ?? ""] ?? order.instruction ?? "—"}</dd>
            <dt>类型</dt><dd>{orderTypeLabels[order.rawType ?? ""] ?? order.rawType ?? "—"}</dd>
            <dt>委托／成交</dt><dd>{quoteNumber(order.qty)} / {quoteNumber(order.filledQty)}</dd>
            {order.avgPrice != null && <><dt>成交均价</dt><dd>{quoteNumber(order.avgPrice)}</dd></>}
            {order.limitPrice != null && <><dt>限价</dt><dd>{quoteNumber(order.limitPrice)}</dd></>}
            {order.stopPrice != null && <><dt>止损价</dt><dd>{quoteNumber(order.stopPrice)}</dd></>}
            <dt>更新时间</dt><dd>{formatDateTime(order.updateTime)}</dd>
          </dl>
          {order.legs.length > 1 && <ul aria-label="组合订单腿">{order.legs.map((leg, index) => <li key={index}>
            {leg.symbol} · {orderInstructions[leg.instruction ?? ""] ?? leg.instruction} · {quoteNumber(leg.quantity)}
          </li>)}</ul>}
          {tab === "working" && <div className="preview-row-controls">
            {order.editable !== false && <Button size="sm" variant="secondary" aria-label={"改单 " + order.id}
              disabled={!connected || reading} onClick={event => void review(event, "edit", order.id)}>改单</Button>}
            {order.cancelable !== false && <Button size="sm" variant="ghost" aria-label={"撤单 " + order.id}
              disabled={!connected || reading} onClick={event => void review(event, "cancel", order.id)}>撤单</Button>}
          </div>}
        </li>)}</ul>)}
    {ticket?.kind === "new" && <OrderTicket account={account} broker={broker} connected={connected} symbol={ticket.symbol}
      onClose={() => setTicket(undefined)} onClosed={restoreFocus} onResult={setResult} />}
    {ticket?.kind === "edit" && <OrderTicket account={account} broker={broker} connected={connected} original={ticket.order}
      symbol={ticket.order.orderLegCollection[0]!.instrument.symbol} onClose={() => setTicket(undefined)}
      onClosed={restoreFocus} onResult={setResult} />}
    <ConfirmDialog open={ticket?.kind === "cancel"} title="撤销订单" busy={canceling} confirmLabel="确认撤单" busyLabel="提交中…"
      description={ticket?.kind === "cancel" ? [
        account.name, "订单 " + ticket.order.orderId,
        ...ticket.order.orderLegCollection.map(leg => [
          leg.instrument.symbol, orderInstructions[leg.instruction] ?? leg.instruction, leg.quantity ?? "—",
        ].join(" · ")),
      ].join("\n") : undefined}
      onCancel={() => setTicket(undefined)} onClosed={restoreFocus}
      onConfirm={() => { if (ticket?.kind === "cancel") void cancel(ticket.order); }} />
  </>;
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
  return <>
    {error && <Notice tone="danger" title="无法读取成交" action={
      <Button size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>重试</Button>
    }>{error}</Notice>}
    {!rows && !error && <p role="status">正在读取成交…</p>}
    {rows?.length === 0 && <p>暂无 {symbol} 成交</p>}
    {rows && rows.length > 0 && <ul className="preview-trading-list" aria-label={symbol + " 成交"}>{rows.map(row => <li key={row.id}>
      <span>{row.side === 1 ? "买入" : "卖出"} {quoteNumber(row.qty)} · {quoteNumber(row.price)}</span>
      <div>{formatDateTime(row.time * 1000)}</div>
    </li>)}</ul>}
  </>;
}
