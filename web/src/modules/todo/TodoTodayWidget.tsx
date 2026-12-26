import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, Repeat } from "lucide-react";
import { toast } from "sonner";
import type { Widget } from "../../shared/schema";
import { Badge } from "../../components/ui/Badge";
import { Button, ButtonLink } from "../../components/ui/Button";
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
  reminderLabel,
  snoozeTargetISO,
  type WidgetCompletedEntry,
} from "./taskActions";
import { TaskCheck } from "./TaskCheck";
import type { TodoToday } from "./schema";
import { APIError } from "../../shared/api";

type Item = TodoToday["items"][number];
const DAY = 86_400_000;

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
  return Math.round((targetDay - todayDay) / DAY);
}

export default function TodoTodayWidget({ widget }: { widget: Widget }) {
  const today = useTodoToday(widget);
  const client = useQueryClient();
  // Completed occurrences stay visible (struck through) until leaving the page so a misclick can be undone.
  const [recent, setDone] = useState<WidgetCompletedEntry[]>([]);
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
    onSuccess: () => {
      toast.success("提醒已推迟 1 小时");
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
  const reminders = data.reminders;
  const upcoming = data.upcomingRecurring;
  const completedToday = data.completedToday;
  if (open.length === 0 && done.length === 0 && reminders.length === 0 && upcoming.length === 0 && completedToday === 0) {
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
                    {(due || item.recurrence) && (
                      <p className="ov-note">
                        {due && <Badge tone={due.tone}>{due.text}</Badge>}
                        {item.recurrence && <Badge tone="neutral">{formatRecurrence(item.recurrence)}</Badge>}
                      </p>
                    )}
                  </div>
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
                  <p className="ov-note">{entry.completionRevision ? "已完成本次 · 点击撤销" : "已完成"}</p>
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

      {reminders.length > 0 && (
        <>
          <p className="ov-section">
            <Bell size={13} />
            今日提醒
          </p>
          <ul className="ov-list" aria-label="今日提醒">
            {reminders.slice(0, 5).map((reminder) => (
              <li key={reminder.id} className="ov-item">
                <div className="ov-item-text">
                  <p className="ov-item-title">{reminderLabel(reminder)}</p>
                  {reminder.nextFireAt && (
                    <p className="ov-note">{formatClock(reminder.nextFireAt)}</p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={snooze.isPending}
                  onClick={() => snooze.mutate({ id: reminder.id, revision: reminder.revision, until: snoozeTargetISO("1h") })}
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
              const days = task.dueAt ? upcomingDays(task.dueAt) : 0;
              const dateLabel = task.dueAt ? new Date(task.dueAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "";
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
                  <Badge tone={days <= 2 ? "warning" : "neutral"}>{days <= 0 ? "今天" : `${days} 天`}</Badge>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {more > 0 && (
        <div className="ov-card-foot">
          <span>还有 {more} 项未显示</span>
          <ButtonLink size="sm" variant="secondary" to="/todo">
            查看全部
          </ButtonLink>
        </div>
      )}
    </>
  );
}
