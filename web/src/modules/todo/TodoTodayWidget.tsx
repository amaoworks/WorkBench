import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, ChevronDown, Repeat } from "lucide-react";
import { toast } from "sonner";
import type { Widget } from "../../shared/schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { cn } from "../../shared/cn";
import { formatClock } from "../../shared/format";
import { useOverviewSummary } from "../../shared/dashboard";
import { moduleQueryKey } from "../../shared/queryKeys";
import { completeTask, snoozeReminder, undoTaskCompletion, updateTask, useTodoToday } from "./queries";
import {
  applyWidgetCompletion,
  formatRecurrence,
  formatSnoozeTime,
  reminderLabel,
  snoozeTargetISO,
  type WidgetCompletedEntry,
} from "./taskActions";
import { TaskCheck } from "./TaskCheck";
import type { Reminder, TodoToday } from "./schema";
import { APIError } from "../../shared/api";

type Item = TodoToday["items"][number];
const DAY = 86_400_000;
const UPCOMING_WINDOW_DAYS = 14;

function dueLabel(item: Item): { text: string; tone: "info" | "warning" } | null {
  if (!item.dueAt) return null;
  const due = new Date(item.dueAt);
  if (!item.overdue) return { text: `今天 ${formatClock(due)}`, tone: "info" };
  const days = Math.floor((Date.now() - due.getTime()) / DAY);
  return { text: days >= 1 ? `逾期 ${days} 天` : `已逾期 · ${formatClock(due)}`, tone: "warning" };
}

function upcomingDays(iso: string) {
  const target = new Date(iso);
  const today = new Date();
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const todayDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.max(1, Math.round((targetDay - todayDay) / DAY));
}

export default function TodoTodayWidget({ widget }: { widget: Widget }) {
  const today = useTodoToday(widget);
  const client = useQueryClient();
  // Completed occurrences stay visible (struck through) until leaving the page so a misclick can be undone.
  const [recent, setDone] = useState<WidgetCompletedEntry[]>([]);
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const done = recent.filter((entry) => {
    if (entry.completionRevision) return true;
    return !today.data?.items.some((open) => open.id === entry.item.id && open.revision >= entry.task.revision);
  });
  if (done.length !== recent.length) setDone(done);

  const toggle = useMutation({
    mutationFn: async ({
      item,
      completed,
      entry,
    }: {
      item: Item;
      completed: boolean;
      entry?: WidgetCompletedEntry;
    }) => {
      if (completed) {
        const result = await completeTask({ id: item.id, revision: item.revision });
        return {
          task: result.task,
          completionRevision: item.recurrence ? result.completion.taskRevision : undefined,
        };
      }
      if (entry?.completionRevision) {
        const restored = await undoTaskCompletion({
          id: item.id,
          revision: entry.task.revision,
          completionRevision: entry.completionRevision,
        });
        return { task: restored, completionRevision: entry.completionRevision };
      }
      const reopened = await updateTask({ id: item.id, completed: false, revision: entry?.task.revision ?? item.revision });
      return { task: reopened, completionRevision: undefined };
    },
    retry: false,
    onSuccess: (result, { item, completed }) => {
      setDone((current) => applyWidgetCompletion(current, item, result.task, completed, result.completionRevision));
      return client.invalidateQueries({ queryKey: moduleQueryKey("todo") });
    },
    onError: (error, { item, entry }) => {
      if (error instanceof APIError && (error.status === 409 || error.status === 404)) {
        setDone((current) => current.filter((row) => row.key !== (entry?.key ?? item.id)));
        void client.invalidateQueries({ queryKey: moduleQueryKey("todo") });
      }
    },
  });

  const snooze = useMutation({
    mutationFn: snoozeReminder,
    onSuccess: (_data, variables) => {
      toast.success(`已推迟至 ${formatSnoozeTime(variables.until)}`);
      return client.invalidateQueries({ queryKey: moduleQueryKey("todo") });
    },
    onError: (error) => toast.error(error.message),
  });

  const summaryData = today.data;
  const nextItem = summaryData?.items[0];
  const summaryCompleted = summaryData?.completedToday ?? 0;
  const summaryTotal = (summaryData?.total ?? 0) + summaryCompleted;
  useOverviewSummary(
    widget.widgetKind,
    summaryData && (summaryTotal > 0 || summaryData.overdue > 0)
      ? {
          title: "今日待办",
          value: summaryCompleted,
          unit: `/ ${summaryTotal} 项完成${summaryData.overdue > 0 ? ` · ${summaryData.overdue} 项逾期` : ""}`,
          detail: nextItem ? `下一项：${nextItem.title}` : undefined,
          to: "/todo?view=today",
        }
      : null,
  );

  if (today.isPending) return <Skeleton className="h-32" />;
  if (today.isError)
    return (
      <Notice tone="danger" title="待办加载失败">
        {today.error.message}
      </Notice>
    );

  const data = today.data;
  const closedOrdinaryIds = new Set(done.filter((entry) => !entry.completionRevision).map((entry) => entry.item.id));
  const open = data.items.filter((item) => !closedOrdinaryIds.has(item.id));
  const openIds = new Set(open.map((item) => item.id));

  // Fold task-linked today reminders onto their task row while keeping every reminder accessible.
  const taskReminders = new Map<string, Reminder[]>();
  const extraReminders: Reminder[] = [];
  for (const reminder of data.reminders) {
    if (reminder.taskId && openIds.has(reminder.taskId)) {
      const list = taskReminders.get(reminder.taskId);
      if (list) list.push(reminder);
      else taskReminders.set(reminder.taskId, [reminder]);
    } else {
      extraReminders.push(reminder);
    }
  }
  for (const list of taskReminders.values()) {
    list.sort(
      (a, b) =>
        (a.nextFireAt ? Date.parse(a.nextFireAt) : Number.POSITIVE_INFINITY) -
        (b.nextFireAt ? Date.parse(b.nextFireAt) : Number.POSITIVE_INFINITY),
    );
  }

  const upcoming = data.upcomingRecurring.filter(
    (task) => !openIds.has(task.id) && task.dueAt && upcomingDays(task.dueAt) <= UPCOMING_WINDOW_DAYS,
  );
  const completedToday = data.completedToday;
  if (open.length === 0 && done.length === 0 && extraReminders.length === 0 && upcoming.length === 0 && completedToday === 0) {
    return null;
  }
  const visibleCompleted = data.items.filter((item) => closedOrdinaryIds.has(item.id)).length;
  const more = Math.max(0, data.total - open.length - visibleCompleted);

  return (
    <>
      {(open.length > 0 || done.length > 0) && (
        <>
          <p className="ov-section">任务</p>
          <ul className="ov-list" aria-label="今天要处理的任务">
            {open.map((item) => {
              const due = dueLabel(item);
              const linked = taskReminders.get(item.id) ?? [];
              const firstReminder = linked[0];
              const hasMore = linked.length > 1;
              const expanded = hasMore && Boolean(expandedTasks[item.id]);
              return (
                <li key={item.id} className="ov-item">
                  <TaskCheck
                    checked={false}
                    label={`完成：${item.title}`}
                    disabled={toggle.isPending && toggle.variables?.item.id === item.id}
                    onChange={() => toggle.mutate({ item, completed: true })}
                  />
                  <div className="ov-item-text">
                    <p className="ov-item-title">{item.title}</p>
                    {(due || item.recurrence || firstReminder?.nextFireAt || hasMore) && (
                      <div className="ov-note flex flex-wrap items-center gap-1">
                        {due && <Badge tone={due.tone}>{due.text}</Badge>}
                        {item.recurrence && <Badge tone="neutral">{formatRecurrence(item.recurrence)}</Badge>}
                        {firstReminder?.nextFireAt && (
                          <Badge tone="info">
                            <Bell size={10} aria-hidden="true" />
                            {formatClock(firstReminder.nextFireAt)}
                          </Badge>
                        )}
                        {hasMore && (
                          <button
                            type="button"
                            className="ov-reminder-toggle focus-ring"
                            aria-expanded={expanded}
                            aria-label={
                              expanded
                                ? `收起 ${linked.length} 条提醒：${item.title}`
                                : `展开全部 ${linked.length} 条提醒：${item.title}`
                            }
                            onClick={() =>
                              setExpandedTasks((current) => ({ ...current, [item.id]: !current[item.id] }))
                            }
                          >
                            <span>+{linked.length - 1}</span>
                            <ChevronDown
                              size={11}
                              className={cn("transition-transform", expanded && "rotate-180")}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>
                    )}
                    {expanded && (
                      <ul className="ov-subreminders" aria-label={`${item.title} 的提醒`}>
                        {linked.map((reminder) => {
                          const note = reminder.title && reminder.title !== item.title ? reminder.title : "";
                          const time = reminder.nextFireAt ? formatClock(reminder.nextFireAt) : "";
                          return (
                            <li key={reminder.id} className="ov-subreminder-row">
                              <span className="ov-subreminder-meta">
                                <Bell size={11} aria-hidden="true" />
                                {time && <span className="tabular-nums">{time}</span>}
                                {note && <span className="truncate text-[var(--muted)]">{note}</span>}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={snooze.isPending}
                                aria-label={`推迟 ${time || "提醒"} 1 小时：${note || item.title}`}
                                onClick={() =>
                                  snooze.mutate({
                                    id: reminder.id,
                                    revision: reminder.revision,
                                    until: snoozeTargetISO("1h", reminder.nextFireAt),
                                  })
                                }
                              >
                                +1时
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  {firstReminder && !expanded && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={snooze.isPending}
                      aria-label={`推迟 1 小时：${item.title}`}
                      onClick={() =>
                        snooze.mutate({
                          id: firstReminder.id,
                          revision: firstReminder.revision,
                          until: snoozeTargetISO("1h", firstReminder.nextFireAt),
                        })
                      }
                    >
                      +1时
                    </Button>
                  )}
                </li>
              );
            })}
            {done.map((entry) => (
              <li key={entry.key} className="ov-item">
                <TaskCheck
                  checked
                  label={`撤销完成：${entry.item.title}`}
                  disabled={toggle.isPending && toggle.variables?.entry?.key === entry.key}
                  onChange={() => toggle.mutate({ item: entry.item, completed: false, entry })}
                />
                <div className="ov-item-text">
                  <p className={cn("ov-item-title", "is-done")}>{entry.item.title}</p>
                  {entry.completionRevision && <p className="ov-note">已完成本次</p>}
                </div>
              </li>
            ))}
          </ul>
          {toggle.isError && (
            <p className="ov-note field-error" role="alert">
              操作失败：{toggle.error.message}
            </p>
          )}
        </>
      )}

      {extraReminders.length > 0 && (
        <>
          <p className="ov-section">
            <Bell size={13} />
            今日提醒
          </p>
          <ul className="ov-list" aria-label="今日提醒">
            {extraReminders.slice(0, 5).map((reminder) => (
              <li key={reminder.id} className="ov-item">
                <div className="ov-item-text">
                  <p className="ov-item-title">{reminderLabel(reminder)}</p>
                  {reminder.nextFireAt && <p className="ov-note">{formatClock(reminder.nextFireAt)}</p>}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={snooze.isPending}
                  onClick={() =>
                    snooze.mutate({
                      id: reminder.id,
                      revision: reminder.revision,
                      until: snoozeTargetISO("1h", reminder.nextFireAt),
                    })
                  }
                >
                  +1时
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}

      {upcoming.length > 0 && (
        <>
          <p className="ov-section">
            <Repeat size={13} />
            即将到期
          </p>
          <ul className="ov-list" aria-label="即将到期的周期任务">
            {upcoming.map((task) => {
              const days = task.dueAt ? upcomingDays(task.dueAt) : 1;
              const dateLabel = task.dueAt
                ? new Date(task.dueAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })
                : "";
              return (
                <li key={task.id} className="ov-item">
                  <div className="ov-item-text">
                    <p className="ov-item-title">{task.title}</p>
                    <p className="ov-note">
                      {[dateLabel, task.recurrence ? formatRecurrence(task.recurrence) : "", task.amount ?? ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Badge tone={days <= 2 ? "warning" : "neutral"}>{days === 1 ? "明天" : `${days} 天`}</Badge>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {more > 0 && (
        <div className="ov-card-foot">
          <span>还有 {more} 项</span>
        </div>
      )}
    </>
  );
}
