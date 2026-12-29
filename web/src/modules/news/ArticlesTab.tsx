import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Check, ExternalLink, Plus, RefreshCw, Search, Sparkles, Star, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button, ButtonAnchor } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Select } from "../../components/ui/Select";
import { Sheet } from "../../components/ui/Sheet";
import { Skeleton } from "../../components/ui/States";
import {
  analyzeArticle,
  refreshAllSources,
  updateArticle,
  useArticle,
  useArticles,
  useDigests,
  useRefreshNews,
  useSyncArticle,
  useTopics,
  useSources,
  type ArticleFilters,
} from "./queries";
import type { ArticleSummary } from "./schema";
import { useAIWorkspace } from "../../shared/aiWorkspace";
import { useNarrowWorkspace } from "../../shared/useNarrowWorkspace";
import { cn } from "../../shared/cn";
import { formatDateTime, formatRelative } from "../../shared/format";
import { safeExternalURL } from "../../shared/url";
import { DigestLinks } from "./DigestLinks";

const emptyFilters: ArticleFilters = { q: "", sourceId: "", topic: "", unread: false, starred: false, matched: false };

const filtersActive = (filters: ArticleFilters) =>
  (Object.keys(emptyFilters) as (keyof ArticleFilters)[]).some((key) => filters[key] !== emptyFilters[key]);

function filtersFromParams(params: URLSearchParams): ArticleFilters {
  return {
    q: params.get("q") ?? "",
    sourceId: params.get("source") ?? "",
    topic: params.get("topic") ?? "",
    unread: params.get("unread") === "1",
    starred: params.get("starred") === "1",
    matched: params.get("matched") === "1",
  };
}

function writeFilters(current: URLSearchParams, filters: ArticleFilters) {
  const next = new URLSearchParams(current);
  const set = (key: string, value: string) => {
    if (value) next.set(key, value);
    else next.delete(key);
  };
  set("q", filters.q);
  set("source", filters.sourceId);
  set("topic", filters.topic);
  set("unread", filters.unread ? "1" : "");
  set("starred", filters.starred ? "1" : "");
  set("matched", filters.matched ? "1" : "");
  return next;
}

export default function ArticlesTab({
  nav,
  notices,
  onAddSource,
  onOpenDigests,
}: {
  nav: ReactNode;
  notices: ReactNode;
  onAddSource: () => void;
  onOpenDigests: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const [draftQ, setDraftQ] = useState(filters.q);
  const [syncedQ, setSyncedQ] = useState(filters.q);
  if (filters.q !== syncedQ) {
    setSyncedQ(filters.q);
    setDraftQ(filters.q);
  }
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listTop = useRef(0);
  const narrow = useNarrowWorkspace(rootRef, 820);
  const ai = useAIWorkspace();
  const [selection, setSelection] = useState<{ id: string; reading: boolean } | null>(null);
  const articles = useArticles(filters);
  const sources = useSources();
  const topics = useTopics();
  const syncArticle = useSyncArticle(filters);
  const filtered = filtersActive(filters);
  const items = articles.data?.pages.flatMap((page) => page.items) ?? [];

  const selected = items.find((item) => item.id === selection?.id);
  const activeArticle = selected ?? (narrow === false ? items[0] : undefined);
  // Remember the default article too, so narrowing a two-pane reader keeps its place.
  if (narrow === false && activeArticle && !selected) {
    setSelection({ id: activeArticle.id, reading: selection?.reading ?? true });
  }
  const sheet = narrow && ai?.mobile;
  const inlineReading = Boolean(narrow && !sheet && selection?.reading && activeArticle);
  useLayoutEffect(() => {
    if (!inlineReading && listRef.current) listRef.current.scrollTop = listTop.current;
  }, [inlineReading]);

  // The mobile reader yields its dialog to AI. Restore the same article when AI closes.
  const mobilePosition = useRef<{ id: string; top: number; expanded: boolean } | null>(null);
  const articleId = selection?.id;
  const mobileReader = useCallback((node: HTMLDivElement | null) => {
    if (!node || !articleId) return;
    const saved = mobilePosition.current;
    if (saved?.id === articleId) {
      const original = node.querySelector("details");
      if (original) original.open = saved.expanded;
      node.scrollTop = saved.top;
    }
    return () => {
      mobilePosition.current = { id: articleId, top: node.scrollTop, expanded: Boolean(node.querySelector("details")?.open) };
    };
  }, [articleId]);

  function preferList() {
    if (selection?.reading) setSelection({ ...selection, reading: false });
  }
  function returnToList() {
    preferList();
    requestAnimationFrame(() => {
      const list = listRef.current;
      const row = list?.querySelector<HTMLElement>(".news-row.is-selected .news-row-toggle");
      if (!list || !row) return;
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      (item.bottom > bounds.top && item.top < bounds.bottom ? row : list).focus({ preventScroll: true });
    });
  }

  const sourceOptions = [
    { value: "", label: "全部订阅源" },
    ...(sources.data?.items.map((source) => ({ value: source.id, label: source.name })) ?? []),
  ];
  const topicValues = [...new Set([filters.topic, ...(topics.data?.items ?? [])].filter(Boolean))];
  const topicOptions = [{ value: "", label: "全部话题" }, ...topicValues.map((topic) => ({ value: topic, label: topic }))];

  const refreshNews = useRefreshNews();
  const refreshAll = useMutation({
    mutationFn: refreshAllSources,
    onSuccess: async (result) => {
      await refreshNews();
      toast.success(
        result.failed > 0
          ? `刷新完成，新增 ${result.added} 篇，失败 ${result.failed} 个订阅源`
          : `刷新完成，新增 ${result.added} 篇`,
      );
    },
    onError: (error) => toast.error(error.message),
  });

  function commit(next: ArticleFilters) {
    preferList();
    listTop.current = 0;
    setParams((current) => writeFilters(current, next), { replace: true });
  }
  function clearFilters() {
    setDraftQ("");
    commit(emptyFilters);
  }
  function updateImmediate(patch: Partial<ArticleFilters>) {
    commit({ ...filters, ...patch });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    commit({ ...filters, q: draftQ.trim() });
  }

  const allStatus = !filters.unread && !filters.starred && !filters.matched;

  return (
    <div ref={rootRef} className={inlineReading ? "news-reading" : undefined}>
      <PageHeader
        title="资讯"
        leading={nav}
        action={
          <Button type="button" size="sm" variant="secondary" disabled={refreshAll.isPending} onClick={() => refreshAll.mutate()}>
            <RefreshCw size={14} />
            {refreshAll.isPending ? "刷新中…" : "刷新"}
          </Button>
        }
      />
      {notices}
      {!filtered && <LatestBriefStrip onOpenDigests={onOpenDigests} />}

      <div className="news-controls">
        <form onSubmit={submit} className="news-filter-bar">
          <label className="news-search">
            <span className="sr-only">搜索资讯</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
            <input
              value={draftQ}
              onChange={(event) => {
                preferList();
                setDraftQ(event.target.value);
              }}
              placeholder="搜索标题或内容…"
              className="ui-input w-full pl-8! pr-7!"
            />
            {draftQ && (
              <button
                type="button"
                aria-label="清空搜索"
                className="focus-ring absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--heading)]"
                onClick={() => {
                  setDraftQ("");
                  if (filters.q) commit({ ...filters, q: "" });
                }}
              >
                <X size={13} />
              </button>
            )}
          </label>
          <Select
            aria-label="订阅源"
            className="news-filter-select"
            value={filters.sourceId}
            onValueChange={(sourceId) => updateImmediate({ sourceId })}
            options={sourceOptions}
          />
          <Select
            aria-label="话题"
            className="news-filter-select"
            value={filters.topic}
            onValueChange={(topic) => updateImmediate({ topic })}
            options={topicOptions}
          />
        </form>
        <div className="chip-row" role="group" aria-label="筛选文章">
          <FilterChip
            label="全部"
            pressed={allStatus}
            onChange={() => updateImmediate({ unread: false, starred: false, matched: false })}
          />
          <FilterChip label="未读" pressed={filters.unread} onChange={(unread) => updateImmediate({ unread })} />
          <FilterChip label="收藏" pressed={filters.starred} onChange={(starred) => updateImmediate({ starred })} />
          <FilterChip label="已匹配" pressed={filters.matched} onChange={(matched) => updateImmediate({ matched })} />
          {filtered && (
            <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
              清除
            </Button>
          )}
        </div>
      </div>

      {topics.isError && <Notice className="mb-3" tone="danger" title="话题读取失败">{topics.error.message}</Notice>}
      {articles.isPending && (
        <div className="space-y-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {articles.isError && (
        <Notice tone="danger" title="资讯读取失败">
          {articles.error.message}
        </Notice>
      )}
      {articles.data && items.length === 0 && (
        <ArticlesEmpty
          noSources={sources.data?.items.length === 0}
          filtered={filtered}
          refreshing={refreshAll.isPending}
          onAddSource={onAddSource}
          onClearFilters={clearFilters}
          onRefresh={() => refreshAll.mutate()}
        />
      )}

      {items.length > 0 && (
        <div className="news-split">
          <div
            ref={listRef}
            className="news-split-list"
            role="region"
            tabIndex={-1}
            aria-label="文章列表"
            onScroll={(event) => {
              if (!inlineReading) listTop.current = event.currentTarget.scrollTop;
            }}
          >
            {items.map((article) => (
              <ArticleRow
                key={article.id}
                article={article}
                selected={activeArticle?.id === article.id}
                syncArticle={syncArticle}
                onSelect={() => {
                  setSelection({ id: article.id, reading: true });
                  if (narrow && !sheet) {
                    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(".news-back")?.focus());
                  }
                }}
              />
            ))}
            {articles.hasNextPage && (
              <div className="flex justify-center border-t border-[var(--hair)] p-3">
                <Button variant="secondary" size="sm" disabled={articles.isFetchingNextPage} onClick={() => articles.fetchNextPage()}>
                  {articles.isFetchingNextPage ? "加载中…" : "加载更多"}
                </Button>
              </div>
            )}
          </div>
          {!sheet && activeArticle && (
            <div key={activeArticle.id} className="news-split-reader" role="region" aria-label="文章阅读">
              <ArticleReader article={activeArticle} syncArticle={syncArticle} onBack={inlineReading ? returnToList : undefined} />
            </div>
          )}
        </div>
      )}

      {sheet && !ai.open && selection?.reading && activeArticle && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) returnToList();
          }}
          title={activeArticle.sourceName}
          width="lg"
          bodyClassName="p-0"
        >
          <div ref={mobileReader} className="h-full overflow-y-auto">
            <ArticleReader article={activeArticle} syncArticle={syncArticle} />
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** Compact collapsible bar for the newest digest; keeps the article stream immediately visible. */
function LatestBriefStrip({ onOpenDigests }: { onOpenDigests: () => void }) {
  const digests = useDigests();
  const [open, setOpen] = useState(false);
  const digest = digests.data?.pages[0]?.items[0];
  if (!digest) return null;
  return (
    <section className="ui-card news-brief-strip" aria-label="最新简报">
      <div className="news-brief-strip-head">
        <span className="news-brief-mark" aria-hidden="true">
          <Sparkles size={13} />
        </span>
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13px] font-semibold text-[var(--heading)]">{digest.title}</b>
          <span className="block truncate text-[11.5px] text-[var(--muted)]">
            {digest.aiUsed ? "AI" : "规则"} · {digest.items.length} 篇 · {formatRelative(digest.createdAt)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? "收起" : "展开"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onOpenDigests}>
            简报
          </Button>
        </div>
      </div>
      {open && (
        <div className="news-brief-strip-body">
          {digest.items.length > 0 ? (
            <DigestLinks items={digest.items.slice(0, 6)} />
          ) : (
            <p className="news-brief-text">{digest.content}</p>
          )}
        </div>
      )}
    </section>
  );
}

/** Letter mark standing in for a source favicon (no third-party favicon requests). */
function SourceMark({ name }: { name: string }) {
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  let hue = 0;
  for (const char of name) hue = (hue * 31 + char.charCodeAt(0)) % 360;
  return (
    <span className="news-mark" style={{ backgroundColor: `hsl(${hue} 52% 42%)` }} aria-hidden="true">
      {letter}
    </span>
  );
}

function ArticlesEmpty({
  noSources,
  filtered,
  refreshing,
  onAddSource,
  onClearFilters,
  onRefresh,
}: {
  noSources: boolean;
  filtered: boolean;
  refreshing: boolean;
  onAddSource: () => void;
  onClearFilters: () => void;
  onRefresh: () => void;
}) {
  if (noSources)
    return (
      <EmptyState
        title="暂无订阅源"
        action={
          <Button size="sm" onClick={onAddSource}>
            <Plus size={14} />
            添加订阅源
          </Button>
        }
      />
    );
  if (filtered)
    return (
      <EmptyState
        icon={<Search size={20} />}
        title="无匹配资讯"
        action={
          <Button size="sm" variant="secondary" onClick={onClearFilters}>
            清除筛选
          </Button>
        }
      />
    );
  return (
    <EmptyState
      title="暂无资讯"
      action={
        <Button size="sm" variant="secondary" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw size={14} />
          {refreshing ? "刷新中…" : "刷新"}
        </Button>
      }
    />
  );
}

function FilterChip({ label, pressed, onChange }: { label: string; pressed: boolean; onChange: (pressed: boolean) => void }) {
  return (
    <button type="button" className={cn("chip focus-ring", pressed && "is-active")} aria-pressed={pressed} onClick={() => onChange(!pressed)}>
      {label}
    </button>
  );
}

function ArticleRow({
  article,
  selected,
  onSelect,
  syncArticle,
}: {
  article: ArticleSummary;
  selected: boolean;
  onSelect: () => void;
  syncArticle: ReturnType<typeof useSyncArticle>;
}) {
  const update = useMutation({
    mutationFn: (patch: { read?: boolean; starred?: boolean }) => updateArticle(article.id, patch),
    onSuccess: syncArticle,
    onError: (error) => toast.error(error.message),
  });

  return (
    <article
      id={`article-${article.id}`}
      className={cn("news-row", !article.read && "is-unread", selected && "is-selected")}
    >
      <div className="news-row-main">
        <button
          type="button"
          className="news-row-toggle focus-ring"
          aria-current={selected ? "true" : undefined}
          onClick={onSelect}
        >
          <span className="news-title-line">
            {!article.read && <span className="unread-dot" aria-hidden="true" />}
            <span className="news-title" title={article.translatedTitle || article.title}>
              {article.translatedTitle || article.title}
            </span>
            {article.matched && <Badge tone="info" className="shrink-0">匹配</Badge>}
          </span>
          <span className="news-meta-line">
            <SourceMark name={article.sourceName} />
            <span className="truncate">{article.sourceName}</span>
            {article.topic && (
              <>
                <span aria-hidden="true">·</span>
                <span className="news-tag">{article.topic}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <time className="shrink-0" dateTime={article.publishedAt}>
              {formatRelative(article.publishedAt)}
            </time>
          </span>
        </button>
        <div className="news-row-actions">
          <Button
            size="icon"
            variant="ghost"
            className={article.starred ? "text-[var(--heading)]" : "text-[var(--muted)]"}
            aria-label={article.starred ? "取消收藏" : "收藏"}
            disabled={update.isPending}
            onClick={() => update.mutate({ starred: !article.starred })}
          >
            <Star size={14} fill={article.starred ? "currentColor" : "none"} />
          </Button>
        </div>
      </div>
    </article>
  );
}

function ArticleReader({
  article,
  syncArticle,
  onBack,
}: {
  article: ArticleSummary;
  onBack?: () => void;
  syncArticle: ReturnType<typeof useSyncArticle>;
}) {
  const detail = useArticle(article.id);
  const refresh = useRefreshNews();
  const update = useMutation({
    mutationFn: (patch: { read?: boolean; starred?: boolean }) => updateArticle(article.id, patch),
    onSuccess: syncArticle,
    onError: (error) => toast.error(error.message),
  });
  const analyze = useMutation({
    mutationFn: () => analyzeArticle(article.id),
    onSuccess: async (result) => {
      await syncArticle(result);
      toast.success("AI 分析已完成");
    },
    onError: (error) => {
      void refresh();
      toast.error(error.message);
    },
  });

  const shown = detail.data;
  const externalURL = shown && safeExternalURL(shown.url);
  const hasAIContent = Boolean(shown?.summary || shown?.translatedContent);

  return (
    <>
      <div className="news-reader-head">
        <div className="news-detail-actions">
          {onBack && (
            <Button size="sm" variant="ghost" className="news-back" onClick={onBack}>
              <ArrowLeft size={14} />
              返回列表
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={update.isPending}
            onClick={() => update.mutate({ read: !article.read })}
          >
            <Check size={13} />
            {article.read ? "标为未读" : "标为已读"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={update.isPending}
            onClick={() => update.mutate({ starred: !article.starred })}
          >
            <Star size={13} fill={article.starred ? "currentColor" : "none"} />
            {article.starred ? "已收藏" : "收藏"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={analyze.isPending || shown?.aiStatus === "running"}
            onClick={() => analyze.mutate()}
          >
            <Sparkles size={13} />
            {analyze.isPending || shown?.aiStatus === "running" ? "分析中…" : shown?.aiStatus === "error" ? "重试分析" : "AI 分析"}
          </Button>
        </div>
        {externalURL && (
          <ButtonAnchor variant="ghost" size="sm" href={externalURL} target="_blank" rel="noopener noreferrer">
            原文
            <ExternalLink size={13} />
          </ButtonAnchor>
        )}
      </div>
      <div className="news-reader-body">
        <header className="space-y-1.5">
          <h2 className="m-0 break-words text-[17px] font-semibold leading-snug text-[var(--heading)]">
            {article.translatedTitle || article.title}
          </h2>
          {article.translatedTitle && article.translatedTitle !== article.title && (
            <p className="m-0 break-words text-[13px] text-[var(--muted)]">{article.title}</p>
          )}
          <div className="news-meta-line pt-0.5">
            <SourceMark name={article.sourceName} />
            <span>{article.sourceName}</span>
            {article.topic && (
              <>
                <span aria-hidden="true">·</span>
                <span className="news-tag">{article.topic}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <time dateTime={article.publishedAt}>{formatDateTime(article.publishedAt, { seconds: false })}</time>
            {article.matched && <Badge tone="info">匹配</Badge>}
          </div>
        </header>

        {detail.isPending && <Skeleton className="h-32" />}
        {detail.isError && (
          <Notice tone="danger" title="资讯详情读取失败">
            {detail.error.message}
          </Notice>
        )}
        {shown && (
          <>
            {shown.aiStatus === "error" && (
              <Notice tone="danger" title="AI 分析失败">
                {shown.aiError}
              </Notice>
            )}
            {shown.summary && (
              <section className="news-summary">
                <h3 className="m-0 text-[11.5px] font-semibold text-[var(--muted)]">摘要</h3>
                <p className="mt-1 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[var(--heading)]">
                  {shown.summary}
                </p>
              </section>
            )}
            {shown.translatedContent && (
              <section>
                <h3 className="m-0 text-[11.5px] font-semibold text-[var(--muted)]">译文</h3>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[var(--ink)]">
                  {shown.translatedContent}
                </p>
              </section>
            )}
            {shown.content &&
              (hasAIContent ? (
                <details className="news-original">
                  <summary className="focus-ring">展开原文</summary>
                  <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[var(--muted)]">
                    {shown.content}
                  </p>
                </details>
              ) : (
                <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[var(--ink)]">
                  {shown.content}
                </p>
              ))}
            {shown.origins.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--hair)] pt-3 text-[12px] text-[var(--muted)]">
                <span>订阅源</span>
                {shown.origins.map((origin, index) => {
                  const href = safeExternalURL(origin.url);
                  return (
                    <span key={`${origin.sourceId}-${index}`} className="break-all">
                      {href ? (
                        <a className="text-[var(--brand)] hover:underline" href={href} target="_blank" rel="noopener noreferrer">
                          {origin.sourceName}
                          <ExternalLink className="ml-0.5 inline" size={11} aria-hidden="true" />
                        </a>
                      ) : (
                        origin.sourceName
                      )}
                    </span>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
