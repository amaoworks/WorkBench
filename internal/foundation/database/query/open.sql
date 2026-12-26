-- name: CreatePAT :exec
INSERT INTO auth_pats(id,user_id,name,token_hash,scope,auth_context,credential_version,created_at,expires_at)
VALUES(?,?,?,?,?,?,?,?,?);
-- name: ListPATs :many
SELECT * FROM auth_pats WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC;
-- name: GetPAT :one
SELECT * FROM auth_pats WHERE token_hash=? AND revoked_at IS NULL;
-- name: TouchPAT :exec
UPDATE auth_pats SET last_used_at=sqlc.arg(last_used_at) WHERE id=sqlc.arg(id)
AND (last_used_at IS NULL OR last_used_at<=sqlc.arg(cutoff));
-- name: TouchGrant :exec
UPDATE oauth_grants SET last_used_at=sqlc.arg(last_used_at) WHERE id=sqlc.arg(id)
AND (last_used_at IS NULL OR last_used_at<=sqlc.arg(cutoff));
-- name: RevokePAT :exec
UPDATE auth_pats SET revoked_at=? WHERE user_id=? AND id=?;
-- name: RevokeUserPATs :exec
UPDATE auth_pats SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL;
-- name: RevokeUserGrants :exec
UPDATE oauth_grants SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL;
-- name: LogAccess :exec
INSERT INTO api_access_log(id,user_id,method,route_pattern,scope,principal_kind,token_id,client_id,status,created_at)
VALUES(?,?,?,?,?,?,?,?,?,?);
-- name: ListAccess :many
SELECT * FROM api_access_log WHERE user_id=? AND (created_at < sqlc.arg(stamp) OR (created_at=sqlc.arg(stamp) AND id<sqlc.arg(cursor_id)))
ORDER BY created_at DESC,id DESC LIMIT sqlc.arg(page_size);
-- name: CreateClient :exec
INSERT INTO oauth_clients(id,name,scope,auth_method,allow_refresh,secret_hash,created_at) VALUES(?,?,?,?,?,?,?);
-- name: CreateRedirect :exec
INSERT INTO oauth_redirects(client_id,uri) VALUES(?,?);
-- name: GetClient :one
SELECT * FROM oauth_clients WHERE id=? AND revoked_at IS NULL;
-- name: ListClients :many
SELECT * FROM oauth_clients WHERE revoked_at IS NULL ORDER BY created_at DESC;
-- name: GetRedirect :one
SELECT uri FROM oauth_redirects WHERE client_id=? AND uri=?;
-- name: RevokeClient :exec
UPDATE oauth_clients SET revoked_at=? WHERE id=?;
-- name: CreateGrant :exec
INSERT INTO oauth_grants(id,user_id,client_id,redirect_uri,resource,scope,auth_context,credential_version,code_hash,challenge,code_expires_at,created_at,expires_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?);
-- name: ListGrants :many
SELECT g.*,c.name FROM oauth_grants g JOIN oauth_clients c ON c.id=g.client_id
WHERE g.user_id=? AND g.revoked_at IS NULL AND c.revoked_at IS NULL AND g.expires_at>? AND (g.code_used_at IS NOT NULL OR g.code_expires_at>?) ORDER BY g.created_at DESC;
-- name: RevokeGrant :exec
UPDATE oauth_grants SET revoked_at=? WHERE user_id=? AND id=?;
-- name: RevokeClientGrants :exec
UPDATE oauth_grants SET revoked_at=? WHERE user_id=? AND client_id=?;
-- name: RevokeByHash :exec
UPDATE oauth_grants SET revoked_at=? WHERE client_id=? AND (access_hash=sqlc.arg(hash) OR id IN (SELECT grant_id FROM oauth_refresh_tokens WHERE token_hash=sqlc.arg(hash)));
-- name: GrantByCode :one
SELECT * FROM oauth_grants WHERE code_hash=?;
-- name: GrantByAccess :one
SELECT g.* FROM oauth_grants g JOIN oauth_clients c ON g.client_id=c.id WHERE g.access_hash=? AND c.revoked_at IS NULL;
-- name: GrantByID :one
SELECT * FROM oauth_grants WHERE id=?;
-- name: IssueAccess :exec
UPDATE oauth_grants SET access_hash=sqlc.arg(access_hash),access_expires_at=sqlc.arg(access_expires_at),code_used_at=COALESCE(code_used_at,sqlc.arg(issued)),scope=sqlc.arg(scope) WHERE id=sqlc.arg(id);
-- name: CreateRefresh :exec
INSERT INTO oauth_refresh_tokens(token_hash,grant_id,created_at) VALUES(?,?,?);
-- name: GetRefresh :one
SELECT * FROM oauth_refresh_tokens WHERE token_hash=?;
-- name: UseRefresh :exec
UPDATE oauth_refresh_tokens SET used_at=? WHERE token_hash=?;
-- name: PruneAccess :exec
DELETE FROM api_access_log WHERE created_at<?;
-- name: PrunePATs :exec
DELETE FROM auth_pats WHERE expires_at<sqlc.arg(cutoff) OR revoked_at<sqlc.arg(cutoff);
-- name: PruneGrants :exec
DELETE FROM oauth_grants WHERE expires_at<sqlc.arg(cutoff) OR revoked_at<sqlc.arg(cutoff) OR (code_used_at IS NULL AND code_expires_at<sqlc.arg(cutoff));
-- name: PruneClients :exec
DELETE FROM oauth_clients WHERE oauth_clients.created_at<? AND NOT EXISTS (SELECT 1 FROM oauth_grants WHERE client_id=oauth_clients.id);
-- name: PruneHookResults :exec
DELETE FROM webhook_results WHERE created_at<?;
