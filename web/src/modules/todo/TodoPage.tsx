import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Bell, ChevronDown, Pause, Play, Plus, Repeat, SlidersHorizontal, Trash2, X } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  browserTimeZone,
  completeTask,
  createTask,
  deleteTask,
  pauseTask,
  resumeTask,
  snoozeReminder,
  undoTaskCompletion,
  updateTask,
  useRefreshTodo,
  useReminders,
  useTaskCounts,
  useTasks,
  useTodoAgenda,
  type ReminderCreateInput,
  type TaskCreateInput,
} from "./queries";
import {
  emptyTaskDraft,
  formatRecurrence,
  formatSnoozeTime,
  prepareTaskCreate,
  reminderLabel,
  snoozeTargetISO,
  type TaskDraft,
  type TaskDraftField,
} from "./taskActions";
import type { Recurrence, Reminder, Task, TaskPriority } from "./schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { Tabs } from "../../components/ui/Tabs";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { TodoDeadline } from "./TodoDeadline";
import { TaskCheck } from "./TaskCheck";
import { EditTaskDialog } from "./EditTaskDialog";
import { RemindersView } from "./RemindersView";
import { cn } from "../../shared/cn";
import { APIError } from "../../shared/api";

const LEGACY_WALLOS_PREFIX = "Wallos续费提醒 - ";
const PRIORITIES: readonly { value: TaskPriority; label: string }[] = [
  { value: "none", label: "无优先级" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];
const PRIORITY_FILTERS = [{ value: "", label: "全部优先级" }, ...PRIORITIES] as const;
const PRIORITY_BADGE: Record<Exclude<TaskPriority, "none">, { label: string; tone: "solid" | "info" | "neutral" }> = {
  high: { label: "高", tone: "solid" },
  medium: { label: "中", tone: "info" },
  low: { label: "低", tone: "neutral" },
};

const QUICK_REMINDERS = [
  { value: "none", label: "不提醒" },
  { value: "0", label: "到期提醒" },
  { value: "-60", label: "提前 1 小时" },
  { value: "-1440", label: "提前 1 天" },
  { value: "-4320", label: "提前 3 天" },
] as const;

const QUICK_RECURRENCE = [
  { value: "none", label: "不重复" },
  { value: "fixed:day:1", label: "每天" },
  { value: "fixed:week:1", label: "每周" },
  { value: "fixed:month:1", label: "每月" },
  { value: "fixed:year:1", label: "每年" },
  { value: "after_completion:day:30", label: "完成后 30 天" },
  { value: "after_completion:day:60", label: "完成后 60 天" },
] as const;

type GroupId = "overdue" | "today" | "week" | "later" | "none" | "paused" | "done";
const GROUPS: { id: GroupId; title: string }[] = [
  { id: "overdue", title: "已逾期" },
  { id: "today", title: "今天" },
  { id: "week", title: "本周" },
  { id: "later", title: "以后" },
  { id: "none", title: "无截止时间" },
  { id: "paused", title: "已暂停" },
  { id: "done", title: "已完成" },
];

const limitRunes = (value: string, max: number) => Array.from(value).slice(0, max).join("");
const utf8 = new TextEncoder();

function contentErrors(draft: TaskDraft, quickRepeat: string) {
  const title = utf8.encode(draft.title.trim()).length > 300 ? "标题不能超过 300 字节" : undefined;
  const description = utf8.encode(draft.description).length > 10000 ? "备注不能超过 10000 字节" : undefined;
  const repeat = quickRepeat !== "none" && !draft.dueAt ? "设置重复须选择截止时间" : undefined;
  return { title, description, repeat, invalid: Boolean(title || description || repeat) };
}

const VIEWS = [
  { id: "all", label: "全部", groups: ["overdue", "today", "week", "later", "none", "paused", "done"] },
  { id: "overdue", label: "已逾期", groups: ["overdue"] },
  { id: "today", label: "今天", groups: ["overdue", "today"] },
  { id: "week", label: "本周", groups: ["overdue", "today", "week"] },
  { id: "later", label: "以后", groups: ["later", "none"] },
  { id: "recurring", label: "周期", groups: ["overdue", "today", "week", "later", "paused"] },
  { id: "paused", label: "已暂停", groups: ["paused"] },
  { id: "done", label: "已完成", groups: ["done"] },
  { id: "reminders", label: "提醒", groups: [] },
] as const satisfies readonly { id: string; label: string; groups: readonly GroupId[] }[];
type ViewId = (typeof VIEWS)[number]["id"];

const MOBILE_PRIMARY_VIEWS: readonly ViewId[] = ["all", "today", "week", "recurring", "reminders"];
const MOBILE_MORE_VIEWS: readonly ViewId[] = ["overdue", "later", "paused", "done"];

function useIsMobileViews() {
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const onChange = () => setMobile(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return mobile;
}

const startOfDay = (date: Date, offset = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();

function groupOf(task: Task, now: Date): GroupId {
  if (task.completedAt) return "done";
  if (task.pausedAt) return "paused";
  if (!task.dueAt) return "none";
  const due = new Date(task.dueAt).getTime();
  if (due < now.getTime()) return "overdue";
  if (due < startOfDay(now, 1)) return "today";
  const daysUntilMonday = (8 - now.getDay()) % 7 || 7;
  if (due < startOfDay(now, daysUntilMonday)) return "week";
  return "later";
}

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const shortDate = (date: Date) => `${date.getMonth() + 1}/${pad(date.getDate())}`;

function dayLabel(value: string, now: Date) {
  const date = new Date(value);
  const time = date.getTime();
  if (time >= startOfDay(now) && time < startOfDay(now, 1)) return `今天 ${clock(date)}`;
  if (time >= startOfDay(now, 1) && time < startOfDay(now, 2)) return `明天 ${clock(date)}`;
  if (time >= startOfDay(now, -1) && time < startOfDay(now)) return `昨天 ${clock(date)}`;
  return date.getFullYear() === now.getFullYear() ? shortDate(date) : `${date.getFullYear()}/${shortDate(date)}`;
}

function useCurrentTime() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const displayTitle = (task: Task) =>
  task.category === "renewal" && task.title.startsWith(LEGACY_WALLOS_PREFIX)
    ? task.title.slice(LEGACY_WALLOS_PREFIX.length)
    : task.title;

function parseQuickRecurrence(preset: string, dueAt: string | null): Recurrence | null {
  if (preset === "none" || !dueAt) return null;
  const [mode, unit, everyRaw] = preset.split(":");
  const every = Number(everyRaw);
  const date = new Date(dueAt);
  return {
    mode: mode as Recurrence["mode"],
    unit: unit as Recurrence["unit"],
    every,
    timeZone: browserTimeZone(),
    ...(mode === "fixed" ? { anchorDay: date.getDate() } : {}),
  };
}

export default function TodoPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const viewParam = params.get("view");
  const view = VIEWS.find((item) => item.id === viewParam) ?? VIEWS[0];
  const isRemindersView = view.id === "reminders";

  const [newTask, setNewTask] = useState(emptyTaskDraft);
  const [quickReminder, setQuickReminder] = useState("none");
  const [quickRepeat, setQuickRepeat] = useState("none");
  const [showOptions, setShowOptions] = useState(false);
  const createAttempt = useRef<TaskCreateInput | null>(null);

  function changeNewTask<K extends TaskDraftField>(field: K, value: TaskDraft[K]) {
    if (newTask[field] === value) return;
    createAttempt.current = null;
    setNewTask((current) => ({ ...current, [field]: value }));
  }

  const priorityFilter = (PRIORITIES.some((item) => item.value === params.get("priority")) ? params.get("priority") : "") as
    | ""
    | TaskPriority;
  const categoryFilter = params.get("category")?.trim() ?? "";
  const [categoryDraft, setCategoryDraft] = useState(categoryFilter);
  const [syncedCategory, setSyncedCategory] = useState(categoryFilter);
  if (categoryFilter !== syncedCategory) {
    setSyncedCategory(categoryFilter);
    setCategoryDraft(categoryFilter);
  }
  const titleInput = useRef<HTMLInputElement>(null);
  const editTrigger = useRef<HTMLElement | null>(null);
  const [editing, setEditing] = useState<Task | null>(null);

  const tasks = useTasks({ view: view.id, priority: priorityFilter, category: categoryFilter }, !isRemindersView);
  const taskCounts = useTaskCounts({ priority: priorityFilter, category: categoryFilter });
  const pendingReminders = useReminders({ scope: "pending", limit: 100 });
  const agenda = useTodoAgenda();
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  const refresh = useRefreshTodo();

  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (wantsNew) titleInput.current?.focus();
  }, [wantsNew, location.key]);

  const create = useMutation({
    mutationFn: createTask,
    retry: false,
    onSuccess: (_task, input) => {
      if (createAttempt.current === input) {
        createAttempt.current = null;
        setNewTask(emptyTaskDraft());
        setQuickReminder("none");
        setQuickRepeat("none");
        setShowOptions(false);
      }
      refresh();
      toast.success("待办已创建");
    },
    onError: (error) => toast.error(error.message),
  });

  const update = useMutation({
    mutationFn: updateTask,
    retry: false,
    onSuccess: refresh,
    onError: (error) => {
      if (error instanceof APIError && error.status === 409) void refresh();
      toast.error(error.message);
    },
  });

  const undo = useMutation({
    mutationFn: undoTaskCompletion,
    retry: false,
    onSuccess: () => {
      refresh();
      toast.success("已撤销完成");
    },
    onError: (error) => toast.error(error.message),
  });

  const complete = useMutation({
    mutationFn: completeTask,
    retry: false,
    onSuccess: (result) => {
      refresh();
      if (result.task.recurrence) {
        toast.success("已完成并安排下一期", {
          action: {
            label: "撤销",
            onClick: () =>
              undo.mutate({
                id: result.task.id,
                revision: result.task.revision,
                completionRevision: result.completion.taskRevision,
              }),
          },
        });
      }
    },
    onError: (error) => {
      if (error instanceof APIError && error.status === 409) void refresh();
      toast.error(error.message);
    },
  });

  const togglePause = useMutation({
    mutationFn: (task: Task) =>
      task.pausedAt ? resumeTask({ id: task.id, revision: task.revision }) : pauseTask({ id: task.id, revision: task.revision }),
    retry: false,
    onSuccess: (updated) => {
      refresh();
      toast.success(updated.pausedAt ? "周期已暂停" : "周期已恢复");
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
    mutationFn: deleteTask,
    retry: false,
    onSuccess: async () => {
      await refresh();
      toast.success("待办已删除");
    },
    onError: (error) => toast.error(error.message),
  });

  const deletion = useConfirmDelete<Task>({
    title: "删除待办",
    description: (task) => `确定删除“${displayTitle(task)}”吗？`,
    onConfirm: async (task) => {
      try {
        await remove.mutateAsync(task);
      } catch (error) {
        if (!(error instanceof APIError && (error.status === 409 || error.status === 404))) throw error;
        await refresh();
      }
    },
    fallbackFocus: () => titleInput.current,
  });

  const errors = contentErrors(newTask, quickRepeat);
  const hasQuickOptions = Boolean(
    newTask.dueAt || newTask.description || newTask.category || newTask.priority !== "none" || quickRepeat !== "none" || quickReminder !== "none",
  );
  const optionsVisible = showOptions || hasQuickOptions;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (errors.invalid || !newTask.title.trim() || create.isPending) return;
    const recurrence = parseQuickRecurrence(quickRepeat, newTask.dueAt);
    const reminders: ReminderCreateInput[] =
      newTask.dueAt && quickReminder !== "none" ? [{ kind: "relative", offsetMinutes: Number(quickReminder) }] : [];
    const draftWithRecurrence: TaskDraft = { ...newTask, recurrence };
    createAttempt.current = prepareTaskCreate(createAttempt.current, draftWithRecurrence, reminders);
    create.mutate(createAttempt.current);
  }

  function toggle(task: Task) {
    if (task.pausedAt) return;
    if (task.completedAt) {
      update.mutate({ id: task.id, completed: false, revision: task.revision });
      return;
    }
    complete.mutate({ id: task.id, revision: task.revision });
  }

  const edit = (task: Task, element: HTMLElement) => {
    editTrigger.current = element;
    setEditing(task);
  };

  const now = useCurrentTime();
  const isMobileViews = useIsMobileViews();
  const grouped = new Map<GroupId, Task[]>();
  for (const task of items) {
    const group = groupOf(task, now);
    grouped.set(group, [...(grouped.get(group) ?? []), task]);
  }

  const reminderByTask = new Map<string, Reminder[]>();
  for (const r of pendingReminders.data?.items ?? []) {
    if (!r.taskId) continue;
    reminderByTask.set(r.taskId, [...(reminderByTask.get(r.taskId) ?? []), r]);
  }

  const groups = taskCounts.data;
  const counts: Record<ViewId, number> = groups
    ? {
        all: groups.overdue + groups.today + groups.week + groups.later + groups.none + groups.paused + groups.done,
        overdue: groups.overdue,
        today: groups.overdue + groups.today,
        week: groups.overdue + groups.today + groups.week,
        later: groups.later + groups.none,
        recurring: groups.recurring,
        paused: groups.paused,
        done: groups.done,
        reminders: pendingReminders.data?.items.length ?? 0,
      }
    : { all: 0, overdue: 0, today: 0, week: 0, later: 0, recurring: 0, paused: 0, done: 0, reminders: 0 };

  const visible = GROUPS.filter((group) => (view.groups as readonly GroupId[]).includes(group.id) && grouped.get(group.id)?.length);
  const viewLink = (nextView: ViewId) => {
    const next = new URLSearchParams();
    if (nextView !== "all") next.set("view", nextView);
    if (nextView !== "reminders") {
      if (priorityFilter) next.set("priority", priorityFilter);
      if (categoryFilter) next.set("category", categoryFilter);
    }
    const query = next.toString();
    return query ? `/todo?${query}` : "/todo";
  };

  const applyFilters = (nextPriority: "" | TaskPriority, nextCategory: string) => {
    const next = new URLSearchParams(params);
    next.delete("new");
    if (nextPriority) next.set("priority", nextPriority);
    else next.delete("priority");
    if (nextCategory.trim()) next.set("category", nextCategory.trim());
    else next.delete("category");
    setParams(next);
  };

  const filtered = !!(priorityFilter || categoryFilter);
  const todayReminders = agenda.data?.reminders ?? [];
  const showTodayReminders = !isRemindersView && (view.id === "all" || view.id === "today") && todayReminders.length > 0;

  return (
    <div className="page page-constrained todo-page">
      <PageHeader
        title="待办"
        action={
          !isRemindersView ? (
            <form
              className="todo-filter"
              onSubmit={(event) => {
                event.preventDefault();
                applyFilters(priorityFilter, categoryDraft);
              }}
            >
              <Select
                aria-label="按优先级筛选"
                className="todo-filter-priority"
                value={priorityFilter}
                onValueChange={(value) => applyFilters(value as "" | TaskPriority, categoryDraft)}
                options={PRIORITY_FILTERS}
              />
              <input
                aria-label="按分类筛选"
                value={categoryDraft}
                onChange={(event) => setCategoryDraft(limitRunes(event.target.value, 40))}
                onBlur={() => {
                  if (categoryDraft.trim() !== categoryFilter) applyFilters(priorityFilter, categoryDraft);
                }}
                placeholder="分类"
                className="ui-input todo-filter-category"
              />
              {filtered && (
                <Button
                  size="icon"
                  type="button"
                  variant="ghost"
                  aria-label="清除筛选"
                  title="清除筛选"
                  onClick={() => {
                    setCategoryDraft("");
                    applyFilters("", "");
                  }}
                >
                  <X size={14} />
                </Button>
              )}
            </form>
          ) : undefined
        }
      />

      <div className="toolbar">
        {isMobileViews ? (
          <div className="todo-views-mobile">
            <Tabs
              label="待办视图"
              value={view.id}
              items={VIEWS.filter((item) => MOBILE_PRIMARY_VIEWS.includes(item.id)).map((item) => ({
                id: item.id,
                label: item.label,
                count: counts[item.id],
                to: viewLink(item.id),
              }))}
            />
            <MobileMoreViews
              activeId={view.id}
              items={VIEWS.filter((item) => MOBILE_MORE_VIEWS.includes(item.id)).map((item) => ({
                id: item.id,
                label: item.label,
                count: counts[item.id],
                to: viewLink(item.id),
              }))}
              hasOverdue={counts.overdue > 0}
            />
          </div>
        ) : (
          <Tabs
            label="待办视图"
            value={view.id}
            items={VIEWS.map((item) => ({
              id: item.id,
              label: item.label,
              count: counts[item.id],
              to: viewLink(item.id),
            }))}
          />
        )}
      </div>

      {showTodayReminders && (
        <div className="todo-reminder-strip" aria-label="今日提醒">
          {todayReminders.map((reminder) => (
            <div key={reminder.id} className="todo-reminder-pill">
              <Bell size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
              <span className="truncate font-medium text-[var(--heading)]">{reminderLabel(reminder)}</span>
              {reminder.nextFireAt && (
                <span className="shrink-0 text-[11.5px] text-[var(--muted)]">{dayLabel(reminder.nextFireAt, now)}</span>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`推迟 1 小时：${reminderLabel(reminder)}`}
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
            </div>
          ))}
        </div>
      )}

      {isRemindersView ? (
        <RemindersView now={now} />
      ) : (
        <>
          <form onSubmit={submit} className="composer task-create">
            <div className="composer-main">
              <Plus size={15} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
              <input
                ref={titleInput}
                aria-label="待办标题"
                aria-invalid={Boolean(errors.title)}
                aria-describedby={errors.title ? "new-title-error" : undefined}
                value={newTask.title}
                onChange={(event) => changeNewTask("title", event.target.value)}
                placeholder="添加待办…"
                className="composer-input"
              />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="更多选项"
                title="属性选项"
                aria-expanded={optionsVisible}
                onClick={() => setShowOptions((value) => !value)}
              >
                <SlidersHorizontal size={14} className={optionsVisible ? "text-[var(--brand)]" : "text-[var(--muted)]"} />
              </Button>
              <Button size="sm" disabled={errors.invalid || create.isPending || !newTask.title.trim()}>
                添加
              </Button>
            </div>
            {optionsVisible && (
              <div className="composer-opts">
                <TodoDeadline
                  value={newTask.dueAt ?? ""}
                  onChange={(value) => changeNewTask("dueAt", value ? new Date(value).toISOString() : null)}
                />
                <Select
                  aria-label="重复周期"
                  className="composer-select"
                  value={quickRepeat}
                  onValueChange={(value) => {
                    createAttempt.current = null;
                    setQuickRepeat(value);
                  }}
                  options={QUICK_RECURRENCE}
                />
                <Select
                  aria-label="初始提醒"
                  className="composer-select"
                  value={quickReminder}
                  onValueChange={(value) => {
                    createAttempt.current = null;
                    setQuickReminder(value);
                  }}
                  options={QUICK_REMINDERS}
                />
                <Select
                  aria-label="优先级"
                  className="composer-select"
                  value={newTask.priority}
                  onValueChange={(value) => changeNewTask("priority", value as TaskPriority)}
                  options={PRIORITIES}
                />
                <input
                  aria-label="分类"
                  value={newTask.category}
                  onChange={(event) => changeNewTask("category", limitRunes(event.target.value, 40))}
                  placeholder="分类"
                  className="ui-input composer-category"
                />
                <input
                  aria-label="备注"
                  value={newTask.description}
                  onChange={(event) => changeNewTask("description", event.target.value)}
                  aria-invalid={Boolean(errors.description)}
                  aria-describedby={errors.description ? "new-description-error" : undefined}
                  placeholder="备注"
                  className="ui-input min-w-36 flex-1"
                />
              </div>
            )}
          </form>

          {errors.title && (
            <p id="new-title-error" className="mb-2 field-error" role="alert">
              {errors.title}
            </p>
          )}
          {errors.description && (
            <p id="new-description-error" className="mb-2 field-error" role="alert">
              {errors.description}
            </p>
          )}
          {errors.repeat && (
            <p className="mb-2 field-error" role="alert">
              {errors.repeat}
            </p>
          )}

          {tasks.isLoading && (
            <div className="space-y-2">
              <Skeleton className="h-11" />
              <Skeleton className="h-11" />
              <Skeleton className="h-11" />
            </div>
          )}
          {tasks.isError && (
            <Notice tone="danger" title="待办加载失败">
              {tasks.error.message}
            </Notice>
          )}
          {tasks.data && items.length === 0 && <EmptyState title="暂无待办" />}
          <div className="todo-groups">
            {visible.map((group) => (
              <section key={group.id} className="todo-group" aria-labelledby={`todo-group-${group.id}`} data-group={group.id}>
                <h2 id={`todo-group-${group.id}`} className="todo-group-title">
                  {group.title}
                  <span>{grouped.get(group.id)?.length}</span>
                </h2>
                {grouped.get(group.id)?.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    now={now}
                    overdue={group.id === "overdue"}
                    reminders={reminderByTask.get(task.id) ?? []}
                    onToggle={() => toggle(task)}
                    onTogglePause={() => togglePause.mutate(task)}
                    onEdit={(element) => edit(task, element)}
                    onDelete={(element) => deletion.request(task, element)}
                  />
                ))}
              </section>
            ))}
          </div>
          {tasks.hasNextPage && (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" size="sm" disabled={tasks.isFetchingNextPage} onClick={() => tasks.fetchNextPage()}>
                {tasks.isFetchingNextPage ? "加载中…" : "加载更多"}
              </Button>
            </div>
          )}
        </>
      )}

      {editing && (
        <EditTaskDialog
          key={editing.id}
          task={editing}
          pending={update.isPending}
          onClose={() => setEditing(null)}
          onCloseAutoFocus={() => editTrigger.current?.focus()}
          onSave={async (input) => {
            await update.mutateAsync(input);
            setEditing(null);
            toast.success("待办已保存");
          }}
        />
      )}
      <ConfirmDialog {...deletion.dialogProps} />
    </div>
  );
}

function MobileMoreViews({
  activeId,
  items,
  hasOverdue,
}: {
  activeId: ViewId;
  items: readonly { id: ViewId; label: string; count: number; to: string }[];
  hasOverdue: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const activeItem = items.find((item) => item.id === activeId);

  function focusItem(index: number | "first" | "last") {
    const nodes = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? []);
    if (nodes.length === 0) return;
    const current = nodes.indexOf(document.activeElement as HTMLElement);
    const next =
      index === "first" ? 0 : index === "last" ? nodes.length - 1 : (current + index + nodes.length) % nodes.length;
    nodes[next]?.focus();
  }

  function onMenuKey(event: ReactKeyboardEvent) {
    if (event.key === "ArrowDown") focusItem(1);
    else if (event.key === "ArrowUp") focusItem(-1);
    else if (event.key === "Home") focusItem("first");
    else if (event.key === "End") focusItem("last");
    else if (event.key === "Escape") {
      setOpen(false);
      trigger.current?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      ref={root}
      className="todo-more-wrap"
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={cn("ui-tab focus-ring", Boolean(activeItem) && "is-active")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => focusItem("first"));
        }}
      >
        <span>{activeItem ? activeItem.label : "更多"}</span>
        {activeItem && activeItem.count > 0 && <span className="ui-tab-count">{activeItem.count}</span>}
        {!activeItem && hasOverdue && <span className="todo-more-dot" aria-label="有逾期待办" />}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="更多待办视图"
          className="todo-more-menu"
          onKeyDown={onMenuKey}
        >
          {items.map((item) => (
            <Link
              key={item.id}
              to={item.to}
              role="menuitem"
              tabIndex={-1}
              className={cn("todo-more-item focus-ring", item.id === activeId && "is-active")}
              aria-current={item.id === activeId ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              <span>{item.label}</span>
              {item.count > 0 && (
                <span className={cn("ui-tab-count", item.id === "overdue" && "text-[var(--warning)]")}>
                  {item.count}
                </span>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function CheckButton({ task, onToggle, className }: { task: Task; onToggle: () => void; className?: string }) {
  return (
    <TaskCheck
      checked={!!task.completedAt}
      disabled={Boolean(task.pausedAt)}
      label={
        task.pausedAt
          ? `已暂停：${displayTitle(task)}`
          : `${task.completedAt ? "标记为未完成" : "标记为完成"}：${displayTitle(task)}`
      }
      onChange={onToggle}
      className={className}
    />
  );
}

function PriorityBadge({ priority }: { priority: TaskPriority }) {
  if (priority === "none") return null;
  const badge = PRIORITY_BADGE[priority];
  return (
    <Badge tone={badge.tone} aria-label={`${badge.label}优先级`}>
      {badge.label}
    </Badge>
  );
}

function TaskRow({
  task,
  now,
  overdue,
  reminders,
  onToggle,
  onTogglePause,
  onEdit,
  onDelete,
}: {
  task: Task;
  now: Date;
  overdue: boolean;
  reminders: Reminder[];
  onToggle: () => void;
  onTogglePause: () => void;
  onEdit: (element: HTMLElement) => void;
  onDelete: (element: HTMLElement) => void;
}) {
  const categoryLabel = task.category === "renewal" ? "续费" : task.category;
  const meta = [categoryLabel, task.amount, task.description.replace(/\s+/g, " ").trim()].filter(Boolean).join(" · ");
  const when = task.completedAt
    ? `完成 ${dayLabel(task.completedAt, now)}`
    : task.dueAt
      ? `${overdue ? "逾期 " : ""}${dayLabel(task.dueAt, now)}`
      : "";
  return (
    <div className={cn("trow task-row", (task.completedAt || task.pausedAt) && "is-done")}>
      <CheckButton task={task} onToggle={onToggle} />
      <div className="nm">
        <button
          type="button"
          className="task-title-btn focus-ring"
          aria-label={`查看待办 ${displayTitle(task)}`}
          onClick={(event) => onEdit(event.currentTarget)}
        >
          <b>{displayTitle(task)}</b>
          {meta && <small>{meta}</small>}
        </button>
      </div>
      <div className="rt">
        {task.pausedAt && <Badge tone="neutral">已暂停</Badge>}
        {task.recurrence && !task.pausedAt && (
          <Badge tone="neutral">
            <Repeat size={11} aria-hidden="true" />
            {formatRecurrence(task.recurrence)}
          </Badge>
        )}
        {reminders.length > 0 && (
          <Badge tone="info" aria-label={`${reminders.length} 个待触发提醒`}>
            <Bell size={11} aria-hidden="true" />
            {reminders.length}
          </Badge>
        )}
        <PriorityBadge priority={task.priority} />
        {when && <span className={cn("task-when", overdue && "is-overdue")}>{when}</span>}
        {task.recurrence && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onTogglePause}
            aria-label={`${task.pausedAt ? "恢复" : "暂停"} ${displayTitle(task)}`}
          >
            {task.pausedAt ? <Play size={14} /> : <Pause size={14} />}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="task-delete text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
          onClick={(event) => onDelete(event.currentTarget)}
          aria-label={`删除 ${displayTitle(task)}`}
        >
          <Trash2 size={14} />
        </Button>
      </div>
    </div>
  );
}
