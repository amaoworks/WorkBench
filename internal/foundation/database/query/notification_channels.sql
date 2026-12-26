-- name: InsertAction :exec
INSERT INTO notification_actions(token,user_id,notification_id,position,label,tool_name,arguments_json,snooze_minutes,expires_at)
VALUES(?,?,?,?,?,?,?,?,?);

-- name: LiveActions :many
SELECT * FROM notification_actions WHERE user_id=? AND notification_id=? AND used_at IS NULL AND expires_at>? ORDER BY position;

-- name: DeliveredAction :one
SELECT a.* FROM notification_actions a
JOIN notifications n ON n.recipient_id=a.user_id AND n.id=a.notification_id
WHERE a.user_id=? AND a.token=? AND n.source_module='todo'
AND EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.user_id=a.user_id
AND d.notification_id=a.notification_id AND d.channel=? AND d.status='delivered' AND d.attempted_at>=sqlc.arg(activation) AND d.delivered_at>=sqlc.arg(activation));

-- name: LatestWechatAction :one
SELECT x.token FROM notification_actions x WHERE x.user_id=sqlc.arg(owner) AND x.position=sqlc.arg(slot) AND x.notification_id=(
 SELECT d.notification_id FROM notification_deliveries d WHERE d.user_id=sqlc.arg(owner)
 AND d.channel='wechat' AND d.status='delivered' AND d.delivered_at>=sqlc.arg(since)
 AND EXISTS (SELECT 1 FROM notification_actions a WHERE a.user_id=d.user_id AND a.notification_id=d.notification_id)
 ORDER BY d.delivered_at DESC,d.id DESC LIMIT 1
);

-- name: ClaimActionSet :execrows
UPDATE notification_actions SET used_at=? WHERE user_id=? AND notification_id=? AND used_at IS NULL AND expires_at>?;

-- name: InsertDelivery :exec
INSERT INTO notification_deliveries(id,notification_id,user_id,channel,status,error,attempted_at,delivered_at) VALUES(?,?,?,?,?,?,?,?);

-- name: PageDeliveries :many
SELECT * FROM notification_deliveries WHERE user_id=? AND (attempted_at < sqlc.arg(stamp) OR (attempted_at = sqlc.arg(stamp) AND id < sqlc.arg(cursor_id)))
ORDER BY attempted_at DESC, id DESC LIMIT sqlc.arg(page_size);

-- name: GetBinding :one
SELECT * FROM channel_bindings WHERE user_id=? AND channel=?;

-- name: ResolvePeer :one
SELECT b.* FROM channel_bindings b WHERE b.channel=? AND b.generation=? AND b.peer_id=? AND b.enabled=1 AND b.verified=1
AND (b.channel<>'telegram' OR EXISTS (SELECT 1 FROM telegram_recipients t WHERE t.user_id=b.user_id AND t.enabled=1 AND t.chat_id=b.peer_id AND t.bot_generation=b.generation));

-- name: InsertBinding :exec
INSERT INTO channel_bindings(user_id,channel,binding_id,peer_id,generation,activated_at,enabled,verified) VALUES(?,?,?,?,?,?,?,?);

-- name: SetBindingEnabled :execrows
UPDATE channel_bindings SET enabled=?,activated_at=? WHERE binding_id=?;

-- name: SetBindingChat :exec
UPDATE channel_bindings SET conversation_id=? WHERE binding_id=? AND user_id=?;

-- name: RemoveBinding :exec
DELETE FROM channel_bindings WHERE user_id=? AND channel=?;

-- name: RemoveTelegramRecipient :exec
DELETE FROM telegram_recipients WHERE user_id=?;

-- name: IssueBindCode :exec
INSERT INTO channel_bind_codes(user_id,channel,generation,code_hash,expires_at) VALUES(?,?,?,?,?)
ON CONFLICT(user_id,channel) DO UPDATE SET generation=excluded.generation,code_hash=excluded.code_hash,expires_at=excluded.expires_at;

-- name: ConsumeBindCode :one
DELETE FROM channel_bind_codes WHERE channel=? AND generation=? AND code_hash=? AND expires_at>? RETURNING user_id;

-- name: RemoveBindCode :exec
DELETE FROM channel_bind_codes WHERE user_id=? AND channel=?;

-- name: InsertReceipt :execrows
INSERT INTO channel_receipts(user_id,channel,message_key,received_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING;

-- name: InsertWechat :exec
INSERT INTO wechat_state(binding_id,ilink_bot_id,bot_token,baseurl) VALUES(?,?,?,?);

-- name: GetWechat :one
SELECT * FROM wechat_state WHERE binding_id=?;

-- name: EnabledWechat :many
SELECT b.* FROM channel_bindings b JOIN auth_users u ON b.user_id=u.id WHERE u.status='active' AND b.channel='wechat' AND b.enabled=1 AND b.verified=1;

-- name: SaveWechatProgress :execrows
UPDATE wechat_state SET get_updates_buf=?,context_token=? WHERE binding_id=?;

-- name: PruneActions :exec
DELETE FROM notification_actions WHERE expires_at<=?;
-- name: PruneCodes :exec
DELETE FROM channel_bind_codes WHERE expires_at<=?;
-- name: PruneReceipts :exec
DELETE FROM channel_receipts WHERE received_at<?;
-- name: PruneDeliveries :exec
DELETE FROM notification_deliveries WHERE attempted_at<?;

-- name: GetChannelSetting :one
SELECT value FROM workspace_settings WHERE section=?;

-- name: SaveChannelSetting :exec
INSERT INTO workspace_settings(section,value) VALUES(?,?) ON CONFLICT(section) DO UPDATE SET value=excluded.value;
