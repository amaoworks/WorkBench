import * as Dialog from "@radix-ui/react-dialog";
import { Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { chartSymbolCode, type PreviewSymbol } from "../schema";
import type { PreviewMarket, Provider } from "./market.js";
import { errorMessage } from "./queries";

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target.closest('[role="dialog"], [role="listbox"]'));
}

export function SymbolSearch({ feed, provider, symbol, onSelect }: {
  feed: PreviewMarket | null; provider?: Provider; symbol: string; onSelect(code: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(symbol);
  const [autoQuery, setAutoQuery] = useState(false);
  const [result, setResult] = useState<{ query: string; items?: PreviewSymbol[]; error?: string }>();
  const [pending, setPending] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const active = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const selectAllOnFocus = useRef(true);

  useEffect(() => () => active.current?.abort(), [symbol]);

  const closeDialog = useCallback(() => {
    active.current?.abort();
    setPending(false);
    setAutoQuery(false);
    setOpen(false);
  }, []);

  const runSearch = useCallback(async (raw: string) => {
    const query = raw.trim().toUpperCase();
    if (!feed || !query) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setResult(undefined);
    setActiveIndex(0);
    try {
      const items = await feed.search(query, AbortSignal.any([request.signal, AbortSignal.timeout(10000)]));
      if (!request.signal.aborted) {
        setResult({ query, items: items.filter(item => chartSymbolCode(item.symbol)) });
      }
    } catch (error) {
      if (!request.signal.aborted) setResult({ query, error: errorMessage(error) });
    } finally {
      if (!request.signal.aborted) setPending(false);
    }
  }, [feed]);

  useEffect(() => {
    if (!open || !autoQuery) return;
    const query = input.trim().toUpperCase();
    if (!query) return;
    const timer = window.setTimeout(() => { void runSearch(query); }, 260);
    return () => window.clearTimeout(timer);
  }, [open, autoQuery, input, runSearch]);

  useEffect(() => {
    if (!feed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (open || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (!/^[a-zA-Z0-9$/]$/.test(event.key)) return;
      event.preventDefault();
      selectAllOnFocus.current = false;
      setInput(event.key.toUpperCase());
      setResult(undefined);
      setPending(false);
      setActiveIndex(0);
      setAutoQuery(true);
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [feed, open]);

  function openDialog() {
    selectAllOnFocus.current = true;
    setInput(symbol);
    setResult(undefined);
    setPending(false);
    setActiveIndex(0);
    setAutoQuery(false);
    setOpen(true);
  }

  function pick(item: PreviewSymbol) {
    const code = chartSymbolCode(item.symbol);
    if (!code) return;
    onSelect(code);
    closeDialog();
  }

  const items = result?.items ?? [];
  const highlighted = items.length ? Math.min(activeIndex, items.length - 1) : -1;

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (next) openDialog(); else closeDialog(); }}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="tv-tool-btn tv-symbol-trigger"
          disabled={!feed}
          title="切换或搜索标的（直接键入代码）"
          aria-label="切换或搜索标的"
        >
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
            const el = field.current;
            if (!el) return;
            el.focus();
            if (selectAllOnFocus.current) el.select();
            else el.setSelectionRange(el.value.length, el.value.length);
          }}
        >
          <div className="tv-dialog-head">
            <Dialog.Title>商品代码搜索</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="tv-icon-btn" aria-label="关闭搜索"><X size={15} /></button>
            </Dialog.Close>
          </div>
          <form
            className="tv-search-form"
            role="search"
            onSubmit={event => {
              event.preventDefault();
              const query = input.trim().toUpperCase();
              if (items.length > 0 && result?.query === query && highlighted >= 0) {
                pick(items[highlighted]!);
                return;
              }
              setAutoQuery(false);
              void runSearch(input);
            }}
          >
            <input
              ref={field}
              value={input}
              maxLength={200}
              autoComplete="off"
              type="search"
              aria-label="标的"
              placeholder={provider === "futu" ? "输入完整美股代码，自动检索" : "输入代码，自动检索"}
              onChange={event => {
                active.current?.abort();
                setInput(event.target.value);
                setResult(undefined);
                setPending(false);
                setActiveIndex(0);
                setAutoQuery(true);
              }}
              onKeyDown={event => {
                if (!items.length) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex(current => (current + 1) % items.length);
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex(current => (current - 1 + items.length) % items.length);
                }
              }}
            />
            <Button type="submit" variant="secondary" size="sm" disabled={!feed || pending || !input.trim()}>搜索</Button>
          </form>
          {pending && <p role="status" className="tv-muted">正在搜索…</p>}
          {result?.error && <p role="alert" className="pnl-up">{result.error}</p>}
          {result?.items?.length === 0 && <p role="status" className="tv-muted">未找到标的</p>}
          {items.length > 0 && (
            <ul className="tv-search-list" aria-label="标的搜索结果">
              {items.map((item, index) => (
                <li key={item.symbol + ":" + item.exchange + ":" + index}>
                  <button
                    type="button"
                    className="tv-search-item"
                    data-active={index === highlighted ? "true" : undefined}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => pick(item)}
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
