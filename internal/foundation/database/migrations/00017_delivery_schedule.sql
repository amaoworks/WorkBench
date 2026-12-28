-- +goose Up
CREATE INDEX idx_event_deliveries_schedule ON event_deliveries (
    consumer_id,
    (CAST(COALESCE(CASE WHEN status = 'running' THEN locked_until ELSE next_attempt_at END, 0) AS BIGINT))
) WHERE status IN ('pending', 'retry', 'running');

-- +goose Down
DROP INDEX idx_event_deliveries_schedule;
