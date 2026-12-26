-- +goose Up
ALTER TABLE notifications ADD COLUMN channels TEXT;

CREATE TABLE auth_pats (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id),
    name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
    auth_context TEXT NOT NULL, credential_version INTEGER NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER, last_used_at INTEGER
);
CREATE INDEX idx_pats_user ON auth_pats(user_id, created_at);

CREATE TABLE oauth_clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, scope TEXT NOT NULL,
    auth_method TEXT NOT NULL CHECK(auth_method IN ('none','client_secret_basic','client_secret_post')),
    allow_refresh INTEGER NOT NULL CHECK(allow_refresh IN (0,1)), secret_hash TEXT,
    created_at INTEGER NOT NULL, revoked_at INTEGER,
    CHECK((auth_method='none')=(secret_hash IS NULL))
);
CREATE TABLE oauth_redirects (
    client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
    uri TEXT NOT NULL, PRIMARY KEY(client_id, uri)
);
CREATE TABLE oauth_grants (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id),
    client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, resource TEXT NOT NULL,
    scope TEXT NOT NULL, auth_context TEXT NOT NULL, credential_version INTEGER NOT NULL,
    code_hash TEXT NOT NULL UNIQUE, challenge TEXT NOT NULL, code_expires_at INTEGER NOT NULL,
    code_used_at INTEGER, access_hash TEXT UNIQUE, access_expires_at INTEGER,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, last_used_at INTEGER,
    FOREIGN KEY(client_id, redirect_uri) REFERENCES oauth_redirects(client_id, uri)
);
CREATE INDEX idx_grants_user ON oauth_grants(user_id, created_at);
CREATE INDEX idx_grants_client ON oauth_grants(client_id);
CREATE INDEX idx_grants_expiry ON oauth_grants(expires_at);
CREATE TABLE oauth_refresh_tokens (
    token_hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, used_at INTEGER
);
CREATE UNIQUE INDEX idx_refresh_live ON oauth_refresh_tokens(grant_id) WHERE used_at IS NULL;
CREATE INDEX idx_refresh_grant ON oauth_refresh_tokens(grant_id);

CREATE TABLE api_access_log (
    id TEXT PRIMARY KEY, user_id TEXT REFERENCES auth_users(id),
    method TEXT NOT NULL, route_pattern TEXT NOT NULL, scope TEXT NOT NULL,
    principal_kind TEXT NOT NULL CHECK(principal_kind IN ('pat','oauth','anonymous')),
    token_id TEXT NOT NULL, client_id TEXT NOT NULL, status INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX idx_access_time ON api_access_log(created_at);
CREATE INDEX idx_access_user ON api_access_log(user_id, created_at, id);

CREATE TABLE webhooks (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id),
    name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), created_at INTEGER NOT NULL,
    activated_at INTEGER NOT NULL, last_status INTEGER, last_error TEXT, last_delivered_at INTEGER
);
CREATE INDEX idx_hooks_user ON webhooks(user_id, enabled);
CREATE TABLE webhook_topics (
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    topic TEXT NOT NULL, PRIMARY KEY(webhook_id, topic)
);
CREATE TABLE webhook_results (
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events_log(id) ON DELETE CASCADE,
    outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','dead')), created_at INTEGER NOT NULL,
    PRIMARY KEY(webhook_id, event_id)
);
CREATE INDEX idx_hook_results_time ON webhook_results(created_at);

-- +goose Down
DROP TABLE webhook_results;
DROP TABLE webhook_topics;
DROP TABLE webhooks;
DROP TABLE api_access_log;
DROP TABLE oauth_refresh_tokens;
DROP TABLE oauth_grants;
DROP TABLE oauth_redirects;
DROP TABLE oauth_clients;
DROP TABLE auth_pats;
ALTER TABLE notifications DROP COLUMN channels;
