import { BellPlus } from "lucide-react";
import { Button } from "../../../components/ui/Button";
import type { PreviewQuote } from "../schema";
import { quoteChange, quotePrice, quoteTone, quoteVolume } from "./quoteFormat";

const timestamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const phaseNames: Readonly<Record<string, string>> = {
  market: "盘中", pre_market: "盘前", post_market: "盘后", night: "夜盘", out_of_session: "休市",
};

function SessionQuote({ label, price, change, percent, time }: {
  label: string; price: number; change?: number | null; percent?: number | null; time?: number | null;
}) {
  return (
    <div className="tv-ext-quote">
      <span className="tv-muted">{label}</span>
      <strong>{quotePrice(price)}</strong>
      <span className={quoteTone(percent ?? change)}>
        {quoteChange(change)} ({quoteChange(percent, true)})
      </span>
      {time != null && <span className="tv-muted">{timestamp.format(time * 1000)} ET</span>}
    </div>
  );
}

function DayRangeBar({ low, high, price }: { low: number; high: number; price: number }) {
  const span = high - low;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((price - low) / span) * 100)) : 50;
  return (
    <div className="tv-day-range" aria-label="当日价格区间">
      <div className="tv-day-range-labels tv-num">
        <span>{quotePrice(low)}</span>
        <span className="tv-muted">当日区间</span>
        <span>{quotePrice(high)}</span>
      </div>
      <div className="tv-day-range-track">
        <div className="tv-day-range-fill" style={{ width: pct + "%" }} />
        <span className="tv-day-range-dot" style={{ left: pct + "%" }} />
      </div>
    </div>
  );
}

function Details({ quote, onOpenMonitor }: { quote: PreviewQuote; onOpenMonitor?(): void }) {
  const values = quote.v;
  const phase = phaseNames[values.cs ?? ""];
  const extended = phase === "盘前" || phase === "盘后" ? phase : "盘前／盘后";
  const hasRange = values.low_price != null && values.high_price != null && values.lp != null && values.high_price > values.low_price;
  const hasSpread = values.bid != null && values.ask != null;
  const spread = hasSpread && values.ask! >= values.bid! ? values.ask! - values.bid! : null;

  return (
    <>
      <div className="tv-details-head">
        <span className="tv-details-sym">{quote.n}</span>
        <span className="preview-row-controls">
          {values.exchange && <span className="tv-muted">{values.exchange}</span>}
          {phase && <span className="tv-phase-pill">{phase}</span>}
          {onOpenMonitor && (
            <button
              type="button"
              className="tv-icon-btn"
              title="添加价格监控"
              aria-label="添加价格监控"
              onClick={onOpenMonitor}
            >
              <BellPlus size={13} />
            </button>
          )}
        </span>
      </div>
      {values.description && values.description !== quote.n && (
        <p className="tv-details-desc" title={values.description}>{values.description}</p>
      )}
      <div className="tv-details-hero">
        <strong className="tv-details-price" aria-label="最新价">{quotePrice(values.lp)}</strong>
        <span className={"tv-details-delta " + (quoteTone(values.chp ?? values.ch) ?? "")}>
          {quoteChange(values.ch)} ({quoteChange(values.chp, true)})
        </span>
      </div>
      {values.rtc != null && (
        <SessionQuote label={extended} price={values.rtc} change={values.rch} percent={values.rchp} time={values.rtc_time} />
      )}
      {values.ntc != null && (
        <SessionQuote label="夜盘" price={values.ntc} change={values.nch} percent={values.nchp} time={values.ntc_time} />
      )}
      {hasRange && <DayRangeBar low={values.low_price!} high={values.high_price!} price={values.lp!} />}
      {hasSpread && (
        <div className="tv-bidask-bar tv-num" aria-label="买卖一档">
          <div className="tv-bidask-side">
            <span className="tv-muted">买一</span>
            <strong className="pnl-down">{quotePrice(values.bid)}</strong>
          </div>
          {spread != null && <span className="tv-bidask-spread" title="价差">{quotePrice(spread)}</span>}
          <div className="tv-bidask-side tv-bidask-ask">
            <span className="tv-muted">卖一</span>
            <strong className="pnl-up">{quotePrice(values.ask)}</strong>
          </div>
        </div>
      )}
      <dl className="tv-stats-grid">
        <div className="tv-stat-item"><dt>今开</dt><dd>{quotePrice(values.open_price)}</dd></div>
        <div className="tv-stat-item"><dt>昨收</dt><dd>{quotePrice(values.prev_close_price)}</dd></div>
        <div className="tv-stat-item"><dt>最高</dt><dd>{quotePrice(values.high_price)}</dd></div>
        <div className="tv-stat-item"><dt>最低</dt><dd>{quotePrice(values.low_price)}</dd></div>
        <div className="tv-stat-item"><dt>成交量</dt><dd>{quoteVolume(values.volume)}</dd></div>
      </dl>
    </>
  );
}

export function QuoteDetails({ symbol, quote, error, loading, onRetry, onOpenMonitor }: {
  symbol: string; quote?: PreviewQuote; error?: string; loading?: boolean;
  onRetry?(): void; onOpenMonitor?(): void;
}) {
  return (
    <section className="tv-details-pane" aria-label="报价详情">
      {error && (
        <div role="alert" className="preview-row-controls">
          <span className="pnl-up">{error}</span>
          {onRetry && <Button type="button" size="sm" variant="secondary" onClick={onRetry}>重试</Button>}
        </div>
      )}
      {quote?.s === "ok" && <Details quote={quote} onOpenMonitor={onOpenMonitor} />}
      {!error && quote?.s !== "ok" && (
        <>
          <div className="tv-details-head">
            <span className="tv-details-sym">{symbol}</span>
            {onOpenMonitor && (
              <button
                type="button"
                className="tv-icon-btn"
                title="添加价格监控"
                aria-label="添加价格监控"
                onClick={onOpenMonitor}
              >
                <BellPlus size={13} />
              </button>
            )}
          </div>
          <p role="status" className="tv-muted">{loading ? "正在读取报价…" : "暂无报价"}</p>
        </>
      )}
    </section>
  );
}
