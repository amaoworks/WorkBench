import { ArrowDown, ArrowUp, X } from "lucide-react";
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
const pageSize = 24;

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

  return <>
    {quotes.error && <div className="preview-row-controls" role="alert">
      <span>{quotes.error}</span>
      <Button type="button" size="sm" variant="secondary" onClick={quotes.retry}>重试自选报价</Button>
    </div>}
    {entries.length === 0 && <p className="preview-secondary">暂无自选标的</p>}
    <ul className="preview-watchlist" aria-label="自选标的">
      {entries.map((item, index) => {
        const position = offset + index;
        const divider = item.startsWith("###");
        const code = chartSymbolCode(item);
        const quote = quotes.items?.get(code)?.v;
        const name = divider ? item.slice(3).trim() : item;
        return <li key={position + ":" + item} className="preview-watchlist-row">
          {code ? <button className="preview-watchlist-symbol" type="button" aria-pressed={selected === code}
            onClick={() => onSelect(code)}>{code}</button> : <strong>{name}</strong>}
          {code && <span className="preview-watchlist-quote">
            {quoteNumber(quote?.lp)} <span className={quoteTone(quote?.chp)}>{quoteChange(quote?.chp, true)}</span>
          </span>}
          <div className="preview-row-actions">
            <Button type="button" size="icon" variant="ghost" aria-label={"上移 " + (code || name)}
              disabled={position === 0} onClick={() => move(position, position - 1)}><ArrowUp size={14} /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={"下移 " + (code || name)}
              disabled={position === list.symbols.length - 1} onClick={() => move(position, position + 1)}><ArrowDown size={14} /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={"移除 " + (code || name)}
              onClick={() => onEdit(list.symbols.filter((_, i) => i !== position))}><X size={14} /></Button>
          </div>
        </li>;
      })}
    </ul>
    {pageCount > 1 && <div className="preview-row-controls">
      <Button type="button" size="sm" variant="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button>
      <span>{currentPage + 1} / {pageCount}</span>
      <Button type="button" size="sm" variant="secondary" disabled={currentPage + 1 >= pageCount}
        onClick={() => setPage(currentPage + 1)}>下一页</Button>
    </div>}
  </>;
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

  return <section className="preview-panel" aria-label="自选">
    <div className="preview-panel-header">
      <h2>自选</h2>
      <Button ref={createButton} type="button" size="sm" variant="secondary" disabled={!state || state.lists.length >= 50}
        onClick={() => setEditor({ kind: "create", title: "" })}>新建列表</Button>
    </div>
    {readError && <Notice tone="danger" title="无法读取自选" action={
      <Button type="button" size="sm" variant="secondary" onClick={reload}>重新读取</Button>
    }>{readError}</Notice>}
    {saveIssue && <SaveFeedback issue={saveIssue} title="自选未保存" retry={() => void drafts.current?.retry()} reload={reload} />}
    {!state && !readError && <p className="preview-secondary" role="status">正在读取自选…</p>}
    {state && (
      <>
        {list ? <div className="preview-row-controls">
          <label>列表 <select aria-label="自选列表" value={list.id} onChange={event => {
            setEditor(undefined);
            save({ ...state, activeId: event.target.value });
          }}>
            {state.lists.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
          </select></label>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditor({ kind: "rename", title: list.title })}>重命名</Button>
          <Button type="button" size="sm" variant="ghost" onClick={event => remove.request(list, event.currentTarget)}>删除列表</Button>
        </div> : <p className="preview-secondary">暂无自选列表</p>}
        {editor && <form className="preview-row-controls" onSubmit={event => {
          event.preventDefault();
          if (!canSubmit || !drafts.current) return;
          if (editor.kind === "create" && state.lists.length < 50) {
            const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
            save({ lists: [...state.lists, { id, title, symbols: [] }], activeId: id });
          } else if (editor.kind === "rename" && list) {
            saveList({ ...list, title });
          } else if (editor.kind === "section" && list && symbolCount < 2000) {
            saveList({ ...list, symbols: [...list.symbols, "###" + title] });
          }
          setEditor(undefined);
        }}>
          <label>{editor.kind === "section" ? "分组名称" : "列表名称"}
            <input value={editor.title} maxLength={256} onChange={event => setEditor({ ...editor, title: event.target.value })} />
          </label>
          <Button type="submit" size="sm" variant="secondary" disabled={!canSubmit}>确认</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditor(undefined)}>取消</Button>
        </form>}
        {list && <>
          <div className="preview-row-controls">
            <Button type="button" size="sm" variant="secondary" disabled={!symbol || hasSymbol || symbolCount >= 2000}
              onClick={() => saveList({ ...list, symbols: [...list.symbols, symbol] })}>加入 {symbol || "标的"}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={symbolCount >= 2000}
              onClick={() => setEditor({ kind: "section", title: "" })}>添加分组</Button>
          </div>
          <WatchlistRows key={list.id} feed={feed} list={list} selected={symbol} onSelect={onSelect}
            onEdit={symbols => saveList({ ...list, symbols })} />
        </>}
      </>
    )}
    <ConfirmDialog {...remove.dialogProps} />
  </section>;
}
