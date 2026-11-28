import {
  ArrowDown, ArrowUp, BookmarkPlus, ChevronDown, ChevronRight, FolderPlus, Pencil, Plus, Search, Trash2, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { Select } from "../../../components/ui/Select";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { chartSymbolCode, type PreviewQuote, type PreviewSymbol, type WatchlistsState } from "../schema";
import type { PreviewMarket } from "./market.js";
import { errorMessage, readWatchlistDrafts, usePreviewQuotes, type SaveIssue } from "./queries";
import { SaveFeedback } from "./SaveFeedback";
import { quoteChange, quotePrice, quoteTone } from "./quoteFormat";

type List = WatchlistsState["lists"][number];
type SortKey = "symbol" | "price" | "change";
type SortDir = "asc" | "desc";
type SortState = { key: SortKey; dir: SortDir } | null;

const pageSize = 50;

function useQuoteFlashes(items: Map<string, PreviewQuote> | undefined) {
  const prevPrices = useRef<Map<string, number>>(new Map());
  const timers = useRef<Map<string, number>>(new Map());
  const [flashes, setFlashes] = useState<Map<string, "up" | "down">>(() => new Map());

  useEffect(() => {
    if (!items) return;
    const changes: [string, "up" | "down"][] = [];
    for (const [code, quote] of items) {
      const lp = quote.v.lp;
      if (lp == null) continue;
      const previous = prevPrices.current.get(code);
      if (previous !== undefined && previous !== lp) {
        changes.push([code, lp > previous ? "up" : "down"]);
      }
      prevPrices.current.set(code, lp);
    }
    if (!changes.length) return;
    const frame = window.requestAnimationFrame(() => {
      setFlashes(current => {
        const next = new Map(current);
        for (const [code, dir] of changes) next.set(code, dir);
        return next;
      });
    });
    for (const [code] of changes) {
      const oldTimer = timers.current.get(code);
      if (oldTimer !== undefined) window.clearTimeout(oldTimer);
      timers.current.set(code, window.setTimeout(() => {
        timers.current.delete(code);
        setFlashes(current => {
          if (!current.has(code)) return current;
          const next = new Map(current);
          next.delete(code);
          return next;
        });
      }, 650));
    }
    return () => window.cancelAnimationFrame(frame);
  }, [items]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const id of map.values()) window.clearTimeout(id);
      map.clear();
    };
  }, []);

  return flashes;
}

function WatchlistAddSearch({ feed, existing, disabled, onAdd, onClose }: {
  feed: PreviewMarket | null; existing: Set<string>; disabled: boolean;
  onAdd(code: string): void; onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<PreviewSymbol[]>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const trimmed = query.trim().toUpperCase();
    if (!feed || !trimmed) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPending(true);
      setError("");
      void feed.search(trimmed, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])).then(found => {
        if (controller.signal.aborted) return;
        setItems(found.filter(entry => chartSymbolCode(entry.symbol)));
      }).catch(failure => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      }).finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [feed, query]);

  return (
    <div className="tv-wl-add-box">
      <div className="tv-wl-editor" style={{ borderBottom: 0 }}>
        <input
          aria-label="搜索添加自选标的"
          placeholder="搜索代码添加到自选…"
          value={query}
          autoFocus
          onChange={event => {
            setQuery(event.target.value);
            if (!event.target.value.trim()) {
              setItems(undefined);
              setError("");
              setPending(false);
            }
          }}
        />
        <button type="button" className="tv-icon-btn" aria-label="关闭添加标的" onClick={onClose}><X size={13} /></button>
      </div>
      {pending && <p className="tv-wl-add-msg">正在检索…</p>}
      {error && <p role="alert" className="tv-wl-add-msg pnl-up">{error}</p>}
      {items && items.length === 0 && !pending && <p className="tv-wl-add-msg">未找到标的</p>}
      {items && items.length > 0 && (
        <ul className="tv-wl-add-results" aria-label="可添加标的">
          {items.slice(0, 8).map((entry, idx) => {
            const code = chartSymbolCode(entry.symbol);
            const already = existing.has(code);
            return (
              <li key={code + ":" + idx}>
                <button
                  type="button"
                  className="tv-wl-add-item"
                  disabled={disabled || already || !code}
                  onClick={() => { if (code) onAdd(code); }}
                >
                  <strong>{code}</strong>
                  <span className="tv-muted">{entry.description}</span>
                  <span className="tv-wl-add-tag">{already ? "已加入" : "+ 加入"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function WatchlistRows({ feed, list, selected, onSelect, onEdit }: {
  feed: PreviewMarket | null; list: List; selected: string;
  onSelect(symbol: string): void; onEdit(symbols: string[]): void;
}) {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortState>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const pageCount = Math.max(1, Math.ceil(list.symbols.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const offset = currentPage * pageSize;
  const entries = list.symbols.slice(offset, offset + pageSize);
  const quotes = usePreviewQuotes(feed, entries.map(chartSymbolCode));
  const flashes = useQuoteFlashes(quotes.items);

  function move(index: number, target: number) {
    if (index === target || target < 0 || target >= list.symbols.length) return;
    const symbols = list.symbols.slice();
    const [item] = symbols.splice(index, 1);
    if (item === undefined) return;
    symbols.splice(target, 0, item);
    onEdit(symbols);
  }

  function cycleSort(key: SortKey) {
    setSort(current => {
      if (!current || current.key !== key) return { key, dir: key === "symbol" ? "asc" : "desc" };
      if (current.dir === (key === "symbol" ? "asc" : "desc")) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
      return null;
    });
  }

  function toggleSection(key: string) {
    setCollapsed(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  type RowItem = { raw: string; position: number; divider: boolean; code: string; name: string; sectionKey?: string; sectionCount?: number };
  let rows: RowItem[] = [];
  if (sort) {
    rows = entries
      .map((raw, idx) => ({ raw, position: offset + idx, divider: raw.startsWith("###"), code: chartSymbolCode(raw), name: raw }))
      .filter(entry => Boolean(entry.code))
      .sort((a, b) => {
        const qa = quotes.items?.get(a.code)?.v;
        const qb = quotes.items?.get(b.code)?.v;
        const cmp = sort.key === "symbol"
          ? a.code.localeCompare(b.code)
          : sort.key === "price"
            ? (qa?.lp ?? -Infinity) - (qb?.lp ?? -Infinity)
            : (qa?.chp ?? -Infinity) - (qb?.chp ?? -Infinity);
        return sort.dir === "asc" ? cmp : -cmp;
      });
  } else {
    let activeSection: string | null = null;
    const sectionCounts = new Map<string, number>();
    for (let i = 0; i < entries.length; i++) {
      const raw = entries[i]!;
      if (!chartSymbolCode(raw)) {
        activeSection = `${offset + i}:${raw}`;
        sectionCounts.set(activeSection, 0);
      } else if (activeSection) {
        sectionCounts.set(activeSection, (sectionCounts.get(activeSection) ?? 0) + 1);
      }
    }
    activeSection = null;
    for (let i = 0; i < entries.length; i++) {
      const raw = entries[i]!;
      const position = offset + i;
      const divider = raw.startsWith("###");
      const code = chartSymbolCode(raw);
      const name = divider ? raw.slice(3).trim() : raw;
      if (!code) {
        activeSection = `${position}:${raw}`;
        rows.push({ raw, position, divider, code, name, sectionKey: activeSection, sectionCount: sectionCounts.get(activeSection) ?? 0 });
      } else if (!activeSection || !collapsed.has(activeSection)) {
        rows.push({ raw, position, divider, code, name });
      }
    }
  }

  const sortIndicator = (key: SortKey) => sort?.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : "";

  return (
    <>
      {quotes.error && (
        <div className="tv-wl-editor" role="alert">
          <span className="pnl-up">{quotes.error}</span>
          <Button type="button" size="sm" variant="secondary" onClick={quotes.retry}>重试</Button>
        </div>
      )}
      <div className="tv-watchlist-cols">
        <button type="button" className="tv-col-sort" onClick={() => cycleSort("symbol")}>
          代码{sortIndicator("symbol")}
        </button>
        <button type="button" className="tv-col-sort tv-col-end" onClick={() => cycleSort("price")}>
          最新{sortIndicator("price")}
        </button>
        <button type="button" className="tv-col-sort tv-col-end" onClick={() => cycleSort("change")}>
          涨跌%{sortIndicator("change")}
        </button>
      </div>
      <div className="tv-watchlist-scroll">
        {entries.length === 0 && <p className="tv-dock-msg">暂无自选标的</p>}
        <ul aria-label="自选标的">
          {rows.map(row => {
            const { raw, position, code, name, sectionKey, sectionCount } = row;
            const draggable = !sort;
            const isDropTarget = dragOver === position && dragFrom !== null && dragFrom !== position;
            const dragProps = draggable ? {
              draggable: true,
              onDragStart: () => setDragFrom(position),
              onDragOver: (event: React.DragEvent<HTMLLIElement>) => { event.preventDefault(); setDragOver(position); },
              onDrop: (event: React.DragEvent<HTMLLIElement>) => {
                event.preventDefault();
                if (dragFrom !== null) move(dragFrom, position);
                setDragFrom(null);
                setDragOver(null);
              },
              onDragEnd: () => { setDragFrom(null); setDragOver(null); },
            } : {};

            if (!code && sectionKey) {
              const isCollapsed = collapsed.has(sectionKey);
              return (
                <li
                  key={sectionKey}
                  className="tv-wl-row tv-wl-section"
                  data-drop={isDropTarget ? "true" : undefined}
                  {...dragProps}
                >
                  <button
                    type="button"
                    className="tv-wl-section-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleSection(sectionKey)}
                  >
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span>{name}</span>
                    {sectionCount != null && <span className="tv-muted tv-num">({sectionCount})</span>}
                  </button>
                  <div className="tv-wl-ops">
                    <button type="button" className="tv-icon-btn" aria-label={"上移 " + name}
                      disabled={position === 0} onClick={() => move(position, position - 1)}><ArrowUp size={12} /></button>
                    <button type="button" className="tv-icon-btn" aria-label={"下移 " + name}
                      disabled={position === list.symbols.length - 1} onClick={() => move(position, position + 1)}><ArrowDown size={12} /></button>
                    <button type="button" className="tv-icon-btn" aria-label={"移除 " + name}
                      onClick={() => onEdit(list.symbols.filter((_, i) => i !== position))}><X size={12} /></button>
                  </div>
                </li>
              );
            }

            const quote = quotes.items?.get(code)?.v;
            const flash = flashes.get(code);
            return (
              <li
                key={position + ":" + raw}
                className="tv-wl-row"
                data-active={selected === code ? "true" : undefined}
                data-flash={flash}
                data-drop={isDropTarget ? "true" : undefined}
                {...dragProps}
              >
                <button
                  className="tv-wl-sym"
                  type="button"
                  title={quote?.description ? `${code} · ${quote.description}` : code}
                  aria-pressed={selected === code}
                  onClick={() => onSelect(code)}
                >
                  {code}
                </button>
                <span className="tv-wl-price">{quotePrice(quote?.lp)}</span>
                <span className={"tv-wl-chg " + (quoteTone(quote?.chp) ?? "")}>{quoteChange(quote?.chp, true)}</span>
                <div className="tv-wl-ops">
                  {!sort && (
                    <>
                      <button type="button" className="tv-icon-btn" aria-label={"上移 " + code}
                        disabled={position === 0} onClick={() => move(position, position - 1)}><ArrowUp size={12} /></button>
                      <button type="button" className="tv-icon-btn" aria-label={"下移 " + code}
                        disabled={position === list.symbols.length - 1} onClick={() => move(position, position + 1)}><ArrowDown size={12} /></button>
                    </>
                  )}
                  <button type="button" className="tv-icon-btn" aria-label={"移除 " + code}
                    onClick={() => onEdit(list.symbols.filter((_, i) => i !== position))}><X size={12} /></button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {pageCount > 1 && (
        <div className="tv-wl-pager">
          <button type="button" className="tv-link-btn" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
          <span className="tv-num">{currentPage + 1} / {pageCount}</span>
          <button type="button" className="tv-link-btn" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
        </div>
      )}
    </>
  );
}

export function WatchlistsPanel({ feed, symbol, onSelect }: {
  feed: PreviewMarket | null; symbol: string; onSelect(code: string): void;
}) {
  const [state, setState] = useState<WatchlistsState>();
  const [readError, setReadError] = useState("");
  const [saveIssue, setSaveIssue] = useState<SaveIssue | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editor, setEditor] = useState<{ kind: "create" | "rename" | "section"; title: string }>();
  const [addingSymbol, setAddingSymbol] = useState(false);
  const drafts = useRef<Awaited<ReturnType<typeof readWatchlistDrafts>>["drafts"] | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    const identityLost = () => {
      active = false;
      drafts.current?.dispose({ discard: true });
      drafts.current = null;
      setState(undefined);
    };
    window.addEventListener("terminal:identity-lost", identityLost);
    void readWatchlistDrafts(issue => { if (active) setSaveIssue(issue); }).then(result => {
      if (!active) return;
      drafts.current = result.drafts;
      setState(result.saved);
      setReadError("");
    }).catch(error => { if (active) setReadError(errorMessage(error)); });
    return () => {
      active = false;
      window.removeEventListener("terminal:identity-lost", identityLost);
      drafts.current?.dispose();
      drafts.current = null;
    };
  }, [attempt]);

  function reload() {
    drafts.current?.dispose({ discard: true });
    drafts.current = null;
    setState(undefined);
    setEditor(undefined);
    setAddingSymbol(false);
    setReadError("");
    setSaveIssue(null);
    setAttempt(value => value + 1);
  }

  function save(next: WatchlistsState) {
    if (!drafts.current) return;
    setState(next);
    drafts.current.set(next);
    void drafts.current.flush();
  }

  const list = state?.lists.find(current => current.id === state.activeId);
  function saveList(updated: List) {
    if (!state) return;
    save({ ...state, lists: state.lists.map(item => item.id === updated.id ? updated : item) });
  }

  const remove = useConfirmDelete<List>({
    title: "删除自选列表",
    description: target => target.title,
    onConfirm: async target => {
      if (!state) return;
      const lists = state.lists.filter(item => item.id !== target.id);
      save({ lists, activeId: state.activeId === target.id ? lists[0]?.id ?? "" : state.activeId });
    },
    fallbackFocus: () => createButton.current,
  });

  const title = editor?.title.trim() ?? "";
  const canSubmit = title.length > 0 && new TextEncoder().encode(title).length <= (editor?.kind === "section" ? 253 : 256);
  const existingCodes = new Set((list?.symbols ?? []).map(chartSymbolCode).filter(Boolean));
  const hasSymbol = existingCodes.has(symbol);
  const symbolCount = state?.lists.reduce((count, entry) => count + entry.symbols.length, 0) ?? 0;

  return (
    <section className="tv-watchlist-pane" aria-label="自选">
      <div className="tv-pane-head">
        {list ? (
          <Select
            className="tv-select tv-select-fill"
            aria-label="自选列表"
            value={list.id}
            options={state!.lists.map(entry => ({ value: entry.id, label: entry.title }))}
            onValueChange={next => {
              setEditor(undefined);
              setAddingSymbol(false);
              save({ ...state!, activeId: next });
            }}
          />
        ) : (
          <strong style={{ paddingLeft: 4 }}>自选</strong>
        )}
        <div className="tv-pane-actions">
          {list && (
            <>
              <button
                type="button"
                className="tv-icon-btn"
                title="搜索添加标的"
                aria-label="搜索添加标的"
                aria-pressed={addingSymbol}
                disabled={!feed || symbolCount >= 2000}
                onClick={() => { setEditor(undefined); setAddingSymbol(value => !value); }}
              >
                <Search size={13} />
              </button>
              <button
                type="button"
                className="tv-icon-btn"
                title={symbol ? `加入 ${symbol}` : "加入当前标的"}
                aria-label={symbol ? `加入 ${symbol}` : "加入当前标的"}
                disabled={!symbol || hasSymbol || symbolCount >= 2000}
                onClick={() => saveList({ ...list, symbols: [...list.symbols, symbol] })}
              >
                <BookmarkPlus size={14} />
              </button>
              <button
                type="button"
                className="tv-icon-btn"
                title="添加分组"
                aria-label="添加分组"
                disabled={symbolCount >= 2000}
                onClick={() => { setAddingSymbol(false); setEditor({ kind: "section", title: "" }); }}
              >
                <FolderPlus size={14} />
              </button>
            </>
          )}
          <button
            ref={createButton}
            type="button"
            className="tv-icon-btn"
            title="新建列表"
            aria-label="新建列表"
            disabled={!state || state.lists.length >= 50}
            onClick={() => { setAddingSymbol(false); setEditor({ kind: "create", title: "" }); }}
          >
            <Plus size={15} />
          </button>
          {list && (
            <>
              <button
                type="button"
                className="tv-icon-btn"
                title="重命名列表"
                aria-label="重命名列表"
                onClick={() => { setAddingSymbol(false); setEditor({ kind: "rename", title: list.title }); }}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                className="tv-icon-btn"
                title="删除列表"
                aria-label="删除列表"
                onClick={event => remove.request(list, event.currentTarget)}
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      </div>
      {readError && (
        <div className="tv-dock-alert">
          <Notice tone="danger" title="无法读取自选" action={
            <Button type="button" size="sm" variant="secondary" onClick={reload}>重试</Button>
          }>{readError}</Notice>
        </div>
      )}
      {saveIssue && (
        <div className="tv-dock-alert">
          <SaveFeedback issue={saveIssue} title="自选未保存" retry={() => void drafts.current?.retry()} reload={reload} />
        </div>
      )}
      {addingSymbol && list && (
        <WatchlistAddSearch
          feed={feed}
          existing={existingCodes}
          disabled={symbolCount >= 2000}
          onAdd={code => saveList({ ...list, symbols: [...list.symbols, code] })}
          onClose={() => setAddingSymbol(false)}
        />
      )}
      {editor && (
        <form className="tv-wl-editor" onSubmit={event => {
          event.preventDefault();
          if (!canSubmit || !drafts.current || !state) return;
          if (editor.kind === "create" && state.lists.length < 50) {
            const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
            save({ lists: [...state.lists, { id, title, symbols: [] }], activeId: id });
          } else if (editor.kind === "rename" && list) {
            saveList({ ...list, title });
          } else if (editor.kind === "section" && list && symbolCount < 2000) {
            saveList({ ...list, symbols: [...list.symbols, "###" + title] });
          }
          setEditor(undefined);
        }}>
          <input
            aria-label={editor.kind === "section" ? "分组名称" : "列表名称"}
            placeholder={editor.kind === "section" ? "分组名称" : "列表名称"}
            value={editor.title}
            maxLength={256}
            autoFocus
            onChange={event => setEditor({ ...editor, title: event.target.value })}
          />
          <Button type="submit" size="sm" variant="secondary" disabled={!canSubmit}>确认</Button>
          <button type="button" className="tv-icon-btn" aria-label="取消" onClick={() => setEditor(undefined)}><X size={13} /></button>
        </form>
      )}
      {!state && !readError && <p className="tv-dock-msg" role="status">正在读取自选…</p>}
      {state && !list && <p className="tv-dock-msg">暂无自选列表，点击右上角 + 创建。</p>}
      {state && list && (
        <WatchlistRows key={list.id} feed={feed} list={list} selected={symbol} onSelect={onSelect}
          onEdit={symbols => saveList({ ...list, symbols })} />
      )}
      <ConfirmDialog {...remove.dialogProps} />
    </section>
  );
}
