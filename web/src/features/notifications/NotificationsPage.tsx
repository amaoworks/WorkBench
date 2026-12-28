import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Archive, ArrowUpRight, Check, CheckCheck } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, apiValidated } from "../../shared/api";
import { notificationsPageSchema, unreadCountSchema, type Notification } from "../../shared/schema";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Skeleton } from "../../components/ui/States";
import { Tabs } from "../../components/ui/Tabs";
import { cn } from "../../shared/cn";
import { formatDateTime } from "../../shared/format";
import { useModules } from "../../shared/modules";
import { notificationDayGroup, useLocalNow } from "./notificationTime";

const PLATFORM_SOURCES: Record<string, string> = { core: "平台", platform: "平台", system: "系统" };

export default function NotificationsPage() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const unreadOnly = params.get("filter") === "unread";
  const source = params.get("source");
  const modules = useModules();

  const notifications = useInfiniteQuery({
    queryKey: ["notifications", "list", unreadOnly ? "unread" : "all", source ?? "all-sources"],
    queryFn: async ({ pageParam }) => {
      const query = new URLSearchParams({ limit: "50" });
      if (unreadOnly) query.set("unread", "true");
      if (source) query.set("source", source);
      if (pageParam) query.set("cursor", pageParam);
      return notificationsPageSchema.parse(await api(`/api/notifications?${query}`));
    },
    refetchInterval: unreadOnly ? 60_000 : false,
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["notifications"] });
  const onError = (error: Error) => toast.error(error.message);
  const scope = source ? `?source=${encodeURIComponent(source)}` : "";
  const unread = useQuery({
    refetchInterval: source ? 60_000 : false,
    queryKey: source ? ["notifications", "count", source] : ["notifications", "count"],
    queryFn: () => apiValidated("/api/notifications/unread-count" + scope, unreadCountSchema),
  });
  const unreadCount = unread.data?.count ?? items0Unread(notifications.data);

  const markAll = useMutation({
    mutationFn: () => api("/api/notifications/read-all" + scope, { method: "PUT", body: "{}" }),
    onSuccess: refresh,
    onError,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api("/api/notifications/read", { method: "PUT", body: JSON.stringify({ ids: [id] }) }),
    onSuccess: refresh,
    onError,
  });
  const archive = useMutation({
    mutationFn: (id: string) => api("/api/notifications/archive", { method: "PUT", body: JSON.stringify({ ids: [id] }) }),
    onSuccess: refresh,
    onError,
  });

  const sourceName = (id: string) => modules.data?.items.find((item) => item.id === id)?.name ?? PLATFORM_SOURCES[id] ?? id;
  const items = notifications.data?.pages.flatMap((page) => page.items).filter((item) => !unreadOnly || isUnread(item)) ?? [];
  const sources = [
    ...new Set([
      ...(modules.data?.items.map((item) => item.id) ?? []),
      ...items.map((item) => item.sourceModule),
      ...(source ? [source] : []),
    ]),
  ];
  const now = useLocalNow();
  const groups = ["今天", "昨天", "更早"]
    .map((label) => ({ label, items: items.filter((item) => notificationDayGroup(item.createdAt, now) === label) }))
    .filter((group) => group.items.length > 0);

  const nextParams = (next: { filter?: string | null; source?: string | null }) => {
    const value = new URLSearchParams(params);
    for (const [key, entry] of Object.entries(next)) {
      if (entry) value.set(key, entry);
      else value.delete(key);
    }
    return value;
  };
  const link = (next: { filter?: string | null }) => {
    const query = nextParams(next).toString();
    return query ? `/notifications?${query}` : "/notifications";
  };

  return (
    <div className="page page-constrained notifications-page">
      <PageHeader
        title="通知"
        leading={
          <Tabs
            label="通知筛选"
            value={unreadOnly ? "unread" : "all"}
            items={[
              { id: "all", label: "全部", to: link({ filter: null }) },
              { id: "unread", label: "未读", count: unreadCount, to: link({ filter: "unread" }) },
            ]}
          />
        }
        action={
          <Button
            variant="secondary"
            size="sm"
            disabled={markAll.isPending || unreadCount === 0}
            title={unreadCount === 0 ? "没有未读通知" : undefined}
            onClick={() => markAll.mutate()}
          >
            <CheckCheck size={14} />
            {source ? "本来源已读" : "全部已读"}
          </Button>
        }
      />

      {(source || sources.length > 1) && (
        <div className="filter-toolbar">
          <div className="chip-row" role="group" aria-label="来源">
            <button
              type="button"
              className={cn("chip focus-ring", !source && "is-active")}
              aria-pressed={!source}
              onClick={() => setParams(nextParams({ source: null }), { replace: true })}
            >
              全部来源
            </button>
            {sources.map((id) => (
              <button
                key={id}
                type="button"
                className={cn("chip focus-ring", source === id && "is-active")}
                aria-pressed={source === id}
                onClick={() => setParams(nextParams({ source: source === id ? null : id }), { replace: true })}
              >
                {sourceName(id)}
              </button>
            ))}
          </div>
        </div>
      )}

      {notifications.isLoading && (
        <Card className="space-y-2 p-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </Card>
      )}
      {notifications.isError && (
        <Notice tone="danger" title="通知加载失败">
          {notifications.error.message}
        </Notice>
      )}
      {notifications.data && items.length === 0 && (
        <Card>
          <EmptyState
            title={unreadOnly ? "暂无未读" : "暂无通知"}
            action={
              source ? (
                <Button variant="secondary" size="sm" onClick={() => setParams(nextParams({ source: null }), { replace: true })}>
                  清除来源
                </Button>
              ) : undefined
            }
          />
        </Card>
      )}

      <div className="notification-groups">
        {groups.map((group) => (
          <section key={group.label} className="todo-group" aria-label={group.label}>
            <h2 className="group-title">
              {group.label}
              <span>{group.items.length}</span>
            </h2>
            <div className="divide-y divide-[var(--hair)]">
              {group.items.map((item) => (
                <NotificationRow
                  key={item.id}
                  item={item}
                  source={sourceName(item.sourceModule)}
                  onRead={() => markRead.mutate(item.id)}
                  onArchive={() => archive.mutate(item.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>

      {notifications.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" size="sm" disabled={notifications.isFetchingNextPage} onClick={() => notifications.fetchNextPage()}>
            {notifications.isFetchingNextPage ? "加载中…" : "加载更多"}
          </Button>
        </div>
      )}
    </div>
  );
}

function isUnread(item: Notification) {
  return !item.readAt && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now());
}

function NotificationRow({
  item,
  source,
  onRead,
  onArchive,
}: {
  item: Notification;
  source: string;
  onRead: () => void;
  onArchive: () => void;
}) {
  const unread = isUnread(item);
  return (
    <div className={cn("notification-row", unread && "notification-unread")}>
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotTone(item.severity, unread))} aria-hidden="true" />
      <div className="notification-row-main">
        <div className="notification-row-head">
          <p className="notification-row-title m-0">{item.title}</p>
          <span className="notification-row-meta">
            <span>{source}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={item.createdAt}>{formatDateTime(item.createdAt, { seconds: false })}</time>
          </span>
        </div>
        {item.content && <p className="notification-row-body m-0">{item.content}</p>}
      </div>
      <div className="notification-row-actions">
        {item.actionRoute && (
          <ButtonLink to={item.actionRoute} onClick={unread ? onRead : undefined} variant="ghost" size="sm">
            {item.actionLabel ?? "查看"}
            <ArrowUpRight size={13} />
          </ButtonLink>
        )}
        {unread && (
          <Button onClick={onRead} variant="ghost" size="icon" aria-label={`标为已读：${item.title}`} title="标为已读">
            <Check size={14} />
          </Button>
        )}
        <Button onClick={onArchive} variant="ghost" size="icon" aria-label={`归档：${item.title}`} title="归档">
          <Archive size={14} />
        </Button>
      </div>
    </div>
  );
}

function dotTone(severity: Notification["severity"], unread: boolean) {
  if (severity === "error") return "bg-[var(--danger)]";
  if (severity === "warning") return "bg-[var(--warning)]";
  return unread ? "bg-[var(--brand)]" : "bg-[var(--border)]";
}

function items0Unread(data: InfiniteData<{ items: Notification[] }> | undefined) {
  return data?.pages.reduce((sum, page) => sum + page.items.filter(isUnread).length, 0) ?? 0;
}
