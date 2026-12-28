-- +goose Up
CREATE INDEX idx_news_sources_due ON news_sources(user_id, enabled, next_fetch_at, id);

-- +goose Down
DROP INDEX idx_news_sources_due;
