import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { orderInstructions } from "../orderLabels";
import type Broker from "../../../../../internal/modules/investment/chart/broker.js";
import { buildOrder } from "../../../../../internal/modules/investment/chart/broker-models.js";
import { errorMessage } from "./queries";
import {
  orderDurations, orderInputFromReview, orderInputSchema, orderSessions, orderTypes, readReviewedOrder,
  tradePayloadSchema, tradeReviewText, tradeSymbol, type OrderInput, type ReviewedOrder, type TradingAccount, type TradePayload,
} from "./tradingSchema";

export function OrderTicket({ account, broker, connected, original, symbol, onClose, onClosed, onResult }: {
  account: TradingAccount; broker: Broker; connected: boolean; original?: ReviewedOrder; symbol: string;
  onClose(): void; onClosed(): void; onResult(result: { text: string; error?: boolean }): void;
}) {
  const [input, setInput] = useState<OrderInput>(() => original ? orderInputFromReview(original) : {
    symbol: tradeSymbol(symbol), side: 1, isClose: false, type: 1, qty: 1, session: "NORMAL", duration: { type: "DAY" },
  });
  const [review, setReview] = useState<TradePayload>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const back = useRef<HTMLButtonElement>(null);
  const isOption = original?.orderLegCollection[0]?.instrument.assetType === "OPTION" || input.symbol.includes(" ");
  const limit = input.type === 1 || input.type === 4;
  const stop = input.type === 3 || input.type === 4;
  const durationEntries = Object.entries(orderDurations).filter(([key]) => input.type === 1 || key === "DAY" || key === "GTC");

  function examine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const form = new FormData(event.currentTarget);
      const draft = orderInputSchema.parse({
        ...input, qty: Number(form.get("qty")), limitPrice: limit ? Number(form.get("limit")) : undefined,
        stopPrice: stop ? Number(form.get("stop")) : undefined,
      });
      if (isOption && !Number.isSafeInteger(draft.qty)) throw new Error("期权数量须为整数");
      setReview(tradePayloadSchema.parse(buildOrder(draft, original)));
      setInput(draft);
      setError("");
      requestAnimationFrame(() => back.current?.focus());
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  async function submit() {
    if (!connected || !review || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = original ? await broker.modifyOrder({ ...input, id: original.orderId }, account.id, raw => {
        const fresh = readReviewedOrder(raw, original.orderId, "edit");
        if (JSON.stringify(fresh) !== JSON.stringify(original)) throw new Error("订单已变化，请重新核对");
      }) : await broker.placeOrder(input, account.id);
      const description = original ? "已提交改单请求" : "已提交订单";
      onResult({ text: description + (result.orderId ? " · " + result.orderId : "，请刷新订单核对") });
    } catch (failure) {
      onResult({ text: errorMessage(failure), error: true });
    } finally {
      pending.current = false;
      setBusy(false);
      onClose();
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !pending.current) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="command-overlay confirm-overlay" />
      <Dialog.Content className="module-settings-dialog preview-order-dialog" aria-describedby={undefined}
        onInteractOutside={event => event.preventDefault()} onCloseAutoFocus={event => { event.preventDefault(); onClosed(); }}>
        <Dialog.Title className="font-semibold">{review ? "核对订单" : original ? "修改订单 " + original.orderId : "新建订单"}</Dialog.Title>
        {review ? <>
          <p className="whitespace-pre-wrap">{tradeReviewText(account.name, review)}</p>
          {!connected && <p role="status">交易连接已断开</p>}
          <div className="preview-row-controls">
            <Button ref={back} variant="secondary" disabled={busy} onClick={() => setReview(undefined)}>返回编辑</Button>
            <Button disabled={busy || !connected} onClick={() => void submit()}>{busy ? "提交中…" : "确认提交"}</Button>
          </div>
        </> : <form className="preview-tool-form" onSubmit={examine}>
          <p>{account.name} · {symbol}</p>
          <label>交易方向 <select value={original ? original.orderLegCollection[0]!.instruction : input.side + ":" + input.isClose}
            disabled={Boolean(original)} onChange={event => {
              const [side, close] = event.target.value.split(":");
              setInput({ ...input, side: side === "1" ? 1 : -1, isClose: close === "true" });
            }}>
            {original ? <option value={original.orderLegCollection[0]!.instruction}>
              {orderInstructions[original.orderLegCollection[0]!.instruction]}
            </option> : <>
              <option value="1:false">{isOption ? "买入开仓" : "买入"}</option>
              <option value="-1:false">{isOption ? "卖出开仓" : "卖出"}</option>
              <option value="1:true">买入平仓</option>
              {isOption && <option value="-1:true">卖出平仓</option>}
            </>}
          </select></label>
          <label>订单类型 <select value={input.type} onChange={event => {
            const type = Number(event.target.value);
            if (type === 1 || type === 2 || type === 3 || type === 4) {
              const dayOnly = type !== 1 && (input.duration.type === "FOK" || input.duration.type === "IOC") && !original;
              const session = type !== 1 ? "NORMAL" : input.session;
              setInput({ ...input, type, session, duration: dayOnly ? { type: "DAY" } : input.duration });
            }
          }}>
            {Object.entries(orderTypes).map(([key, value]) =>
              <option key={key} value={key} disabled={original && ["IOC", "FOK"].includes(input.duration.type) && key !== "1"}>{value}</option>)}
          </select></label>
          <label>数量 <input name="qty" type="number" min={isOption ? "1" : undefined} step={isOption ? "1" : "any"}
            required defaultValue={input.qty} /></label>
          {limit && <label>订单限价 <input name="limit" type="number" step="any" required defaultValue={input.limitPrice} /></label>}
          {stop && <label>订单止损价 <input name="stop" type="number" step="any" required defaultValue={input.stopPrice} /></label>}
          <label>交易时段 <select value={input.session} onChange={event => {
            const session = event.target.value;
            if (session === "NORMAL" || session === "AM" || session === "PM" || session === "SEAMLESS") setInput({ ...input, session });
          }}>
            {Object.entries(orderSessions).map(([key, title]) => <option key={key} value={key}
              disabled={key !== "NORMAL" && (isOption || input.type !== 1 || ["FOK", "IOC"].includes(input.duration.type))}>{title}</option>)}
          </select></label>
          <label>有效期 <select value={input.duration.type} disabled={Boolean(original)} onChange={event => {
            const type = event.target.value;
            if (type === "DAY" || type === "GTC" || type === "FOK" || type === "IOC") setInput({ ...input, duration: { type } });
          }}>
            {durationEntries.map(([key, title]) => <option key={key} value={key}
              disabled={input.session !== "NORMAL" && (key === "FOK" || key === "IOC")}>{key}（{title}）</option>)}
          </select></label>
          {error && <p role="alert">{error}</p>}
          <div className="preview-row-controls">
            <Button type="submit" disabled={!connected}>核对订单</Button>
            <Button type="button" variant="ghost" onClick={onClose}>关闭</Button>
          </div>
        </form>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
