-- +goose Up
CREATE TABLE todo_due_reminders (
    user_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES todo_tasks(id) ON DELETE CASCADE,
    due_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, task_id, due_at)
);

INSERT INTO todo_due_reminders (user_id, task_id, due_at)
SELECT t.user_id, t.id, t.due_at
FROM todo_tasks t
JOIN notifications n ON n.recipient_id = t.user_id
    AND n.idempotency_key = 'todo:due:' || t.id || ':' || CAST(t.due_at AS TEXT)
WHERE n.source_module = 'todo' AND t.due_at IS NOT NULL;

-- +goose Down
DROP TABLE todo_due_reminders;
