-- +goose Up
DROP TABLE investment_futu;
CREATE TABLE investment_futu (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    app_key TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0,
    overnight_enabled INTEGER NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL DEFAULT 0
);
INSERT INTO investment_futu (id) VALUES (1);

-- +goose Down
CREATE TABLE investment_futu_downgrade_requires_backup (
    blocked INTEGER NOT NULL CONSTRAINT investment_futu_restore_backup_required CHECK (blocked = 0)
);
INSERT INTO investment_futu_downgrade_requires_backup (blocked) VALUES (1);
