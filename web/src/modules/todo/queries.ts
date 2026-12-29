import { liveQuery, useCursorPages } from "../../shared/liveQueries";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiValidated } from "../../shared/api";
import type { Widget } from "../../shared/schema";
import { moduleQueryKey } from "../../shared/queryKeys";
import { widgetSeed } from "../../shared/dashboard";
import {
  completionsResponseSchema,
  reminderSchema,
  remindersResponseSchema,
  taskCompleteSchema,
  taskCountsSchema,
  taskSchema,
  tasksResponseSchema,
  todoTodaySchema,
  wallosImportSchema,
  type Recurrence,
  type TaskPriority,
} from "./schema";

const todoKey = (...parts: readonly unknown[]) => moduleQueryKey("todo", ...parts);

type TaskFilters = { view: string; priority: "" | TaskPriority; category: string };

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function taskSearch(filters: TaskFilters) {
  const params = new URLSearchParams({ limit: "50", tz: browserTimeZone() });
  if (filters.view !== "all") params.set("view", filters.view);
  if (filters.priority) params.set("priority", filters.priority);
  if (filters.category.trim()) params.set("category", filters.category.trim());
  return params;
}

export function useTasks(filters: TaskFilters, enabled = true) {
  return useCursorPages({
    queryKey: todoKey("tasks", filters),
    enabled,
    fetchPage: async (pageParam) => {
      const params = taskSearch(filters);
      if (pageParam) params.set("cursor", pageParam);
      return apiValidated(`/api/modules/todo/tasks?${params}`, tasksResponseSchema);
    },
    ...liveQuery("todo.task"),
  });
}

export function useTaskCounts(filters: Omit<TaskFilters, "view">) {
  const params = taskSearch({ ...filters, view: "all" });
  params.delete("limit");
  return useQuery({
    queryKey: todoKey("counts", filters, browserTimeZone()),
    queryFn: () => apiValidated(`/api/modules/todo/tasks/counts?${params}`, taskCountsSchema),
    ...liveQuery("todo.task"),
  });
}

export type ReminderCreateInput = {
  taskId?: string;
  title?: string;
  kind: "relative" | "absolute";
  at?: string;
  offsetMinutes?: number;
  repeatMinutes?: number;
};

export type TaskCreateInput = {
  title: string;
  description: string;
  dueAt: string | null;
  priority: TaskPriority;
  category: string;
  amount?: string;
  recurrence?: Recurrence | null;
  reminders?: ReminderCreateInput[];
  idempotencyKey: string;
};

export function createTask({ idempotencyKey, amount, recurrence, reminders, ...base }: TaskCreateInput) {
  const body: Record<string, unknown> = { ...base };
  if (amount?.trim()) body.amount = amount.trim();
  if (recurrence) body.recurrence = recurrence;
  if (reminders && reminders.length > 0) body.reminders = reminders;
  return apiValidated("/api/modules/todo/tasks", taskSchema, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  });
}

export type TaskUpdateInput = {
  id: string;
  title?: string;
  description?: string;
  dueAt?: string | null;
  clearDueAt?: boolean;
  completed?: boolean;
  priority?: TaskPriority;
  category?: string;
  clearCategory?: boolean;
  amount?: string;
  clearAmount?: boolean;
  recurrence?: Recurrence;
  clearRecurrence?: boolean;
  revision?: number;
};

export function updateTask({ id, ...input }: TaskUpdateInput) {
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}`, taskSchema, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function completeTask({
  id,
  revision,
  note,
  amount,
}: {
  id: string;
  revision?: number;
  note?: string;
  amount?: string;
}) {
  const body: Record<string, unknown> = {};
  if (revision !== undefined) body.revision = revision;
  if (note?.trim()) body.note = note.trim();
  if (amount?.trim()) body.amount = amount.trim();
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}/complete`, taskCompleteSchema, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function undoTaskCompletion({
  id,
  revision,
  completionRevision,
}: {
  id: string;
  revision: number;
  completionRevision: number;
}) {
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}/undo`, taskSchema, {
    method: "POST",
    body: JSON.stringify({ revision, completionRevision }),
  });
}

export function pauseTask({ id, revision }: { id: string; revision: number }) {
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}/pause`, taskSchema, {
    method: "POST",
    body: JSON.stringify({ revision }),
  });
}

export function resumeTask({ id, revision }: { id: string; revision: number }) {
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}/resume`, taskSchema, {
    method: "POST",
    body: JSON.stringify({ revision }),
  });
}

export function useTaskCompletions(taskId: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: todoKey("completions", taskId),
    enabled: enabled && Boolean(taskId),
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "20" });
      if (pageParam) params.set("cursor", pageParam);
      return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(taskId)}/completions?${params}`, completionsResponseSchema);
    },
    getNextPageParam: (page) => page.nextCursor,
  });
}

export function loadTaskForEdit(id: string) {
  return apiValidated(`/api/modules/todo/tasks/${encodeURIComponent(id)}`, taskSchema);
}

export function deleteTask({ id, revision }: { id: string; revision: number }) {
  return api(`/api/modules/todo/tasks/${encodeURIComponent(id)}?revision=${revision}`, { method: "DELETE" });
}

export type ReminderScope = "all" | "standalone" | "pending";

export function useReminders(
  { taskId = "", scope = "all", limit = 100 }: { taskId?: string; scope?: ReminderScope; limit?: number } = {},
  enabled = true,
) {
  return useCursorPages({
    queryKey: todoKey("reminders", taskId, scope, limit),
    enabled,
    fetchPage: (cursor) => {
      const params = new URLSearchParams({ limit: String(limit), scope });
      if (taskId) params.set("taskId", taskId);
      if (cursor) params.set("cursor", cursor);
      return apiValidated(`/api/modules/todo/reminders?${params}`, remindersResponseSchema);
    },
    ...liveQuery("todo.task"), refetchInterval: 60_000,
  });
}

export function createReminder(input: ReminderCreateInput) {
  return apiValidated("/api/modules/todo/reminders", reminderSchema, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateReminder({ id, revision, ...input }: ReminderCreateInput & { id: string; revision: number }) {
  return apiValidated(`/api/modules/todo/reminders/${encodeURIComponent(id)}`, reminderSchema, {
    method: "PUT",
    body: JSON.stringify({ ...input, revision }),
  });
}

export function snoozeReminder({ id, revision, until }: { id: string; revision: number; until: string }) {
  return apiValidated(`/api/modules/todo/reminders/${encodeURIComponent(id)}/snooze`, reminderSchema, {
    method: "POST",
    body: JSON.stringify({ revision, until }),
  });
}

export function deleteReminder({ id, revision }: { id: string; revision: number }) {
  return api(`/api/modules/todo/reminders/${encodeURIComponent(id)}?revision=${revision}`, { method: "DELETE" });
}

export type WallosImportInput = {
  baseUrl?: string;
  timeZone: string;
  dueHour: number;
  offsetMinutes?: number;
  subscriptions: unknown[];
};

export function importWallos(input: WallosImportInput) {
  return apiValidated("/api/modules/todo/wallos/import", wallosImportSchema, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Overview card: due-today and overdue tasks, today's pending reminders, and upcoming recurring tasks. */
export function useTodoToday(widget: Widget) {
  const tz = browserTimeZone();
  const seed = widgetSeed(widget, todoTodaySchema);
  return useQuery({
    queryKey: todoKey("widget", widget.id, tz),
    ...(seed.initialData?.timeZone === tz ? seed : {}),
    queryFn: () => apiValidated(`${widget.dataRoute}?tz=${encodeURIComponent(tz)}`, todoTodaySchema),
    ...liveQuery("todo.task"), refetchInterval: 120_000,
  });
}

export function useRefreshTodo() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: todoKey() });
}

/** Today section of the todo page: the same agenda as the overview card. */
export function useTodoAgenda() {
  const tz = browserTimeZone();
  return useQuery({
    queryKey: todoKey("agenda", tz),
    queryFn: () => apiValidated(`/api/modules/todo/widget/today?tz=${encodeURIComponent(tz)}`, todoTodaySchema),
    ...liveQuery("todo.task"),
  });
}
