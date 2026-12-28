import { useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Bell, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  createReminder,
  deleteReminder,
  snoozeReminder,
  useRefreshTodo,
  useReminders,
  type ReminderScope,
} from "./queries";
import {
  formatOffsetMinutes,
  formatRepeatMinutes,
  formatSnoozeTime,
  reminderLabel,
  snoozeTargetISO,
  tomorrowSnoozeLabel,
} from "./taskActions";
import type { Reminder } from "./schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { TodoDeadline } from "./TodoDeadline";
import { cn } from "../../shared/cn";
import { formatDateTime } from "../../shared/format";

const REPEAT_PRESETS = [
  { value: "0", label: "单次" },
  { value: "60", label: "每小时" },
  { value: "1440", label: "每天" },
  { value: "10080", label: "每周" },
] as const;

const SCOPES: readonly { value: ReminderScope; label: string }[] = [
  { value: "pending", label: "待触发" },
  { value: "standalone", label: "独立提醒" },
  { value: "all", label: "全部" },
];

export function RemindersView({ now }: { now: Date }) {
  const [scope, setScope] = useState<ReminderScope>("pending");
  const [title, setTitle] = useState("");
  const [at, setAt] = useState("");
  const [repeatPreset, setRepeatPreset] = useState("0");
  const titleInput = useRef<HTMLInputElement>(null);
  const reminders = useReminders({ scope });
  const refresh = useRefreshTodo();

  const create = useMutation({
    mutationFn: createReminder,
    onSuccess: () => {
      setTitle("");
      setAt("");
      setRepeatPreset("0");
      refresh();
      toast.success("提醒已创建");
    },
    onError: (error) => toast.error(error.message),
  });

  const snooze = useMutation({
    mutationFn: snoozeReminder,
    onSuccess: (_data, variables) => {
      refresh();
      toast.success(`已推迟至 ${formatSnoozeTime(variables.until)}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: deleteReminder,
    onSuccess: () => {
      refresh();
      toast.success("提醒已删除");
    },
    onError: (error) => toast.error(error.message),
  });

  const deletion = useConfirmDelete<Reminder>({
    title: "删除提醒",
    description: (item) => `确定删除“${reminderLabel(item)}”吗？`,
    onConfirm: async (item) => {
      await remove.mutateAsync({ id: item.id, revision: item.revision });
    },
    fallbackFocus: () => titleInput.current,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !at || create.isPending) return;
    create.mutate({
      title: title.trim(),
      kind: "absolute",
      at: new Date(at).toISOString(),
      repeatMinutes: repeatPreset === "0" ? undefined : Number(repeatPreset),
    });
  }

  const items = reminders.data?.items ?? [];

  return (
    <div className="space-y-3">
      <form onSubmit={submit} className="composer">
        <div className="composer-main">
          <Bell size={15} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <input
            ref={titleInput}
            aria-label="提醒内容"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="添加独立提醒…"
            className="composer-input"
          />
          <Button size="sm" disabled={create.isPending || !title.trim() || !at}>
            <Plus size={14} />
            添加
          </Button>
        </div>
        <div className="composer-opts">
          <TodoDeadline label="提醒时间" value={at} onChange={setAt} />
          <Select
            aria-label="重复频次"
            className="composer-select"
            value={repeatPreset}
            onValueChange={setRepeatPreset}
            options={REPEAT_PRESETS}
          />
        </div>
      </form>

      <div className="chip-row" role="group" aria-label="提醒筛选">
        {SCOPES.map((item) => (
          <button
            key={item.value}
            type="button"
            className={cn("chip focus-ring", scope === item.value && "is-active")}
            aria-pressed={scope === item.value}
            onClick={() => setScope(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {reminders.isPending && (
        <div className="space-y-2">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
      )}
      {reminders.isError && (
        <Notice tone="danger" title="提醒加载失败">
          {reminders.error.message}
        </Notice>
      )}
      {reminders.data && items.length === 0 && (
        <Card>
          <EmptyState title="暂无提醒" />
        </Card>
      )}
      {items.length > 0 && (
        <Card className="overflow-hidden">
          {items.map((item) => {
            const label = reminderLabel(item);
            const overdue = Boolean(item.nextFireAt && new Date(item.nextFireAt).getTime() < now.getTime());
            const label15m = formatSnoozeTime(snoozeTargetISO("15m", item.nextFireAt, now), now);
            const label1h = formatSnoozeTime(snoozeTargetISO("1h", item.nextFireAt, now), now);
            const labelTomorrow = tomorrowSnoozeLabel(item.nextFireAt, now);
            const meta = [
              item.taskId ? "关联待办" : "独立提醒",
              item.kind === "relative" ? formatOffsetMinutes(item.offsetMinutes ?? 0) : "",
              item.repeatMinutes ? formatRepeatMinutes(item.repeatMinutes) : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <div key={item.id} className="trow task-row">
                <span className="ic-circ" aria-hidden="true">
                  <Bell size={14} />
                </span>
                <div className="nm">
                  <b>{label}</b>
                  <small>{meta}</small>
                </div>
                <div className="rt">
                  {item.nextFireAt ? (
                    <span className={cn("task-when", overdue && "is-overdue")}>
                      {formatDateTime(item.nextFireAt, { seconds: false })}
                    </span>
                  ) : (
                    <Badge tone="neutral">{item.lastFiredAt ? "已触发" : "未排期"}</Badge>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    title={`推迟至 ${label15m}`}
                    aria-label={`推迟至 ${label15m}：${label}`}
                    disabled={snooze.isPending}
                    onClick={() =>
                      snooze.mutate({ id: item.id, revision: item.revision, until: snoozeTargetISO("15m", item.nextFireAt) })
                    }
                  >
                    +15分
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    title={`推迟至 ${label1h}`}
                    aria-label={`推迟至 ${label1h}：${label}`}
                    disabled={snooze.isPending}
                    onClick={() =>
                      snooze.mutate({ id: item.id, revision: item.revision, until: snoozeTargetISO("1h", item.nextFireAt) })
                    }
                  >
                    +1时
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    title={`推迟至 ${labelTomorrow}`}
                    aria-label={`推迟至 ${labelTomorrow}：${label}`}
                    disabled={snooze.isPending}
                    onClick={() =>
                      snooze.mutate({ id: item.id, revision: item.revision, until: snoozeTargetISO("tomorrow", item.nextFireAt) })
                    }
                  >
                    {labelTomorrow}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="task-delete text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
                    aria-label={`删除 ${label}`}
                    onClick={(event) => deletion.request(item, event.currentTarget)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </div>
            );
          })}
        </Card>
      )}
      <ConfirmDialog {...deletion.dialogProps} />
    </div>
  );
}
