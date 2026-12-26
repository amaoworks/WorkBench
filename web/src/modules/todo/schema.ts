import { z } from "zod";

export const recurrenceSchema = z.object({
  mode: z.enum(["fixed", "after_completion"]),
  unit: z.enum(["day", "week", "month", "year"]),
  every: z.number().int().positive().max(10000),
  timeZone: z.string().min(1),
  anchorDay: z.number().int().min(1).max(31).optional(),
});
export type Recurrence = z.infer<typeof recurrenceSchema>;

export const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  dueAt: z.string().optional(),
  completedAt: z.string().optional(),
  priority: z.enum(["none", "low", "medium", "high"]).default("none"),
  category: z.string().refine((value) => Array.from(value).length <= 40).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  revision: z.number().int().positive(),
  amount: z.string().refine((value) => Array.from(value).length <= 40).optional(),
  recurrence: recurrenceSchema.optional(),
  pausedAt: z.string().optional(),
});
export type Task = z.infer<typeof taskSchema>;
export type TaskPriority = Task["priority"];

export const tasksResponseSchema = z.object({
  items: z.array(taskSchema),
  nextCursor: z.string().optional(),
});

export const summarySchema = z.object({
  open: z.number(),
  overdue: z.number(),
  completed: z.number(),
});

export const taskCountsSchema = z.object({
  overdue: z.number().int().nonnegative(),
  today: z.number().int().nonnegative(),
  week: z.number().int().nonnegative(),
  later: z.number().int().nonnegative(),
  none: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  recurring: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
});
export type TaskCounts = z.infer<typeof taskCountsSchema>;

export const completionSchema = z.object({
  taskId: z.string(),
  taskRevision: z.number().int().positive(),
  completedAt: z.string(),
  scheduledDueAt: z.string().optional(),
  note: z.string().optional(),
  amount: z.string().optional(),
});
export type Completion = z.infer<typeof completionSchema>;

export const taskCompleteSchema = z.object({
  task: taskSchema,
  completion: completionSchema,
});
export type TaskComplete = z.infer<typeof taskCompleteSchema>;

export const completionsResponseSchema = z.object({
  items: z.array(completionSchema),
  nextCursor: z.string().optional(),
});

export const reminderSchema = z.object({
  id: z.string(),
  taskId: z.string().optional(),
  taskTitle: z.string().optional(),
  title: z.string().optional(),
  kind: z.enum(["relative", "absolute"]),
  at: z.string().optional(),
  offsetMinutes: z.number().int().max(0).optional(),
  repeatMinutes: z.number().int().positive().optional(),
  nextFireAt: z.string().optional(),
  lastFiredAt: z.string().optional(),
  revision: z.number().int().positive(),
});
export type Reminder = z.infer<typeof reminderSchema>;

export const remindersResponseSchema = z.object({
  items: z.array(reminderSchema),
  nextCursor: z.string().optional(),
});

export const wallosImportSchema = z.object({
  created: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type WallosImportResult = z.infer<typeof wallosImportSchema>;

// Overview card: open overdue/today tasks, today's pending reminders, and upcoming recurring tasks.
export const todoTodaySchema = z.object({
  timeZone: z.string(),
  total: z.number(),
  overdue: z.number(),
  completedToday: z.number().int().nonnegative(),
  items: z.array(taskSchema.extend({ overdue: z.boolean() })),
  reminders: z.array(reminderSchema),
  upcomingRecurring: z.array(taskSchema),
});
export type TodoToday = z.infer<typeof todoTodaySchema>;
