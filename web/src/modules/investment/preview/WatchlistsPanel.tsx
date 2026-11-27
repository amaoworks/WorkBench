import { ArrowDown, ArrowUp, BookmarkPlus, FolderPlus, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { chartSymbolCode, type WatchlistsState } from "../schema";
import type { PreviewMarket } from "./market.js";
import { errorMessage, readWatchlistDrafts, usePreviewQuotes, type SaveIssue } from "./queries";
import { SaveFeedback } from "./SaveFeedback";
import { quoteChange, quoteNumber, quoteTone } from "./quoteFormat";

type List = WatchlistsState["lists"][number];
const pageSize = 50;

function WatchlistRows({ feed, list, selected, onSelect, onEdit }: {
  feed: PreviewMarket | null; list: List; selected: string;
  onSelect(symbol: string): void; onEdit(symbols: string[]): void;
}) {
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(list.symbols.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const offset = currentPage * pageSize;
  const entries = list.symbols.slice(offset, offset + pageSize);
  const quotes = usePreviewQuotes(feed, entries.map(chartSymbolCode));

  function move(index: number, target: number) {
    const symbols = list.symbols.slice();
    const [item] = symbols.splice(index, 1);
    if (item === undefined) return;
    symbols.splice(target, 0, item);
    onEdit(symbols);
  }

  return (
    <>
      {quotes.error && (
        <div className="tv-wl-editor" role="alert">
          <span className="pnl-up">{quotes.error}</span>
          <Button type="button" size="sm" variant="secondary" onClick={quotes.retry}>重试</Button>
        </div>
      )}
      <div className="tv-watchlist-cols" aria-hidden="true">
        <span>代码</span>
        <span>最新</span>
        <span>涨跌%</span>
        <span />
      </div>
      <div className="tv-watchlist-scroll">
        {entries.length === 0 && <p className="tv-dock-msg">暂无自选标的</p>}
        <ul aria-label="自选标的">
          {entries.map((item, index) => {
            const position = offset + index;
            const divider = item.startsWith("###");
            const code = chartSymbolCode(item);
            const quote = quotes.items?.get(code)?.v;
            const name = divider ? item.slice(3).trim() : item;
            if (!code) {
              return (
                <li key={position + ":" + item} className="tv-wl-row tv-wl-section">
                  <span>{name}</span>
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
            return (
              <li key={position + ":" + item} className="tv-wl-row" data-active={selected === code ? "true" : undefined}>
                <button
                  className="tv-wl-sym"
                  type="button"
                  aria-pressed={selected === code}
                  onClick={() => onSelect(code)}
                >
                  {code}
                </button>
                <span className="tv-wl-price">{quoteNumber(quote?.lp)}</span>
                <span className={"tv-wl-chg " + (quoteTone(quote?.chp) ?? "")}>{quoteChange(quote?.chp, true)}</span>
                <div className="tv-wl-ops">
                  <button type="button" className="tv-icon-btn" aria-label={"上移 " + code}
                    disabled={position === 0} onClick={() => move(position, position - 1)}><ArrowUp size={12} /></button>
                  <button type="button" className="tv-icon-btn" aria-label={"下移 " + code}
                    disabled={position === list.symbols.length - 1} onClick={() => move(position, position + 1)}><ArrowDown size={12} /></button>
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
  const hasSymbol = list?.symbols.some(item => chartSymbolCode(item) === symbol);
  const symbolCount = state?.lists.reduce((count, entry) => count + entry.symbols.length, 0) ?? 0;

  return (
    <section className="tv-watchlist-pane" aria-label="自选">
      <div className="tv-pane-head">
        {list ? (
          <select
            aria-label="自选列表"
            value={list.id}
            onChange={event => {
              setEditor(undefined);
              save({ ...state!, activeId: event.target.value });
            }}
          >
            {state!.lists.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
          </select>
        ) : (
          <strong style={{ paddingLeft: 4 }}>自选</strong>
        )}
        <div className="tv-pane-actions">
          {list && (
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
          )}
          {list && (
            <button
              type="button"
              className="tv-icon-btn"
              title="添加分组"
              aria-label="添加分组"
              disabled={symbolCount >= 2000}
              onClick={() => setEditor({ kind: "section", title: "" })}
            >
              <FolderPlus size={14} />
            </button>
          )}
          <button
            ref={createButton}
            type="button"
            className="tv-icon-btn"
            title="新建列表"
            aria-label="新建列表"
            disabled={!state || state.lists.length >= 50}
            onClick={() => setEditor({ kind: "create", title: "" })}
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
                onClick={() => setEditor({ kind: "rename", title: list.title })}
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
