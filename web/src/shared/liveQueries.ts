import { useInfiniteQuery, type InfiniteData, type QueryKey } from "@tanstack/react-query";

export function liveQuery(...resources: string[]) {
  return { meta: { resources }, refetchInterval: 300_000, refetchOnWindowFocus: true };
}

export function useCursorPages<Page extends { nextCursor?: string }>({
  queryKey, fetchPage, enabled, refetchInterval, meta,
}: {
  queryKey: QueryKey;
  fetchPage: (cursor: string) => Promise<Page>;
  enabled?: boolean;
  refetchInterval: number;
  meta?: { resources: string[] };
}) {
  return useInfiniteQuery({
    queryKey, enabled, meta, refetchInterval, refetchOnWindowFocus: true,
    initialPageParam: "",
    queryFn: ({ pageParam, client }) => {
      // Poll the head. A mutation or a shifted cursor requires a fresh chain.
      if (pageParam) {
        const state = client.getQueryState<InfiniteData<Page, string>>(queryKey);
        if (state?.data && !state.isInvalidated) {
          const cached = state.data.pages[state.data.pageParams.indexOf(pageParam)];
          if (cached) return cached;
        }
      }
      return fetchPage(pageParam);
    },
    getNextPageParam: (page) => page.nextCursor || undefined,
  });
}
