import { useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Bell, Clock, Pause, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  browserTimeZone,
  createReminder,
  deleteReminder,
  loadTaskForEdit,
  pauseTask,
  resumeTask,
  snoozeReminder,
  undoTaskCompletion,
  useRefreshTodo,
  useReminders,
  useTaskCompletions,
  type ReminderCreateInput,
  type TaskUpdateInput,
} from "./queries";
import {
  formatOffsetMinutes,
  formatRecurrence,
  formatRepeatMinutes,
  formatSnoozeTime,
  mergeTaskDraft,
  snoozeTargetISO,
  taskDraft,
  taskEditInput,
  type TaskDraft,
  type TaskDraftField,
} from "./taskActions";
import type { Recurrence, Reminder, Task, TaskPriority } from "./schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Sheet } from "../../components/ui/Sheet";
import { Skeleton } from "../../components/ui/States";
import { Tabs } from "../../components/ui/Tabs";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { TodoDeadline } from "./TodoDeadline";
import { ReminderPagination } from "./ReminderPagination";
import { APIError } from "../../shared/api";
import { formatDateTime } from "../../shared/format";

const PRIORITIES: readonly { value: TaskPriority; label: string }[] = [
  { value: "none", label: "无优先级" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

const REPEAT_MODES = [
  { value: "none", label: "不重复" },
  { value: "fixed", label: "固定日期" },
  { value: "after_completion", label: "完成后间隔" },
] as const;

const REPEAT_UNITS = [
  { value: "day", label: "天" },
  { value: "week", label: "周" },
  { value: "month", label: "月" },
  { value: "year", label: "年" },
] as const;

const OFFSET_PRESETS = [
  { value: "0", label: "到期时" },
  { value: "-15", label: "提前 15 分钟" },
  { value: "-60", label: "提前 1 小时" },
  { value: "-1440", label: "提前 1 天" },
  { value: "-4320", label: "提前 3 天" },
  { value: "-10080", label: "提前 7 天" },
  { value: "custom", label: "自定义" },
] as const;

const REPEAT_MINUTES_PRESETS = [
  { value: "0", label: "单次" },
  { value: "60", label: "每小时" },
  { value: "1440", label: "每天" },
  { value: "10080", label: "每周" },
  { value: "custom", label: "自定义" },
] as const;

const DRAFT_LABELS: Record<TaskDraftField, string> = {
  title: "标题",
  description: "备注",
  dueAt: "截止时间",
  priority: "优先级",
  category: "分类",
  amount: "金额",
  recurrence: "重复规则",
};

const utf8 = new TextEncoder();
const limitRunes = (value: string, max: number) => Array.from(value).slice(0, max).join("");

function validateDraft(draft: TaskDraft) {
  const title = utf8.encode(draft.title.trim()).length > 300 ? "标题不能超过 300 字节" : undefined;
  const description = utf8.encode(draft.description).length > 10000 ? "备注不能超过 10000 字节" : undefined;
  const amount = Array.from(draft.amount.trim()).length > 40 ? "金额不能超过 40 个字符" : undefined;
  const recurrence =
    draft.recurrence && !draft.dueAt
      ? "重复待办须设置截止时间"
      : draft.recurrence && (draft.recurrence.every < 1 || draft.recurrence.every > 10000)
        ? "重复间隔须为 1–10000"
        : undefined;
  return { title, description, amount, recurrence, invalid: Boolean(title || description || amount || recurrence) };
}

function draftValueLabel(field: TaskDraftField, draft: TaskDraft) {
  if (field === "priority") return PRIORITIES.find((item) => item.value === draft.priority)?.label;
  if (field === "dueAt" && draft.dueAt) return formatDateTime(draft.dueAt, { seconds: false });
  if (field === "recurrence") return draft.recurrence ? formatRecurrence(draft.recurrence) : "不重复";
  return String(draft[field] || "（空）");
}

type DialogTab = "basic" | "reminders" | "completions";
const FORM_ID = "todo-edit-form";

export function EditTaskDialog({
  mode,
  task,
  pending,
  onClose,
  onCloseAutoFocus,
  onSave,
}: {
  mode: "inline" | "sheet" | "hidden";
  task: Task;
  pending: boolean;
  onClose: () => void;
  onCloseAutoFocus: () => void;
  onSave: (input: TaskUpdateInput) => Promise<void>;
}) {
  const [tab, setTab] = useState<DialogTab>("basic");
  const [base, setBase] = useState(task);
  const [draft, setDraft] = useState(() => taskDraft(task));
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft>({
    kind: task.dueAt ? "relative" : "absolute", offsetPreset: "-60", customOffset: 30, at: "",
    repeatPreset: "0", customRepeat: 120, title: "",
  });
  const [needsLatest, setNeedsLatest] = useState(false);
  const [conflicts, setConflicts] = useState<TaskDraftField[]>([]);
  const latest = useMutation({ mutationFn: loadTaskForEdit, retry: false });
  const refresh = useRefreshTodo();

  const togglePause = useMutation({
    mutationFn: () =>
      base.pausedAt
        ? resumeTask({ id: base.id, revision: base.revision })
        : pauseTask({ id: base.id, revision: base.revision }),
    onSuccess: (updated) => {
      setBase(updated);
      refresh();
      toast.success(updated.pausedAt ? "周期已暂停" : "周期已恢复");
    },
    onError: (error) => toast.error(error.message),
  });

  const remote = taskDraft(base);
  const errors = validateDraft(draft);
  const blocked = pending || latest.isPending || togglePause.isPending;

  function changeDraft<K extends TaskDraftField>(field: K, value: TaskDraft[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function changeRepeatMode(mode: "none" | "fixed" | "after_completion") {
    if (mode === "none") {
      changeDraft("recurrence", null);
      return;
    }
    const existing = draft.recurrence;
    const dueDate = draft.dueAt ? new Date(draft.dueAt) : new Date();
    const nextRule: Recurrence = {
      mode,
      unit: existing?.unit ?? "month",
      every: existing?.every ?? 1,
      timeZone: existing?.timeZone || browserTimeZone(),
      ...(mode === "fixed" ? { anchorDay: existing?.anchorDay ?? dueDate.getDate() } : {}),
    };
    changeDraft("recurrence", nextRule);
  }

  function patchRecurrence(patch: Partial<Recurrence>) {
    if (!draft.recurrence) return;
    changeDraft("recurrence", { ...draft.recurrence, ...patch });
  }

  async function readLatest() {
    try {
      const fresh = await latest.mutateAsync(base.id);
      const merged = mergeTaskDraft(base, draft, fresh);
      setBase(fresh);
      setDraft(merged.draft);
      setConflicts(merged.conflicts);
      setNeedsLatest(false);
    } catch {
      // Keep local draft when reload fails.
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (errors.invalid || !draft.title.trim() || blocked || needsLatest || conflicts.length > 0) return;
    try {
      await onSave(taskEditInput(base, draft));
    } catch (error) {
      if (error instanceof APIError && error.status === 409) {
        setNeedsLatest(true);
        latest.reset();
      }
    }
  }

  const footer =
    tab === "basic" ? (
      <>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button
          type="submit"
          form={FORM_ID}
          size="sm"
          disabled={errors.invalid || blocked || needsLatest || conflicts.length > 0 || !draft.title.trim()}
        >
          {pending ? "保存中…" : "保存"}
        </Button>
      </>
    ) : undefined;

  const headerExtra = base.recurrence && (
    <Button type="button" size="sm" variant="secondary" disabled={blocked} onClick={() => togglePause.mutate()}>
      {base.pausedAt ? <Play size={13} /> : <Pause size={13} />}
      {base.pausedAt ? "恢复周期" : "暂停周期"}
    </Button>
  );

  const content = (
    <>
      <Tabs
        variant="underline"
        label="详情分区"
        value={tab}
        onChange={setTab}
        items={[
          { id: "basic", label: "基本信息" },
          { id: "reminders", label: "提醒" },
          { id: "completions", label: "完成记录" },
        ]}
      />

      {tab === "basic" && (
        <form id={FORM_ID} className="mt-4 space-y-3.5" onSubmit={submit}>
          {needsLatest && (
            <Notice
              tone="warning"
              title="待办已在其他设备更新"
              action={
                <Button type="button" size="sm" variant="secondary" disabled={blocked} onClick={readLatest}>
                  {latest.isPending ? "读取中…" : "读取最新"}
                </Button>
              }
            />
          )}
          {latest.isError && (
            <Notice tone="danger" title="读取失败">
              {latest.error.message}
            </Notice>
          )}
          {latest.isSuccess && !needsLatest && (
            <Notice tone={conflicts.length ? "warning" : "info"} title={conflicts.length ? "存在冲突字段" : "最新内容已合并"} />
          )}
          <fieldset disabled={blocked} className="min-w-0 space-y-3.5">
            <Field label="标题" error={errors.title}>
              <input
                className="ui-input"
                value={draft.title}
                onChange={(event) => changeDraft("title", event.target.value)}
                autoFocus
              />
            </Field>
            <Field label="备注" error={errors.description}>
              <textarea
                className="ui-input min-h-20 resize-y"
                value={draft.description}
                onChange={(event) => changeDraft("description", event.target.value)}
              />
            </Field>
            <div className="field-pair">
              <Field label="截止时间">
                <TodoDeadline
                  value={draft.dueAt ?? ""}
                  onChange={(value) => changeDraft("dueAt", value ? new Date(value).toISOString() : null)}
                />
              </Field>
              <Field label="金额" error={errors.amount}>
                <input
                  className="ui-input"
                  value={draft.amount}
                  onChange={(event) => changeDraft("amount", limitRunes(event.target.value, 40))}
                  placeholder="CNY 68.00"
                />
              </Field>
            </div>
            <div className="field-pair">
              <Field label="优先级">
                <Select
                  value={draft.priority}
                  onValueChange={(value) => changeDraft("priority", value as TaskPriority)}
                  options={PRIORITIES}
                />
              </Field>
              <Field label="分类">
                <input
                  className="ui-input"
                  value={draft.category}
                  onChange={(event) => changeDraft("category", limitRunes(event.target.value, 40))}
                />
              </Field>
            </div>

            <div className="space-y-3 border-t border-[var(--hair)] pt-3">
              <Field label="重复" error={errors.recurrence}>
                <Select
                  value={draft.recurrence?.mode ?? "none"}
                  onValueChange={(value) => changeRepeatMode(value as "none" | "fixed" | "after_completion")}
                  options={REPEAT_MODES}
                />
              </Field>
              {draft.recurrence && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="间隔">
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      className="ui-input"
                      value={draft.recurrence.every}
                      onChange={(event) => patchRecurrence({ every: Math.max(1, event.target.valueAsNumber || 1) })}
                    />
                  </Field>
                  <Field label="单位">
                    <Select
                      value={draft.recurrence.unit}
                      onValueChange={(value) => patchRecurrence({ unit: value as Recurrence["unit"] })}
                      options={REPEAT_UNITS}
                    />
                  </Field>
                  {draft.recurrence.mode === "fixed" && (draft.recurrence.unit === "month" || draft.recurrence.unit === "year") && (
                    <Field label="基准日">
                      <input
                        type="number"
                        min={1}
                        max={31}
                        className="ui-input"
                        value={draft.recurrence.anchorDay ?? 1}
                        onChange={(event) =>
                          patchRecurrence({ anchorDay: Math.min(31, Math.max(1, event.target.valueAsNumber || 1)) })
                        }
                      />
                    </Field>
                  )}
                  <Field label="时区">
                    <input
                      className="ui-input"
                      value={draft.recurrence.timeZone}
                      onChange={(event) => patchRecurrence({ timeZone: event.target.value.trim() })}
                      placeholder="Asia/Shanghai"
                    />
                  </Field>
                </div>
              )}
            </div>

            {conflicts.map((field) => (
              <fieldset key={field} className="min-w-0 space-y-2 border-t border-[var(--border)] pt-2">
                <legend className="text-[13px] font-semibold">{DRAFT_LABELS[field]}冲突</legend>
                <p className="whitespace-pre-wrap break-words text-[13px]">草稿：{draftValueLabel(field, draft)}</p>
                <p className="whitespace-pre-wrap break-words text-[13px]">最新：{draftValueLabel(field, remote)}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setConflicts((current) => current.filter((key) => key !== field))}
                  >
                    保留草稿
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      changeDraft(field, remote[field]);
                      setConflicts((current) => current.filter((key) => key !== field));
                    }}
                  >
                    使用最新
                  </Button>
                </div>
              </fieldset>
            ))}
          </fieldset>
        </form>
      )}

      {tab === "reminders" && (
        <TaskRemindersTab
          task={base}
          draft={reminderDraft}
          onChange={(patch) => setReminderDraft((current) => ({ ...current, ...patch }))}
        />
      )}
      {tab === "completions" && (
        <TaskCompletionsTab
          task={base}
          onUndone={(restored) => {
            setBase(restored);
            setDraft(taskDraft(restored));
          }}
        />
      )}
    </>
  );

  // Only the AI dialog should own focus when the workspace shrinks to mobile.
  if (mode === "hidden") return null;
  if (mode === "inline") {
    return (
      <section
        aria-label="待办详情"
        tabIndex={-1}
        className="ui-sheet todo-inline-detail"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="ui-sheet-header">
          <Button size="sm" variant="ghost" onClick={onClose}><ArrowLeft size={14} />返回列表</Button>
          <h2 className="ui-sheet-title">待办详情</h2>
          {headerExtra}
        </div>
        <div className="ui-sheet-body">{content}</div>
        {footer && <div className="ui-sheet-footer">{footer}</div>}
      </section>
    );
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="待办详情"
      description="编辑待办、提醒与完成记录"
      headerExtra={headerExtra}
      footer={footer}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onCloseAutoFocus();
      }}
    >
      {content}
    </Sheet>
  );
}

type ReminderDraft = {
  kind: "relative" | "absolute";
  offsetPreset: string;
  customOffset: number;
  at: string;
  repeatPreset: string;
  customRepeat: number;
  title: string;
};

function TaskRemindersTab({ task, draft, onChange }: {
  task: Task;
  draft: ReminderDraft;
  onChange: (patch: Partial<ReminderDraft>) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const reminders = useReminders({ taskId: task.id, scope: "all" });
  const refresh = useRefreshTodo();
  const { kind, offsetPreset, customOffset, at, repeatPreset, customRepeat, title } = draft;

  const add = useMutation({
    mutationFn: createReminder,
    onSuccess: () => {
      onChange({ title: "", at: "" });
      refresh();
      toast.success("提醒已添加");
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
    description: (item) =>
      `确定删除“${item.title || (item.kind === "relative" ? formatOffsetMinutes(item.offsetMinutes ?? 0) : "此提醒")}”吗？`,
    onConfirm: async (item) => {
      await remove.mutateAsync({ id: item.id, revision: item.revision });
    },
    fallbackFocus: () => container.current,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const repeatMinutes =
      repeatPreset === "0" ? undefined : repeatPreset === "custom" ? Math.max(1, customRepeat) : Number(repeatPreset);
    const input: ReminderCreateInput = {
      taskId: task.id,
      kind,
      title: title.trim() || undefined,
      repeatMinutes,
    };
    if (kind === "relative") {
      input.offsetMinutes = offsetPreset === "custom" ? -Math.abs(customOffset) : Number(offsetPreset);
    } else {
      if (!at) return;
      input.at = new Date(at).toISOString();
    }
    add.mutate(input);
  }

  const items = reminders.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div ref={container} tabIndex={-1} className="mt-4 space-y-4">
      <form className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] p-3" onSubmit={submit}>
        <div className="field-pair">
          <Field label="触发方式">
            <Select
              value={kind}
              onValueChange={(value) => onChange({ kind: value as ReminderDraft["kind"] })}
              options={[
                { value: "relative", label: "相对截止时间" },
                { value: "absolute", label: "指定时间" },
              ]}
            />
          </Field>
          {kind === "relative" ? (
            <Field label="提前时间">
              <Select value={offsetPreset} onValueChange={(offsetPreset) => onChange({ offsetPreset })} options={OFFSET_PRESETS} />
            </Field>
          ) : (
            <Field label="提醒时间">
              <TodoDeadline label="提醒时间" value={at} onChange={(at) => onChange({ at })} />
            </Field>
          )}
        </div>
        {kind === "relative" && offsetPreset === "custom" && (
          <Field label="提前分钟数">
            <input
              type="number"
              min={0}
              max={525600}
              className="ui-input"
              value={customOffset}
              onChange={(event) => onChange({ customOffset: Math.max(0, event.target.valueAsNumber || 0) })}
            />
          </Field>
        )}
        <div className="field-pair">
          <Field label="重复">
            <Select value={repeatPreset} onValueChange={(repeatPreset) => onChange({ repeatPreset })} options={REPEAT_MINUTES_PRESETS} />
          </Field>
          <Field label="文案">
            <input
              className="ui-input"
              value={title}
              onChange={(event) => onChange({ title: event.target.value })}
              placeholder="默认待办标题"
            />
          </Field>
        </div>
        {repeatPreset === "custom" && (
          <Field label="重复间隔（分钟）">
            <input
              type="number"
              min={1}
              max={5256000}
              className="ui-input"
              value={customRepeat}
              onChange={(event) => onChange({ customRepeat: Math.max(1, event.target.valueAsNumber || 1) })}
            />
          </Field>
        )}
        <div className="flex justify-end">
          <Button size="sm" disabled={add.isPending || (kind === "absolute" && !at)}>
            <Plus size={14} />
            添加提醒
          </Button>
        </div>
      </form>

      {reminders.isPending && <Skeleton className="h-24" />}
      {reminders.isSuccess && items.length === 0 && <EmptyState title="暂无提醒" />}
      {items.length > 0 && (
        <ul className="divide-y divide-[var(--hair)] rounded-[var(--radius)] border border-[var(--border)]">
          {items.map((item) => (
            <ReminderItemRow
              key={item.id}
              item={item}
              busy={snooze.isPending || remove.isPending}
              onSnooze={(preset) =>
                snooze.mutate({ id: item.id, revision: item.revision, until: snoozeTargetISO(preset, item.nextFireAt) })
              }
              onDelete={(element) => deletion.request(item, element)}
            />
          ))}
        </ul>
      )}
      <ReminderPagination query={reminders} />
      <ConfirmDialog {...deletion.dialogProps} />
    </div>
  );
}

function ReminderItemRow({
  item,
  busy,
  onSnooze,
  onDelete,
}: {
  item: Reminder;
  busy: boolean;
  onSnooze: (preset: "15m" | "1h" | "tomorrow") => void;
  onDelete: (element: HTMLElement) => void;
}) {
  const trigger =
    item.kind === "relative"
      ? formatOffsetMinutes(item.offsetMinutes ?? 0)
      : item.at
        ? formatDateTime(item.at, { seconds: false })
        : "指定时间";
  const label = item.title || trigger;
  const label15m = formatSnoozeTime(snoozeTargetISO("15m", item.nextFireAt));
  const label1h = formatSnoozeTime(snoozeTargetISO("1h", item.nextFireAt));
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--heading)]">
          <Bell size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <span>{label}</span>
          {item.title && <Badge tone="neutral">{trigger}</Badge>}
          {item.repeatMinutes && <Badge tone="info">{formatRepeatMinutes(item.repeatMinutes)}</Badge>}
          {!item.nextFireAt && item.lastFiredAt && <Badge tone="neutral">已触发</Badge>}
        </div>
        <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
          {item.nextFireAt
            ? `下次 ${formatDateTime(item.nextFireAt, { seconds: false })}`
            : item.lastFiredAt
              ? `上次 ${formatDateTime(item.lastFiredAt, { seconds: false })}`
              : "待设截止时间"}
        </p>
      </div>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          title={`推迟至 ${label15m}`}
          aria-label={`推迟至 ${label15m}：${label}`}
          onClick={() => onSnooze("15m")}
        >
          +15分
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          title={`推迟至 ${label1h}`}
          aria-label={`推迟至 ${label1h}：${label}`}
          onClick={() => onSnooze("1h")}
        >
          +1时
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled={busy}
          aria-label={`删除提醒 ${label}`}
          onClick={(event) => onDelete(event.currentTarget)}
        >
          <Trash2 size={14} />
        </Button>
      </div>
    </li>
  );
}

function TaskCompletionsTab({ task, onUndone }: { task: Task; onUndone: (restored: Task) => void }) {
  const completions = useTaskCompletions(task.id);
  const refresh = useRefreshTodo();
  const undo = useMutation({
    mutationFn: undoTaskCompletion,
    onSuccess: (restored) => {
      onUndone(restored);
      refresh();
      toast.success("已撤销完成");
    },
    onError: (error) => toast.error(error.message),
  });

  const items = completions.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="mt-4 space-y-3">
      {completions.isPending && <Skeleton className="h-24" />}
      {completions.isError && (
        <Notice tone="danger" title="完成记录加载失败">
          {completions.error.message}
        </Notice>
      )}
      {completions.data && items.length === 0 && <EmptyState title="暂无完成记录" />}
      {items.length > 0 && (
        <ul className="divide-y divide-[var(--hair)] rounded-[var(--radius)] border border-[var(--border)]">
          {items.map((entry, index) => {
            const canUndo = Boolean(task.recurrence) && index === 0 && entry.taskRevision === task.revision;
            return (
              <li key={entry.taskRevision} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--heading)]">
                    <Clock size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                    <span>{formatDateTime(entry.completedAt, { seconds: false })}</span>
                    {entry.amount && <Badge tone="neutral">{entry.amount}</Badge>}
                  </div>
                  {(entry.scheduledDueAt || entry.note) && (
                    <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                      {[
                        entry.scheduledDueAt ? `原定 ${formatDateTime(entry.scheduledDueAt, { seconds: false })}` : "",
                        entry.note ?? "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
                {canUndo && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={undo.isPending}
                    onClick={() =>
                      undo.mutate({ id: task.id, revision: task.revision, completionRevision: entry.taskRevision })
                    }
                  >
                    <RotateCcw size={13} />
                    撤销
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {completions.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={completions.isFetchingNextPage}
            onClick={() => completions.fetchNextPage()}
          >
            {completions.isFetchingNextPage ? "加载中…" : "加载更多"}
          </Button>
        </div>
      )}
    </div>
  );
}
