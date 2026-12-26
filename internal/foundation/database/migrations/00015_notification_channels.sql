-- +goose Up
CREATE UNIQUE INDEX ux_notifications_owner ON notifications(recipient_id, id);
CREATE UNIQUE INDEX ux_conversations_owner ON ai_conversations(user_id, id);

CREATE TABLE notification_actions (
    token TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    notification_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 3),
    label TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    arguments_json TEXT NOT NULL,
    snooze_minutes INTEGER NOT NULL CHECK(snooze_minutes IN (0,15,60)),
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    UNIQUE(user_id, notification_id, position),
    FOREIGN KEY(user_id, notification_id) REFERENCES notifications(recipient_id, id) ON DELETE CASCADE
);
CREATE INDEX ix_action_expiry ON notification_actions(expires_at);

CREATE TABLE channel_bindings (
    user_id TEXT NOT NULL REFERENCES auth_users(id),
    channel TEXT NOT NULL CHECK(channel IN ('telegram','feishu','wechat')),
    binding_id TEXT NOT NULL UNIQUE,
    peer_id TEXT NOT NULL CHECK(peer_id <> ''),
    generation INTEGER NOT NULL,
    activated_at INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    verified INTEGER NOT NULL CHECK(verified IN (0,1)),
    conversation_id TEXT,
    PRIMARY KEY(user_id, channel),
    UNIQUE(channel, generation, peer_id),
    FOREIGN KEY(user_id, conversation_id) REFERENCES ai_conversations(user_id, id)
);
CREATE TABLE wechat_state (
    binding_id TEXT PRIMARY KEY NOT NULL REFERENCES channel_bindings(binding_id) ON DELETE CASCADE,
    ilink_bot_id TEXT NOT NULL UNIQUE,
    bot_token TEXT NOT NULL,
    baseurl TEXT NOT NULL,
    get_updates_buf TEXT NOT NULL DEFAULT '',
    context_token TEXT NOT NULL DEFAULT ''
);
CREATE TABLE channel_bind_codes (
    user_id TEXT NOT NULL REFERENCES auth_users(id),
    channel TEXT NOT NULL CHECK(channel IN ('telegram','feishu')),
    generation INTEGER NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, channel)
);
CREATE TABLE channel_receipts (
    user_id TEXT NOT NULL REFERENCES auth_users(id),
    channel TEXT NOT NULL,
    message_key TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, channel, message_key)
);
CREATE INDEX ix_receipt_time ON channel_receipts(received_at);

CREATE TABLE notification_deliveries (
    id TEXT PRIMARY KEY NOT NULL,
    notification_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('telegram','feishu','wechat','mobile_push')),
    status TEXT NOT NULL CHECK(status IN ('delivered','failed','permanent_failure')),
    error TEXT NOT NULL,
    attempted_at INTEGER NOT NULL,
    delivered_at INTEGER,
    CHECK((status='delivered')=(delivered_at IS NOT NULL)),
    FOREIGN KEY(user_id, notification_id) REFERENCES notifications(recipient_id, id) ON DELETE CASCADE
);
CREATE INDEX ix_delivery_page ON notification_deliveries(user_id, attempted_at DESC, id DESC);
CREATE INDEX ix_delivery_time ON notification_deliveries(attempted_at);
CREATE INDEX ix_delivery_sent ON notification_deliveries(user_id, channel, delivered_at DESC, id DESC) WHERE status='delivered';

-- +goose Down
DELETE FROM workspace_settings WHERE section IN ('feishu','telegram_poll');
DROP TABLE notification_deliveries;
DROP TABLE channel_receipts;
DROP TABLE channel_bind_codes;
DROP TABLE wechat_state;
DROP TABLE channel_bindings;
DROP TABLE notification_actions;
DROP INDEX ux_conversations_owner;
DROP INDEX ux_notifications_owner;
