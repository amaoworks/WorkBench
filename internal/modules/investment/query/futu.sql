-- name: GetFutu :one
SELECT app_key, enabled, overnight_enabled, updated_at FROM investment_futu WHERE id = 1;

-- name: UpsertFutu :exec
INSERT INTO investment_futu(id, app_key, enabled, overnight_enabled, updated_at)
VALUES (1, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
    app_key = excluded.app_key,
    enabled = excluded.enabled,
    overnight_enabled = excluded.overnight_enabled,
    updated_at = excluded.updated_at;

-- name: ListFutuBars :many
SELECT symbol, resolution, time_ms, open, high, low, close, volume
FROM investment_futu_bars
WHERE symbol = ? AND resolution = ? AND time_ms >= ? AND time_ms < ?
ORDER BY time_ms;

-- name: DeleteFutuBarRange :exec
DELETE FROM investment_futu_bars
WHERE symbol = ? AND resolution = ? AND time_ms >= ? AND time_ms < ?;

-- name: UpsertFutuBar :exec
INSERT INTO investment_futu_bars(symbol, resolution, time_ms, open, high, low, close, volume)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(symbol, resolution, time_ms) DO UPDATE SET
    open = excluded.open,
    high = excluded.high,
    low = excluded.low,
    close = excluded.close,
    volume = excluded.volume;
