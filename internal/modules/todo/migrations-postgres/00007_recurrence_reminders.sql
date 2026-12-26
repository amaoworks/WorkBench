-- +goose Up
ALTER TABLE todo_tasks ADD COLUMN repeat_unit TEXT CHECK (repeat_unit IN ('day','week','month','year'));
ALTER TABLE todo_tasks ADD COLUMN repeat_every BIGINT CHECK (repeat_every > 0);
ALTER TABLE todo_tasks ADD COLUMN time_zone TEXT;
ALTER TABLE todo_tasks ADD COLUMN anchor_at BIGINT;
ALTER TABLE todo_tasks ADD COLUMN anchor_day BIGINT CHECK (anchor_day BETWEEN 1 AND 31);
ALTER TABLE todo_tasks ADD COLUMN paused_at BIGINT;
ALTER TABLE todo_tasks ADD COLUMN amount TEXT;
ALTER TABLE todo_tasks ADD COLUMN repeat_mode TEXT;
ALTER TABLE todo_tasks ADD CONSTRAINT todo_tasks_repeat_check CHECK (
    (repeat_mode IS NULL AND repeat_unit IS NULL AND repeat_every IS NULL AND time_zone IS NULL
        AND anchor_at IS NULL AND anchor_day IS NULL AND paused_at IS NULL)
    OR (repeat_mode IS NOT NULL AND repeat_unit IS NOT NULL AND repeat_every IS NOT NULL AND time_zone IS NOT NULL
        AND due_at IS NOT NULL AND completed_at IS NULL AND (
            (repeat_mode = 'fixed' AND anchor_at IS NOT NULL AND anchor_day IS NOT NULL)
            OR (repeat_mode = 'after_completion' AND anchor_at IS NULL AND anchor_day IS NULL)))
);
CREATE UNIQUE INDEX todo_tasks_owner_id ON todo_tasks(user_id, id);

CREATE TABLE todo_reminders (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    task_id TEXT,
    title TEXT,
    absolute_at BIGINT,
    offset_minutes BIGINT CHECK (offset_minutes <= 0),
    repeat_minutes BIGINT CHECK (repeat_minutes > 0),
    next_fire_at BIGINT,
    last_fired_at BIGINT,
    revision BIGINT NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id, task_id) REFERENCES todo_tasks(user_id, id) ON DELETE CASCADE,
    CHECK (task_id IS NOT NULL OR (title IS NOT NULL AND trim(title) <> '')),
    CHECK ((absolute_at IS NOT NULL AND offset_minutes IS NULL)
        OR (absolute_at IS NULL AND offset_minutes IS NOT NULL AND task_id IS NOT NULL))
);
CREATE INDEX todo_reminders_scan ON todo_reminders(user_id, next_fire_at, id) WHERE next_fire_at IS NOT NULL;
CREATE INDEX todo_reminders_task ON todo_reminders(user_id, task_id);

CREATE TABLE todo_task_completions (
    user_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    task_revision BIGINT NOT NULL,
    completed_at BIGINT NOT NULL,
    scheduled_due_at BIGINT,
    note TEXT,
    amount TEXT,
    relative_before TEXT,
    PRIMARY KEY (user_id, task_id, task_revision),
    FOREIGN KEY (user_id, task_id) REFERENCES todo_tasks(user_id, id) ON DELETE CASCADE
);
CREATE INDEX todo_completions_day ON todo_task_completions(user_id, completed_at);

INSERT INTO todo_task_completions(user_id, task_id, task_revision, completed_at, scheduled_due_at)
SELECT user_id, id, revision, completed_at, due_at FROM todo_tasks WHERE completed_at IS NOT NULL;

INSERT INTO todo_reminders(user_id, id, task_id, offset_minutes, next_fire_at)
SELECT t.user_id, t.id, t.id, 0, t.due_at FROM todo_tasks t
WHERE t.completed_at IS NULL AND t.due_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM todo_due_reminders d
    WHERE d.user_id = t.user_id AND d.task_id = t.id AND d.due_at = t.due_at
);
DROP TABLE todo_due_reminders;
DROP TABLE todo_wallos_settings;

-- +goose Down
DROP TABLE todo_task_completions;
DROP TABLE todo_reminders;
DROP INDEX todo_tasks_owner_id;
ALTER TABLE todo_tasks DROP CONSTRAINT todo_tasks_repeat_check;
ALTER TABLE todo_tasks DROP COLUMN repeat_mode;
ALTER TABLE todo_tasks DROP COLUMN amount;
ALTER TABLE todo_tasks DROP COLUMN paused_at;
ALTER TABLE todo_tasks DROP COLUMN anchor_day;
ALTER TABLE todo_tasks DROP COLUMN anchor_at;
ALTER TABLE todo_tasks DROP COLUMN time_zone;
ALTER TABLE todo_tasks DROP COLUMN repeat_every;
ALTER TABLE todo_tasks DROP COLUMN repeat_unit;
CREATE TABLE todo_due_reminders (
    user_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES todo_tasks(id) ON DELETE CASCADE,
    due_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, task_id, due_at)
);
CREATE TABLE todo_wallos_settings (
    user_id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    last_sync BIGINT,
    last_error TEXT NOT NULL DEFAULT ''
);
