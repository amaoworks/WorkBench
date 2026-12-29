import type { Recurrence, Reminder, Task, TaskPriority, TodoToday } from "./schema";
import type { ReminderCreateInput, TaskCreateInput, TaskUpdateInput } from "./queries";

export type TaskDraft = {
  title: string;
  description: string;
  dueAt: string | null;
  priority: TaskPriority;
  category: string;
  amount: string;
  recurrence: Recurrence | null;
};
export type TaskDraftField = keyof TaskDraft;
export const TASK_DRAFT_FIELDS: readonly TaskDraftField[] = [
  "title",
  "description",
  "dueAt",
  "priority",
  "category",
  "amount",
  "recurrence",
];

export const emptyTaskDraft = (): TaskDraft => ({
  title: "",
  description: "",
  dueAt: null,
  priority: "none",
  category: "",
  amount: "",
  recurrence: null,
});

const utf8 = new TextEncoder();

export function quickTaskErrors(draft: TaskDraft, repeat: string, reminder: string) {
  const title = utf8.encode(draft.title.trim()).length > 300 ? "标题不能超过 300 字节" : undefined;
  const description = utf8.encode(draft.description).length > 10000 ? "备注不能超过 10000 字节" : undefined;
  const dueAt = !draft.dueAt && (repeat !== "none" || reminder !== "none")
    ? reminder !== "none" ? "设置提醒须选择截止时间" : "设置重复须选择截止时间"
    : undefined;
  return { title, description, dueAt, invalid: Boolean(title || description || dueAt) };
}

export function taskDraft(task: Task): TaskDraft {
  return {
    title: task.title,
    description: task.description,
    dueAt: task.dueAt ? new Date(task.dueAt).toISOString() : null,
    priority: task.priority,
    category: task.category ?? "",
    amount: task.amount ?? "",
    recurrence: task.recurrence ? { ...task.recurrence } : null,
  };
}

export function recurrenceEqual(a: Recurrence | null, b: Recurrence | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.mode === b.mode &&
    a.unit === b.unit &&
    a.every === b.every &&
    a.timeZone === b.timeZone &&
    a.anchorDay === b.anchorDay
  );
}

function fieldEqual<K extends TaskDraftField>(field: K, a: TaskDraft[K], b: TaskDraft[K]): boolean {
  if (field === "recurrence") {
    return recurrenceEqual(a as Recurrence | null, b as Recurrence | null);
  }
  return a === b;
}

/** Retain the decoded request, not just its key, when a create response is lost. */
export function prepareTaskCreate(
  previous: TaskCreateInput | null,
  draft: TaskDraft,
  reminders: ReminderCreateInput[] = [],
  newKey: () => string = () => crypto.randomUUID(),
): TaskCreateInput {
  const sameDraft =
    previous !== null &&
    TASK_DRAFT_FIELDS.every((field) => {
      const prevValue = field === "amount" ? (previous.amount ?? "") : field === "recurrence" ? (previous.recurrence ?? null) : previous[field];
      return fieldEqual(field, prevValue as TaskDraft[typeof field], draft[field]);
    }) &&
    JSON.stringify(previous.reminders ?? []) === JSON.stringify(reminders);
  if (sameDraft && previous) return previous;
  return {
    title: draft.title,
    description: draft.description,
    dueAt: draft.dueAt,
    priority: draft.priority,
    category: draft.category,
    amount: draft.amount,
    recurrence: draft.recurrence,
    reminders: reminders.length > 0 ? reminders : undefined,
    idempotencyKey: newKey(),
  };
}

export function taskEditInput(task: Task, draft: TaskDraft): TaskUpdateInput {
  const original = taskDraft(task);
  const input: TaskUpdateInput = {
    id: task.id,
    title: draft.title,
    description: draft.description,
    dueAt: draft.dueAt,
    clearDueAt: draft.dueAt === null,
    priority: draft.priority,
    category: draft.category,
    clearCategory: draft.category.trim() === "" && original.category !== "",
    revision: task.revision,
  };
  if (draft.amount !== original.amount) {
    if (draft.amount.trim() === "") input.clearAmount = true;
    else input.amount = draft.amount.trim();
  }
  if (!recurrenceEqual(draft.recurrence, original.recurrence)) {
    if (draft.recurrence === null) input.clearRecurrence = true;
    else input.recurrence = draft.recurrence;
  }
  return input;
}

/** Only unchanged local fields adopt remote changes; overlapping edits require an explicit choice. */
export function mergeTaskDraft(base: Task, draft: TaskDraft, latest: Task) {
  const original = taskDraft(base);
  const remote = taskDraft(latest);
  const merged = { ...draft };
  const conflicts: TaskDraftField[] = [];
  for (const field of TASK_DRAFT_FIELDS) {
    if (fieldEqual(field, draft[field], original[field])) {
      Object.assign(merged, { [field]: remote[field] });
    } else if (!fieldEqual(field, remote[field], original[field]) && !fieldEqual(field, draft[field], remote[field])) {
      conflicts.push(field);
    }
  }
  return { draft: merged, conflicts };
}

const UNIT_LABELS: Record<Recurrence["unit"], string> = {
  day: "天",
  week: "周",
  month: "月",
  year: "年",
};

export function formatRecurrence(rule: Recurrence): string {
  const interval = rule.every === 1 ? `每${UNIT_LABELS[rule.unit]}` : `每 ${rule.every} ${UNIT_LABELS[rule.unit]}`;
  return rule.mode === "after_completion" ? `${interval} · 完成后` : interval;
}

export function formatOffsetMinutes(minutes: number): string {
  const abs = Math.abs(minutes);
  if (abs === 0) return "到期时";
  if (abs % 1440 === 0) return `提前 ${abs / 1440} 天`;
  if (abs % 60 === 0) return `提前 ${abs / 60} 小时`;
  return `提前 ${abs} 分钟`;
}

export function formatRepeatMinutes(minutes: number): string {
  if (minutes % 10080 === 0) {
    const weeks = minutes / 10080;
    return weeks === 1 ? "每周重复" : `每 ${weeks} 周重复`;
  }
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? "每天重复" : `每 ${days} 天重复`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "每小时重复" : `每 ${hours} 小时重复`;
  }
  return `每 ${minutes} 分钟重复`;
}

export function reminderLabel(reminder: Reminder): string {
  return reminder.title || reminder.taskTitle || "提醒";
}

const DAY_MS = 86_400_000;

export function snoozeTargetISO(
  preset: "15m" | "1h" | "tomorrow",
  currentFireAt?: string | null,
  now: Date = new Date(),
): string {
  const parsed = currentFireAt ? Date.parse(currentFireAt) : Number.NaN;
  const baseMs = Number.isFinite(parsed) ? Math.max(now.getTime(), parsed) : now.getTime();
  if (preset === "15m") return new Date(baseMs + 15 * 60_000).toISOString();
  if (preset === "1h") return new Date(baseMs + 60 * 60_000).toISOString();
  const base = new Date(baseMs);
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 9, 0, 0, 0);
  return next.toISOString();
}

export function formatSnoozeTime(iso: string, now: Date = new Date()): string {
  const target = new Date(iso);
  if (!Number.isFinite(target.getTime())) return "";
  const clock = `${String(target.getHours()).padStart(2, "0")}:${String(target.getMinutes()).padStart(2, "0")}`;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const diffDays = Math.round((targetStart - todayStart) / DAY_MS);
  if (diffDays === 0) return clock;
  if (diffDays === 1) return `明天 ${clock}`;
  if (target.getFullYear() === now.getFullYear()) {
    return `${target.getMonth() + 1}/${target.getDate()} ${clock}`;
  }
  return `${target.getFullYear()}/${target.getMonth() + 1}/${target.getDate()} ${clock}`;
}

export function tomorrowSnoozeLabel(currentFireAt?: string | null, now: Date = new Date()): string {
  return formatSnoozeTime(snoozeTargetISO("tomorrow", currentFireAt, now), now);
}

type TodayItem = TodoToday["items"][number];
export type WidgetCompletedEntry = {
  key: string;
  item: TodayItem;
  task: Task;
  completionRevision?: number;
};

export function applyWidgetCompletion(
  current: WidgetCompletedEntry[],
  item: TodayItem,
  task: Task,
  completed: boolean,
  completionRevision?: number,
): WidgetCompletedEntry[] {
  const key = completionRevision ? `${item.id}:${completionRevision}` : item.id;
  const remaining = current.filter((entry) => entry.key !== key && (completionRevision ? true : entry.item.id !== item.id));
  return completed ? [...remaining, { key, item: { ...item, ...task, dueAt: item.dueAt }, task, completionRevision }] : remaining;
}
