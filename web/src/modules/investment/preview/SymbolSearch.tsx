import * as Dialog from "@radix-ui/react-dialog";
import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { chartSymbolCode, type PreviewSymbol } from "../schema";
import type { PreviewMarket, Provider } from "./market.js";
import { errorMessage } from "./queries";

export function SymbolSearch({ feed, provider, symbol, onSelect }: {
  feed: PreviewMarket | null; provider?: Provider; symbol: string; onSelect(code: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(symbol);
  const [result, setResult] = useState<{ items?: PreviewSymbol[]; error?: string }>();
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => () => active.current?.abort(), [symbol]);

  function openDialog() {
    setInput(symbol);
    setResult(undefined);
    setPending(false);
    setOpen(true);
  }

  function closeDialog() {
    active.current?.abort();
    setPending(false);
    setOpen(false);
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
    <Dialog.Root open={open} onOpenChange={next => { if (next) openDialog(); else closeDialog(); }}>
      <Dialog.Trigger asChild>
        <button type="button" className="tv-tool-btn tv-symbol-trigger" disabled={!feed} aria-label="切换或搜索标的">
          <Search size={14} aria-hidden="true" />
          <span>{symbol}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="command-overlay tv-overlay" />
        <Dialog.Content
          className="module-settings-dialog tv-dialog"
          aria-describedby={undefined}
          onOpenAutoFocus={event => {
            event.preventDefault();
            field.current?.focus();
            field.current?.select();
          }}
        >
          <div className="tv-dialog-head">
            <Dialog.Title>商品代码搜索</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="tv-icon-btn" aria-label="关闭搜索"><X size={15} /></button>
            </Dialog.Close>
          </div>
          <form className="tv-search-form" role="search" onSubmit={event => { event.preventDefault(); void search(); }}>
            <input
              ref={field}
              value={input}
              maxLength={200}
              autoComplete="off"
              type="search"
              aria-label="标的"
              placeholder={provider === "futu" ? "输入完整美股代码，回车搜索" : "输入代码，回车搜索"}
              onChange={event => {
                active.current?.abort();
                setInput(event.target.value);
                setResult(undefined);
                setPending(false);
              }}
            />
            <Button type="submit" variant="secondary" size="sm" disabled={!feed || pending || !input.trim()}>搜索</Button>
          </form>
          {pending && <p role="status" className="tv-muted">正在搜索…</p>}
          {result?.error && <p role="alert" className="pnl-up">{result.error}</p>}
          {result?.items?.length === 0 && <p role="status" className="tv-muted">未找到标的</p>}
          {result?.items && result.items.length > 0 && (
            <ul className="tv-search-list" aria-label="标的搜索结果">
              {result.items.map((item, index) => (
                <li key={item.symbol + ":" + item.exchange + ":" + index}>
                  <button
                    type="button"
                    className="tv-search-item"
                    onClick={() => {
                      const code = chartSymbolCode(item.symbol);
                      if (!code) return;
                      onSelect(code);
                      closeDialog();
                    }}
                  >
                    <strong>{item.symbol}</strong>
                    <span>{item.description}</span>
                    <span className="tv-muted">{item.exchange}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
