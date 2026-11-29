import { X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { Select } from "../../../components/ui/Select";
import { orderInstructions } from "../orderLabels";
import type { PreviewQuote } from "../schema";
import { buildOrder } from "../../../../../internal/modules/investment/chart/broker-models.js";
import { errorMessage } from "./queries";
import { quoteChange, quoteNumber, quotePrice, quoteTone } from "./quoteFormat";
import {
  orderDurations, orderInputFromReview, orderInputSchema, orderSessions, orderTypes, readReviewedOrder,
  tradePayloadSchema, tradeReviewText, tradeSymbol,
  type OrderInput, type ReviewedOrder, type TradePayload, type TradingSnapshot,
} from "./tradingSchema";
import type { TradingController } from "./useTrading";

export type OrderDraftSeed = {
  nonce: number;
  symbol: string;
  side?: 1 | -1;
  isClose?: boolean;
  type?: 1 | 2 | 3 | 4;
  qty?: number;
  limitPrice?: number;
  original?: ReviewedOrder;
};

type Position = TradingSnapshot["positions"][number];

function normalizeSymbol(code: string) {
  return code.trim().replace(/ +/g, " ");
}

function roundPrice(value: number) {
  return Number(value.toFixed(value > 0 && value < 1 ? 4 : 2));
}

function initialOrderInput(symbol: string, quote: PreviewQuote | undefined, seed?: OrderDraftSeed): OrderInput {
  if (seed?.original) return orderInputFromReview(seed.original);
  const side: 1 | -1 = seed?.side ?? 1;
  const type: 1 | 2 | 3 | 4 = seed?.type ?? 1;
  const qv = quote?.s === "ok" ? quote.v : undefined;
  const suggested = seed?.limitPrice ?? (side === 1 ? (qv?.ask ?? qv?.lp) : (qv?.bid ?? qv?.lp));
  return {
    symbol: tradeSymbol(seed?.symbol ?? symbol),
    side,
    isClose: seed?.isClose ?? false,
    type,
    qty: seed?.qty && seed.qty > 0 ? seed.qty : 1,
    limitPrice: (type === 1 || type === 4) && suggested && suggested > 0 ? roundPrice(suggested) : undefined,
    stopPrice: (type === 3 || type === 4) && suggested && suggested > 0 ? roundPrice(suggested) : undefined,
    session: "NORMAL",
    duration: { type: "DAY" },
  };
}

export function OrderPanel({ trading, symbol, quote, seed, onClearEdit, onResult }: {
  trading: TradingController; symbol: string; quote?: PreviewQuote; seed?: OrderDraftSeed;
  onClearEdit(): void; onResult(result: { text: string; error?: boolean }): void;
}) {
  const { state, snapshot } = trading;
  const account = state?.accounts.find(entry => entry.id === state.account);
  const targetSymbol = seed?.original?.orderLegCollection[0]?.instrument.symbol ?? seed?.symbol ?? symbol;
  const normalizedTarget = normalizeSymbol(targetSymbol);
  const position = snapshot?.positions.find(item => normalizeSymbol(item.symbol) === normalizedTarget);

  if (!state || !account) {
    return (
      <section className="tv-side-panel" aria-label="下单面板">
        <div className="tv-pane-head">
          <strong className="tv-pane-title">下单面板</strong>
        </div>
        <div className="tv-side-scroll">
          {trading.error ? (
            <Notice tone="danger" title="交易账户不可用" action={
              <Button type="button" size="sm" variant="secondary" onClick={trading.reload}>重试</Button>
            }>{trading.error}</Notice>
          ) : (
            <p className="tv-dock-msg" role="status">正在连接 Schwab 交易账户…</p>
          )}
        </div>
      </section>
    );
  }

  const formKey = [
    account.id,
    seed?.original?.orderId ?? "new",
    seed?.nonce ?? 0,
    normalizedTarget,
  ].join(":");

  return (
    <section className="tv-side-panel" aria-label="下单面板">
      <div className="tv-pane-head">
        <strong className="tv-pane-title">{seed?.original ? `修改订单 #${seed.original.orderId}` : "下单面板"}</strong>
        <div className="tv-pane-actions">
          {seed?.original && (
            <button type="button" className="tv-icon-btn" title="退出改单" aria-label="退出改单" onClick={onClearEdit}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="tv-side-scroll">
        <OrderForm
          key={formKey}
          account={account}
          accounts={state.accounts}
          broker={state.broker}
          connected={state.connected}
          balances={snapshot?.balances}
          position={position}
          positionsReady={snapshot !== undefined}
          symbol={targetSymbol}
          quote={normalizeSymbol(quote?.n ?? "") === normalizedTarget ? quote : undefined}
          seed={seed}
          onChooseAccount={trading.choose}
          onClearEdit={onClearEdit}
          onResult={onResult}
        />
      </div>
    </section>
  );
}

function OrderForm({
  account, accounts, broker, connected, balances, position, positionsReady, symbol, quote, seed,
  onChooseAccount, onClearEdit, onResult,
}: {
  account: { id: string; name: string };
  accounts: ReadonlyArray<{ id: string; name: string }>;
  broker: NonNullable<TradingController["state"]>["broker"];
  connected: boolean;
  balances?: TradingSnapshot["balances"];
  position?: Position;
  positionsReady: boolean;
  symbol: string;
  quote?: PreviewQuote;
  seed?: OrderDraftSeed;
  onChooseAccount(id: string): void;
  onClearEdit(): void;
  onResult(result: { text: string; error?: boolean }): void;
}) {
  const original = seed?.original;
  const [input, setInput] = useState<OrderInput & { longQuantity?: number }>(() => initialOrderInput(symbol, quote, seed));
  const [qtyText, setQtyText] = useState(() => String(initialOrderInput(symbol, quote, seed).qty));
  const [limitText, setLimitText] = useState(() => {
    const val = initialOrderInput(symbol, quote, seed).limitPrice;
    return val != null ? String(val) : "";
  });
  const [stopText, setStopText] = useState(() => {
    const val = initialOrderInput(symbol, quote, seed).stopPrice;
    return val != null ? String(val) : "";
  });
  const [review, setReview] = useState<TradePayload>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const back = useRef<HTMLButtonElement>(null);

  const normalizedCode = tradeSymbol(symbol);
  const isOption = original?.orderLegCollection[0]?.instrument.assetType === "OPTION" || input.symbol.includes(" ");
  const waitingForPosition = !positionsReady && !original && !isOption && input.side === -1 && !input.isClose;
  const hasLimit = input.type === 1 || input.type === 4;
  const hasStop = input.type === 3 || input.type === 4;
  const qv = quote?.s === "ok" ? quote.v : undefined;
  const livePrice = qv?.lp ?? undefined;
  const bid = qv?.bid ?? undefined;
  const ask = qv?.ask ?? undefined;

  const parsedQty = Number(qtyText);
  const parsedLimit = Number(limitText);
  const parsedStop = Number(stopText);
  const refPrice = hasLimit && Number.isFinite(parsedLimit) && parsedLimit > 0
    ? parsedLimit
    : hasStop && Number.isFinite(parsedStop) && parsedStop > 0
      ? parsedStop
      : livePrice;
  const multiplier = isOption ? 100 : 1;
  const estimatedTotal = Number.isFinite(parsedQty) && parsedQty > 0 && refPrice != null && refPrice > 0
    ? parsedQty * refPrice * multiplier
    : undefined;

  const durationOptions = Object.entries(orderDurations)
    .filter(([key]) => input.type === 1 || key === "DAY" || key === "GTC")
    .filter(([key]) => input.session === "NORMAL" || (key !== "FOK" && key !== "IOC"))
    .filter(([key]) => key !== "GTC" || input.session === "NORMAL" || input.session === "SEAMLESS" || Boolean(original && input.duration.type === "GTC"))
    .map(([key, title]) => ({ value: key, label: `${key}（${title}）` }));

  const sessionOptions = Object.entries(orderSessions)
    .filter(([key]) => key === "NORMAL" || (!isOption && input.type === 1 && !["FOK", "IOC"].includes(input.duration.type)))
    .map(([key, title]) => ({ value: key, label: title }));

  function setSide(nextSide: 1 | -1, close = false) {
    if (original) return;
    setInput(current => ({ ...current, side: nextSide, isClose: close }));
    const autoPrice = nextSide === 1 ? (ask ?? livePrice) : (bid ?? livePrice);
    if (hasLimit && autoPrice && autoPrice > 0 && (!limitText || Number(limitText) === roundPrice((nextSide === 1 ? bid : ask) ?? 0))) {
      setLimitText(String(roundPrice(autoPrice)));
    }
    setError("");
  }

  function setOrderType(type: 1 | 2 | 3 | 4) {
    const dayOnly = type !== 1 && (input.duration.type === "FOK" || input.duration.type === "IOC") && !original;
    const session = type !== 1 ? "NORMAL" : input.session;
    setInput(current => ({ ...current, type, session, duration: dayOnly ? { type: "DAY" } : current.duration }));
    const suggested = input.side === 1 ? (ask ?? livePrice) : (bid ?? livePrice);
    if ((type === 1 || type === 4) && !limitText && suggested && suggested > 0) {
      setLimitText(String(roundPrice(suggested)));
    }
    if ((type === 3 || type === 4) && !stopText && livePrice && livePrice > 0) {
      setStopText(String(roundPrice(livePrice)));
    }
    setError("");
  }

  function applyPercent(ratio: number) {
    if (input.side === -1 && position && position.qty > 0) {
      const shares = ratio >= 1 ? position.qty : Math.floor(position.qty * ratio);
      if (shares > 0) setQtyText(String(shares));
      return;
    }
    if (input.side === 1 && balances?.buyingPower && refPrice && refPrice > 0) {
      const shares = Math.floor((balances.buyingPower * ratio) / (refPrice * multiplier));
      if (shares > 0) setQtyText(String(shares));
    }
  }

  function examine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const draft = orderInputSchema.parse({
        ...input,
        symbol: original ? input.symbol : normalizedCode,
        qty: Number(qtyText),
        limitPrice: hasLimit ? Number(limitText) : undefined,
        stopPrice: hasStop ? Number(stopText) : undefined,
      });
      if (isOption && !Number.isSafeInteger(draft.qty)) throw new Error("期权数量须为整数");
      const held = position?.direction === "持有" ? position.qty : 0;
      const priced = { ...draft, longQuantity: positionsReady ? held : undefined };
      setReview(tradePayloadSchema.parse(buildOrder(priced, original)));
      setInput(priced);
      setError("");
      setStatus(undefined);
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
      const result = original
        ? await broker.modifyOrder({ ...input, id: original.orderId }, account.id, raw => {
          const fresh = readReviewedOrder(raw, original.orderId, "edit");
          if (JSON.stringify(fresh) !== JSON.stringify(original)) throw new Error("订单已变化，请重新核对");
        })
        : await broker.placeOrder(input, account.id);
      const description = original ? "已提交改单请求" : "已提交订单";
      const message = { text: description + (result.orderId ? " · " + result.orderId : "，请刷新订单核对") };
      setStatus(message);
      onResult(message);
      setReview(undefined);
      if (original) onClearEdit();
    } catch (failure) {
      const message = { text: errorMessage(failure), error: true };
      setStatus(message);
      onResult(message);
      setReview(undefined);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!normalizedCode && !original) {
    return <p className="tv-dock-msg">当前标的 {symbol} 暂不支持下单。</p>;
  }

  return (
    <div className="tv-order-panel">
      <div className="tv-order-head">
        <div className="tv-order-sym-row">
          <strong>{symbol}</strong>
          {livePrice != null && (
            <span className="tv-num">
              <strong>{quotePrice(livePrice)}</strong>{" "}
              <span className={quoteTone(qv?.chp ?? qv?.ch)}>{quoteChange(qv?.chp, true)}</span>
            </span>
          )}
        </div>
        {accounts.length > 1 ? (
          <Select
            className="tv-select tv-select-fill"
            aria-label="下单账户"
            value={account.id}
            disabled={Boolean(original)}
            options={accounts.map(item => ({ value: item.id, label: item.name }))}
            onValueChange={onChooseAccount}
          />
        ) : (
          <span className="tv-muted">{account.name}</span>
        )}
      </div>

      {(bid != null || ask != null) && (
        <div className="tv-order-ba">
          <button
            type="button"
            className="tv-ba-pill"
            disabled={!hasLimit || bid == null}
            onClick={() => { if (bid != null) setLimitText(String(roundPrice(bid))); }}
            title="点击填入买一价"
          >
            <span className="tv-muted">买一</span>
            <strong className="tv-num">{quotePrice(bid)}</strong>
          </button>
          <button
            type="button"
            className="tv-ba-pill"
            disabled={!hasLimit || ask == null}
            onClick={() => { if (ask != null) setLimitText(String(roundPrice(ask))); }}
            title="点击填入卖一价"
          >
            <span className="tv-muted">卖一</span>
            <strong className="tv-num">{quotePrice(ask)}</strong>
          </button>
        </div>
      )}

      {review ? (
        <div className="tv-order-review">
          <p className="tv-order-review-title">核对订单</p>
          <p className="tv-order-review-body">{tradeReviewText(account.name, review)}</p>
          {estimatedTotal != null && (
            <div className="tv-order-summary-row">
              <span>{input.type === 2 ? "预估金额" : "委托金额"}</span>
              <strong className="tv-num">${quotePrice(estimatedTotal)}</strong>
            </div>
          )}
          {!connected && <p role="status" className="pnl-up">交易连接已断开</p>}
          <div className="preview-row-controls">
            <Button ref={back} type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setReview(undefined)}>
              返回编辑
            </Button>
            <Button type="button" size="sm" disabled={busy || !connected} onClick={() => void submit()}>
              {busy ? "提交中…" : "确认提交"}
            </Button>
          </div>
        </div>
      ) : (
        <form className="tv-order-form" onSubmit={examine}>
          {original ? (
            <div className="tv-order-summary-row">
              <span>交易方向</span>
              <strong>{orderInstructions[original.orderLegCollection[0]!.instruction]}</strong>
            </div>
          ) : (
            <div className="tv-order-sides" role="group" aria-label="买卖方向">
              <button
                type="button"
                className="tv-side-btn tv-side-buy"
                aria-pressed={input.side === 1 && !input.isClose}
                onClick={() => setSide(1, false)}
              >
                {isOption ? "买入开仓" : "买入"}
              </button>
              <button
                type="button"
                className="tv-side-btn tv-side-sell"
                aria-pressed={input.side === -1 && !input.isClose}
                onClick={() => setSide(-1, false)}
              >
                {isOption ? "卖出开仓" : "卖出"}
              </button>
            </div>
          )}

          {!original && (isOption || (position && position.direction === "卖空")) && (
            <label className="tv-order-check">
              <input
                type="checkbox"
                checked={input.isClose}
                onChange={event => setInput(current => ({ ...current, isClose: event.target.checked }))}
              />
              <span>{input.side === 1 ? "买入平仓" : "卖出平仓"}</span>
            </label>
          )}

          <div className="tv-order-types" role="group" aria-label="订单类型">
            {([
              [1, orderTypes[1]],
              [2, orderTypes[2]],
              [3, orderTypes[3]],
              [4, orderTypes[4]],
            ] as const).map(([key, label]) => {
              const disabled = Boolean(original && ["IOC", "FOK"].includes(input.duration.type) && key !== 1);
              return (
                <button
                  key={key}
                  type="button"
                  className="tv-type-tab"
                  aria-pressed={input.type === key}
                  disabled={disabled}
                  onClick={() => setOrderType(key)}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {hasLimit && (
            <label className="tv-order-field">
              <span className="tv-order-field-head">
                <span>限价</span>
                {livePrice != null && (
                  <button
                    type="button"
                    className="tv-link-btn"
                    onClick={() => setLimitText(String(roundPrice(livePrice)))}
                  >
                    最新 {quotePrice(livePrice)}
                  </button>
                )}
              </span>
              <input
                name="limit"
                type="number"
                step="any"
                required
                value={limitText}
                onChange={event => setLimitText(event.target.value)}
              />
            </label>
          )}

          {hasStop && (
            <label className="tv-order-field">
              <span>止损触发价</span>
              <input
                name="stop"
                type="number"
                step="any"
                required
                value={stopText}
                onChange={event => setStopText(event.target.value)}
              />
            </label>
          )}

          <label className="tv-order-field">
            <span className="tv-order-field-head">
              <span>数量</span>
              {position && (
                <span className="tv-muted tv-num">持仓 {quoteNumber(position.qty)}</span>
              )}
            </span>
            <input
              name="qty"
              type="number"
              min={isOption ? "1" : undefined}
              step={isOption ? "1" : "any"}
              required
              value={qtyText}
              onChange={event => setQtyText(event.target.value)}
            />
          </label>

          {!original && (
            <div className="tv-qty-presets" aria-label="快捷仓位">
              {([
                [0.25, "25%"],
                [0.5, "50%"],
                [1, input.side === -1 && position && position.qty > 0 ? "全部" : "100%"],
              ] as const).map(([ratio, label]) => {
                const canFill = input.side === -1
                  ? Boolean(position && position.qty > 0)
                  : Boolean(balances?.buyingPower && refPrice && refPrice > 0);
                return (
                  <button
                    key={label}
                    type="button"
                    className="tv-preset-btn"
                    disabled={!canFill}
                    onClick={() => applyPercent(ratio)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="tv-order-pair">
            <div className="tv-order-field">
              <span>交易时段</span>
              <Select
                className="tv-select tv-select-bordered"
                aria-label="交易时段"
                value={input.session}
                options={sessionOptions}
                onValueChange={next => {
                  if (next === "NORMAL" || next === "AM" || next === "PM" || next === "SEAMLESS") {
                    setInput(current => ({
                      ...current,
                      session: next,
                      duration: next === "AM" || next === "PM" ? { type: "DAY" } : current.duration,
                    }));
                  }
                }}
              />
            </div>
            <div className="tv-order-field">
              <span>有效期</span>
              <Select
                className="tv-select tv-select-bordered"
                aria-label="有效期"
                disabled={Boolean(original)}
                value={input.duration.type}
                options={durationOptions}
                onValueChange={next => {
                  if (next === "DAY" || next === "GTC" || next === "FOK" || next === "IOC") {
                    setInput(current => ({ ...current, duration: { type: next } }));
                  }
                }}
              />
            </div>
          </div>

          <div className="tv-order-summary">
            <div className="tv-order-summary-row">
              <span>{input.type === 2 ? "预估金额" : "委托金额"}</span>
              <strong className="tv-num">{estimatedTotal != null ? "$" + quotePrice(estimatedTotal) : "—"}</strong>
            </div>
            {balances?.buyingPower != null && (
              <div className="tv-order-summary-row">
                <span>可用购买力</span>
                <span className="tv-num">${quotePrice(balances.buyingPower)}</span>
              </div>
            )}
          </div>

          {error && <p role="alert" className="pnl-up">{error}</p>}
          {status && <p role={status.error ? "alert" : "status"} className={status.error ? "pnl-up" : "tv-muted"}>{status.text}</p>}

          <button
            type="submit"
            disabled={!connected || waitingForPosition}
            className={input.side === 1 ? "tv-submit-btn tv-submit-buy" : "tv-submit-btn tv-submit-sell"}
          >
            {waitingForPosition ? "等待读取持仓" : original ? "核对改单" : `${input.side === 1 ? "买入" : "卖出"} ${symbol} · 核对`}
          </button>
        </form>
      )}
    </div>
  );
}
