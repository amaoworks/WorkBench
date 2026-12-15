-- +goose Up
CREATE TABLE auth_oidc_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL UNIQUE REFERENCES auth_users(id),
    PRIMARY KEY (issuer, subject)
);

-- +goose Down
DROP TABLE auth_oidc_identities;
