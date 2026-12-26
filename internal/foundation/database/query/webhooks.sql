-- name: CreateHook :exec
INSERT INTO webhooks(id,user_id,name,url,secret,enabled,created_at,activated_at) VALUES(?,?,?,?,?,?,?,?);
-- name: UpdateHook :execrows
UPDATE webhooks SET name=?,url=?,enabled=?,activated_at=? WHERE id=? AND user_id=?;
-- name: RotateHook :execrows
UPDATE webhooks SET secret=? WHERE id=? AND user_id=?;
-- name: DeleteHook :exec
DELETE FROM webhooks WHERE id=? AND user_id=?;
-- name: ClearTopics :exec
DELETE FROM webhook_topics WHERE webhook_id=?;
-- name: AddTopic :exec
INSERT INTO webhook_topics(webhook_id,topic) VALUES(?,?);
-- name: HookTopics :many
SELECT topic FROM webhook_topics WHERE webhook_id=? ORDER BY topic;
-- name: ListHooks :many
SELECT * FROM webhooks WHERE user_id=? ORDER BY created_at DESC;
-- name: GetHook :one
SELECT * FROM webhooks WHERE id=? AND user_id=?;
-- name: PendingHooks :many
SELECT h.* FROM webhooks h JOIN webhook_topics t ON t.webhook_id=h.id
WHERE h.user_id=? AND h.enabled=1 AND h.activated_at<=? AND t.topic=?
AND NOT EXISTS (SELECT 1 FROM webhook_results WHERE webhook_id=h.id AND event_id=?)
ORDER BY h.id;
-- name: HookStatus :exec
UPDATE webhooks SET last_status=?,last_error=?,last_delivered_at=? WHERE id=? AND user_id=?;
-- name: FinishHook :exec
INSERT INTO webhook_results(webhook_id,event_id,outcome,created_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING;
