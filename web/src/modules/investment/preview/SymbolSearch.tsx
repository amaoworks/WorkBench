import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { chartSymbolCode, type PreviewSymbol } from "../schema";
import type { PreviewMarket, Provider } from "./market.js";
import { errorMessage } from "./queries";

export function SymbolSearch({ feed, provider, symbol, onSelect }: {
  feed: PreviewMarket | null; provider?: Provider; symbol: string; onSelect(code: string): void;
}) {
  const [input, setInput] = useState(symbol);
  const [inputSymbol, setInputSymbol] = useState(symbol);
  const [result, setResult] = useState<{ items?: PreviewSymbol[]; error?: string }>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => () => active.current?.abort(), [symbol]);

  if (inputSymbol !== symbol) {
    setInputSymbol(symbol);
    setInput(symbol);
    setResult(undefined);
    setPending(false);
  }

  async function search() {
    if (!feed || !input.trim()) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setResult(undefined);
    try {
      const items = await feed.search(input.trim().toUpperCase(), AbortSignal.any([request.signal, AbortSignal.timeout(10000)]));
      if (!request.signal.aborted) setResult({ items: items.filter(item => chartSymbolCode(item.symbol)) });
    } catch (error) {
      if (!request.signal.aborted) setResult({ error: errorMessage(error) });
    } finally {
      if (!request.signal.aborted) setPending(false);
    }
  }

  return (
    <form className="preview-search preview-controls" role="search" onSubmit={event => { event.preventDefault(); void search(); }}
      onKeyDown={event => {
        if (event.key !== "Escape" || (!pending && !result)) return;
        active.current?.abort();
        setPending(false);
        setResult(undefined);
        field.current?.focus();
      }}>
      <label>标的 <input ref={field} value={input} maxLength={200} autoComplete="off" type="search"
        placeholder={provider === "futu" ? "输入完整代码" : "输入代码"}
        onChange={event => {
          active.current?.abort();
          setInput(event.target.value);
          setResult(undefined);
          setPending(false);
        }} /></label>
      <Button type="submit" variant="secondary" size="sm" disabled={!feed || pending || !input.trim()}>搜索</Button>
      {(pending || result) && <div className="preview-search-results">
        {pending && <p role="status">正在搜索…</p>}
        {result?.error && <p role="alert">{result.error}</p>}
        {result?.items?.length === 0 && <p role="status">未找到标的</p>}
        {result?.items && result.items.length > 0 && <ul aria-label="标的搜索结果">
          {result.items.map((item, index) => (
            <li key={item.symbol + ":" + item.exchange + ":" + index}>
              <button type="button" onClick={() => {
                const code = chartSymbolCode(item.symbol);
                if (!code) return;
                setInput(code);
                setResult(undefined);
                onSelect(code);
                field.current?.focus();
              }}>
                <strong>{item.symbol}</strong>
                <span>{item.description}</span>
                <span className="preview-secondary">{item.exchange}</span>
              </button>
            </li>
          ))}
        </ul>}
      </div>}
    </form>
  );
}
