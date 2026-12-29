import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import type { useReminders } from "./queries";

export function ReminderPagination({ query }: { query: ReturnType<typeof useReminders> }) {
  if (!query.hasNextPage && !query.isError) return null;
  const loading = query.isFetchingNextPage || (query.isError && query.isFetching);
  const load = () => query.isError && !query.isFetchNextPageError ? query.refetch() : query.fetchNextPage();
  const action = (
    <Button type="button" variant="secondary" size="sm" disabled={query.isFetching} onClick={load}>
      {loading ? "加载中…" : query.isError ? "重试" : "加载更多"}
    </Button>
  );
  return query.isError ? (
    <Notice tone="danger" title="提醒加载失败" action={action}>{query.error.message}</Notice>
  ) : (
    <div className="flex justify-center">{action}</div>
  );
}
