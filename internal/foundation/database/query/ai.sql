-- name: InsertAIToolCall :execrows
INSERT INTO ai_tool_calls(
    id, user_id, conversation_id, message_id, tool_name, module, risk,
    arguments_json, idempotency_key, confirmation_at, status, created_at
) VALUES (
    sqlc.arg(id), sqlc.arg(user_id), NULLIF(sqlc.arg(conversation_id), ''), NULLIF(sqlc.arg(message_id), ''),
    sqlc.arg(tool_name), sqlc.arg(module), sqlc.arg(risk), sqlc.arg(arguments_json),
    NULLIF(sqlc.arg(idempotency_key), ''), sqlc.arg(confirmation_at), 'running', sqlc.arg(created_at)
)
ON CONFLICT(user_id, tool_name, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;

-- name: FinishAIToolCall :exec
UPDATE ai_tool_calls
SET status = sqlc.arg(status), result_json = sqlc.arg(result_json),
    error = NULLIF(sqlc.arg(error), ''), completed_at = sqlc.arg(completed_at)
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: GetAIToolCallResult :one
SELECT status, result_json, error FROM ai_tool_calls
WHERE user_id = ? AND tool_name = ? AND idempotency_key = ?;

-- name: CheckAIToolConversation :one
SELECT COUNT(*) FROM ai_conversations c
WHERE c.id = sqlc.arg(conversation_id) AND c.user_id = sqlc.arg(user_id) AND c.archived_at IS NULL
  AND (sqlc.arg(message_id) = '' OR EXISTS (
      SELECT 1 FROM ai_messages m WHERE m.id = sqlc.arg(message_id) AND m.conversation_id = c.id
  ));

-- name: RecordAIUsageDaily :exec
INSERT INTO ai_usage_daily (user_id, day, api, model, feature, requests, failures, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_microusd, priced_requests)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (user_id, day, api, model, feature) DO UPDATE SET
    requests = ai_usage_daily.requests + excluded.requests,
    failures = ai_usage_daily.failures + excluded.failures,
    input_tokens = ai_usage_daily.input_tokens + excluded.input_tokens,
    output_tokens = ai_usage_daily.output_tokens + excluded.output_tokens,
    cache_read_tokens = ai_usage_daily.cache_read_tokens + excluded.cache_read_tokens,
    cache_write_tokens = ai_usage_daily.cache_write_tokens + excluded.cache_write_tokens,
    cost_microusd = ai_usage_daily.cost_microusd + excluded.cost_microusd,
    priced_requests = ai_usage_daily.priced_requests + excluded.priced_requests;

-- name: ListAIUsageDaily :many
SELECT * FROM ai_usage_daily WHERE user_id = ? AND day >= ? ORDER BY api, model, feature, day;
