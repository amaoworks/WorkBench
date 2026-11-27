import { Button } from "../../../components/ui/Button";
import type { PreviewQuote } from "../schema";
import type { PreviewMarket } from "./market.js";
import { usePreviewQuotes } from "./queries";
import { quoteChange, quoteNumber, quoteTone } from "./quoteFormat";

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
      <strong>{quoteNumber(price)}</strong>
      <span className={quoteTone(percent ?? change)}>
        {quoteChange(change)} ({quoteChange(percent, true)})
      </span>
      {time != null && <span className="tv-muted">{timestamp.format(time * 1000)} ET</span>}
    </div>
  );
}

function Details({ quote }: { quote: PreviewQuote }) {
  const values = quote.v;
  const phase = phaseNames[values.cs ?? ""];
  const extended = phase === "盘前" || phase === "盘后" ? phase : "盘前／盘后";
  return (
    <>
      <div className="tv-details-head">
        <span className="tv-details-sym">{quote.n}</span>
        <span className="preview-row-controls">
          {values.exchange && <span className="tv-muted">{values.exchange}</span>}
          {phase && <span className="tv-phase-pill">{phase}</span>}
        </span>
      </div>
      {values.description && values.description !== quote.n && (
        <p className="tv-details-desc" title={values.description}>{values.description}</p>
      )}
      <div className="tv-details-hero">
        <strong className="tv-details-price" aria-label="最新价">{quoteNumber(values.lp)}</strong>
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
      <dl className="tv-stats-grid">
        <div className="tv-stat-item"><dt>今开</dt><dd>{quoteNumber(values.open_price)}</dd></div>
        <div className="tv-stat-item"><dt>昨收</dt><dd>{quoteNumber(values.prev_close_price)}</dd></div>
        <div className="tv-stat-item"><dt>最高</dt><dd>{quoteNumber(values.high_price)}</dd></div>
        <div className="tv-stat-item"><dt>最低</dt><dd>{quoteNumber(values.low_price)}</dd></div>
        <div className="tv-stat-item"><dt>成交量</dt><dd>{quoteNumber(values.volume)}</dd></div>
      </dl>
    </>
  );
}

export function QuoteDetails({ feed, symbol }: { feed: PreviewMarket | null; symbol: string }) {
  const quotes = usePreviewQuotes(feed, [symbol]);
  const quote = quotes.items?.get(symbol);

  return (
    <section className="tv-details-pane" aria-label="报价详情">
      {quotes.error && (
        <div role="alert" className="preview-row-controls">
          <span className="pnl-up">{quotes.error}</span>
          <Button type="button" size="sm" variant="secondary" onClick={quotes.retry}>重试</Button>
        </div>
      )}
      {quote?.s === "ok" && <Details quote={quote} />}
      {!quotes.error && quote?.s !== "ok" && (
        <>
          <div className="tv-details-head">
            <span className="tv-details-sym">{symbol}</span>
          </div>
          <p role="status" className="tv-muted">{feed && !quote ? "正在读取报价…" : "暂无报价"}</p>
        </>
      )}
    </section>
  );
}
