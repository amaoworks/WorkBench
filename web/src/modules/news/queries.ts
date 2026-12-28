import { liveQuery, useCursorPages } from "../../shared/liveQueries";
import { useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { api, apiValidated } from "../../shared/api";
import { moduleQueryKey } from "../../shared/queryKeys";
import {
  articleSchema, articleSummarySchema, compactArticlesSchema, topicsSchema, digestSchema, digestsResponseSchema, refreshAllSchema, refreshSourceSchema,
  newsBriefSchema, ruleSchema, rulesResponseSchema, settingsSchema, sourceSchema, sourcesResponseSchema, statsSchema,
  type Article, type CompactArticles, type DigestInput, type NewsSettings, type RuleInput, type SourceInput
} from "./schema";

import type { Widget } from "../../shared/schema";
import { widgetSeed } from "../../shared/dashboard";

const BASE = "/api/modules/news";
const newsKey = (...parts: readonly unknown[]) => moduleQueryKey("news", ...parts);

export function useSources(enabled = true) {
  return useQuery({ queryKey: newsKey("sources"), enabled, queryFn: () => apiValidated(`${BASE}/sources`, sourcesResponseSchema), ...liveQuery("news.source", "news.articles") });
}
export function saveSource(input: SourceInput & { id?: string }) {
  const { id, ...body } = input;
  return apiValidated(`${BASE}/sources${id ? `/${encodeURIComponent(id)}` : ""}`, sourceSchema, { method: id ? "PUT" : "POST", body: JSON.stringify(body) });
}
export function deleteSource(id: string) { return api(`${BASE}/sources/${encodeURIComponent(id)}`, { method: "DELETE" }); }
export function refreshSource(id: string) { return apiValidated(`${BASE}/sources/${encodeURIComponent(id)}/refresh`, refreshSourceSchema, { method: "POST", body: "{}" }); }
export function refreshAllSources() { return apiValidated(`${BASE}/refresh`, refreshAllSchema, { method: "POST", body: "{}" }); }

export function useRules(enabled = true) {
  return useQuery({ queryKey: newsKey("rules"), ...liveQuery("news.rule"), enabled, queryFn: () => apiValidated(`${BASE}/rules`, rulesResponseSchema) });
}
export function saveRule(input: RuleInput & { id?: string }) {
  const { id, ...body } = input;
  return apiValidated(`${BASE}/rules${id ? `/${encodeURIComponent(id)}` : ""}`, ruleSchema, { method: id ? "PUT" : "POST", body: JSON.stringify(body) });
}
export function deleteRule(id: string) { return api(`${BASE}/rules/${encodeURIComponent(id)}`, { method: "DELETE" }); }

export function useTopics() {
  return useQuery({ queryKey: newsKey("topics"), queryFn: () => apiValidated(`${BASE}/topics`, topicsSchema), ...liveQuery("news.rule", "news.source", "news.articles") });
}

export type ArticleFilters = { q: string; sourceId: string; topic: string; unread: boolean; starred: boolean; matched: boolean };
export function useArticles(filters: ArticleFilters) {
  return useCursorPages({
    queryKey: newsKey("articles", filters),
    fetchPage: (pageParam) => {
      const params = new URLSearchParams({ limit: "30", view: "compact" });
      if (filters.q) params.set("q", filters.q);
      if (filters.sourceId) params.set("sourceId", filters.sourceId);
      if (filters.topic) params.set("topic", filters.topic);
      if (filters.unread) params.set("unread", "true");
      if (filters.starred) params.set("starred", "true");
      if (filters.matched) params.set("matched", "true");
      if (pageParam) params.set("cursor", pageParam);
      return apiValidated(`${BASE}/articles?${params}`, compactArticlesSchema);
    },
    ...liveQuery("news.article", "news.articles", "news.rule", "news.source", "news.settings"),
  });
}
export function useArticle(id: string | null) {
  return useQuery({
    queryKey: newsKey("article", id), enabled: Boolean(id),
    queryFn: () => apiValidated(`${BASE}/articles/${encodeURIComponent(id ?? "")}`, articleSchema),
    refetchInterval: (query) => query.state.data?.aiStatus === "running" ? 5_000 : false
  });
}
export function useSyncArticle(filters: ArticleFilters) {
  const client = useQueryClient();
  return async (article: Article) => {
    const list = newsKey("articles", filters);
    const detail = newsKey("article", article.id);
    await Promise.all([client.cancelQueries({ queryKey: list }), client.cancelQueries({ queryKey: detail })]);
    client.setQueryData(detail, article);
    const summary = articleSummarySchema.parse(article);
    const remove = (filters.unread && article.read) || (filters.starred && !article.starred) || (filters.matched && !article.matched);
    client.setQueryData<InfiniteData<CompactArticles>>(list, data => data && ({
      ...data,
      pages: data.pages.map(page => page.items.some(item => item.id === article.id) ? {
        ...page,
        items: remove ? page.items.filter(item => item.id !== article.id)
          : page.items.map(item => item.id === article.id ? summary : item),
      } : page),
    }));
    void client.invalidateQueries({ queryKey: newsKey("articles"), type: "inactive", refetchType: "none" });
    void client.invalidateQueries({ queryKey: newsKey("widget") });
    void client.invalidateQueries({ queryKey: newsKey("stats") });
  };
}

export function updateArticle(id: string, patch: { read?: boolean; starred?: boolean }) {
  return apiValidated(`${BASE}/articles/${encodeURIComponent(id)}`, articleSchema, { method: "PATCH", body: JSON.stringify(patch) });
}
export function analyzeArticle(id: string) { return apiValidated(`${BASE}/articles/${encodeURIComponent(id)}/analyze`, articleSchema, { method: "POST", body: "{}" }); }

export function useNewsSettings(enabled = true) {
  return useQuery({ queryKey: newsKey("settings"), ...liveQuery("news.settings"), enabled, queryFn: () => apiValidated(`${BASE}/settings`, settingsSchema) });
}
export function saveNewsSettings(input: NewsSettings) { return apiValidated(`${BASE}/settings`, settingsSchema, { method: "PUT", body: JSON.stringify(input) }); }
export function useNewsStats() { return useQuery({ queryKey: newsKey("stats"), queryFn: () => apiValidated(`${BASE}/stats`, statsSchema), ...liveQuery("news.article", "news.articles", "news.source", "news.digest", "news.settings") }); }

export function useDigests() {
  return useCursorPages({
    queryKey: newsKey("digests"),
    fetchPage: (pageParam) => apiValidated(`${BASE}/digests?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`, digestsResponseSchema),
    ...liveQuery("news.digest")
  });
}
export function createDigest(input: DigestInput) { return apiValidated(`${BASE}/digests`, digestSchema, { method: "POST", body: JSON.stringify(input) }); }
export function pushDigest(id: string) { return apiValidated(`${BASE}/digests/${encodeURIComponent(id)}/push`, digestSchema, { method: "POST", body: "{}" }); }

export function useRefreshNews() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: newsKey() });
}

/** Overview brief; held symbols (from the investment card) select holdings-related items. */
export function useNewsBrief(widget: Widget, symbols: readonly string[]) {
  const list = [...symbols].sort().slice(0, 20).join(",");
  return useQuery({
    queryKey: newsKey("widget", widget.id, list), ...(list ? {} : widgetSeed(widget, newsBriefSchema)),
    queryFn: () => apiValidated(`${widget.dataRoute}${list ? `?symbols=${encodeURIComponent(list)}` : ""}`, newsBriefSchema),
    placeholderData: (previous) => previous, ...liveQuery("news.article", "news.articles", "news.rule", "news.source", "news.digest")
  });
}
