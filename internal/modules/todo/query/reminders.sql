-- name: ClaimWallosOccurrence :execrows
INSERT INTO todo_wallos_occurrences(source, subscription_id, payment_date, task_id, user_id)
VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, source, subscription_id, payment_date)
DO UPDATE SET task_id = excluded.task_id
WHERE NOT EXISTS (SELECT 1 FROM todo_tasks WHERE id = todo_wallos_occurrences.task_id AND user_id = todo_wallos_occurrences.user_id);

-- name: InsertCompletion :exec
INSERT INTO todo_task_completions(user_id, task_id, task_revision, completed_at, scheduled_due_at, note, amount, relative_before)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: ListCompletions :many
SELECT * FROM todo_task_completions WHERE user_id = ? AND task_id = ?
AND task_revision < ? ORDER BY task_revision DESC LIMIT ?;

-- name: DeleteCompletion :execrows
DELETE FROM todo_task_completions WHERE user_id = ? AND task_id = ? AND task_revision = ?;

-- name: InsertReminder :exec
INSERT INTO todo_reminders(user_id,id,task_id,title,absolute_at,offset_minutes,repeat_minutes,next_fire_at)
VALUES (?,?,?,?,?,?,?,?);

-- name: UpdateReminder :execrows
UPDATE todo_reminders SET title=?, absolute_at=?, offset_minutes=?, repeat_minutes=?, next_fire_at=?, last_fired_at=?, revision=revision+1
WHERE user_id=? AND id=? AND revision=?;

-- name: DeleteReminder :execrows
DELETE FROM todo_reminders WHERE user_id=? AND id=? AND revision=?;

-- name: FireReminder :execrows
UPDATE todo_reminders SET next_fire_at=?, last_fired_at=?, revision=revision+1
WHERE user_id=? AND id=? AND revision=? AND next_fire_at=?;

-- name: RelativeReminders :many
SELECT * FROM todo_reminders WHERE user_id=? AND task_id=? AND offset_minutes IS NOT NULL ORDER BY id;

-- name: GetReminder :one
SELECT sqlc.embed(r), t.revision AS task_revision, t.title AS task_title, t.due_at AS task_due_at, t.completed_at, t.paused_at
FROM todo_reminders r LEFT JOIN todo_tasks t ON t.user_id=r.user_id AND t.id=r.task_id
WHERE r.user_id=? AND r.id=?;

-- name: ListReminders :many
SELECT sqlc.embed(r), t.title AS task_title
FROM todo_reminders r LEFT JOIN todo_tasks t ON t.user_id=r.user_id AND t.id=r.task_id
WHERE r.user_id=sqlc.arg(user_id)
AND (CAST(sqlc.arg(task_filter) AS TEXT)='' OR r.task_id=CAST(sqlc.arg(task_filter) AS TEXT))
AND (CAST(sqlc.arg(scope) AS TEXT)<>'standalone' OR r.task_id IS NULL)
AND (CAST(sqlc.arg(scope) AS TEXT)<>'pending' OR
    (r.next_fire_at IS NOT NULL AND t.completed_at IS NULL AND t.paused_at IS NULL))
AND (COALESCE(r.next_fire_at,9223372036854775807),r.id) >
    (CAST(sqlc.arg(cursor_ms) AS BIGINT),CAST(sqlc.arg(cursor_id) AS TEXT))
ORDER BY COALESCE(r.next_fire_at,9223372036854775807),r.id LIMIT sqlc.arg(page_limit);

-- name: ListDueReminders :many
SELECT r.id,r.next_fire_at,r.revision
FROM todo_reminders r LEFT JOIN todo_tasks t ON t.user_id=r.user_id AND t.id=r.task_id
WHERE r.user_id=sqlc.arg(user_id) AND r.next_fire_at<=CAST(sqlc.arg(cutoff) AS BIGINT)
AND t.completed_at IS NULL AND t.paused_at IS NULL
AND (r.next_fire_at,r.id) > (CAST(sqlc.arg(cursor_ms) AS BIGINT),CAST(sqlc.arg(cursor_id) AS TEXT))
ORDER BY r.next_fire_at,r.id LIMIT 100;
