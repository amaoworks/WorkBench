-- +goose Up
CREATE TABLE ai_usage_daily (
    user_id TEXT NOT NULL REFERENCES auth_users(id),
    day TEXT NOT NULL,
    api TEXT NOT NULL,
    model TEXT NOT NULL,
    feature TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_microusd INTEGER NOT NULL DEFAULT 0,
    priced_requests INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id, day, api, model, feature)
);

-- +goose Down
DROP TABLE ai_usage_daily;
