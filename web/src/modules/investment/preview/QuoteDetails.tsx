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
  return <div className="preview-session-quote">
    <span>{label}</span>
    <strong>{quoteNumber(price)}</strong>
    <span className={quoteTone(percent ?? change)}>{quoteChange(change)} / {quoteChange(percent, true)}</span>
    {time != null && <span className="preview-secondary">{timestamp.format(time * 1000)} ET</span>}
  </div>;
}

function Details({ quote }: { quote: PreviewQuote }) {
  const values = quote.v;
  const phase = phaseNames[values.cs ?? ""];
  const extended = phase === "盘前" || phase === "盘后" ? phase : "盘前／盘后";
  return <>
    {values.description && values.description !== quote.n && <p className="preview-secondary">{values.description}</p>}
    <div className="preview-quote-price">
      <strong aria-label="最新价">{quoteNumber(values.lp)}</strong>
      <span className={quoteTone(values.chp ?? values.ch)}>{quoteChange(values.ch)} / {quoteChange(values.chp, true)}</span>
      {phase && <span className="preview-secondary">{phase}</span>}
    </div>
    {values.rtc != null && <SessionQuote label={extended} price={values.rtc}
      change={values.rch} percent={values.rchp} time={values.rtc_time} />}
    {values.ntc != null && <SessionQuote label="夜盘" price={values.ntc}
      change={values.nch} percent={values.nchp} time={values.ntc_time} />}
    <dl className="preview-quote-fields">
      <dt>今开</dt><dd>{quoteNumber(values.open_price)}</dd>
      <dt>昨收</dt><dd>{quoteNumber(values.prev_close_price)}</dd>
      <dt>最高</dt><dd>{quoteNumber(values.high_price)}</dd>
      <dt>最低</dt><dd>{quoteNumber(values.low_price)}</dd>
      <dt>买价</dt><dd>{quoteNumber(values.bid)}</dd>
      <dt>卖价</dt><dd>{quoteNumber(values.ask)}</dd>
      <dt>成交量</dt><dd>{quoteNumber(values.volume)}</dd>
    </dl>
  </>;
}

export function QuoteDetails({ feed, symbol }: { feed: PreviewMarket | null; symbol: string }) {
  const quotes = usePreviewQuotes(feed, [symbol]);
  const quote = quotes.items?.get(symbol);

  return <section className="preview-panel" aria-label="报价详情">
    <div className="preview-panel-header"><h2>报价详情</h2><span>{symbol}</span></div>
    {quotes.error && <div role="alert" className="preview-message">
      {quotes.error}
      <Button type="button" size="sm" variant="secondary" onClick={quotes.retry}>重试报价</Button>
    </div>}
    {quote?.s === "ok" && <Details quote={quote} />}
    {!quotes.error && quote?.s !== "ok" && <p role="status" className="preview-secondary">
      {feed && !quote ? "正在读取报价…" : "暂无报价"}
    </p>}
  </section>;
}
