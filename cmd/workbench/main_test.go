package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"workbench/internal/app"
)

func TestDeploymentOptionsPrecedence(t *testing.T) {
	env := map[string]string{
		"WORKBENCH_LISTEN": "0.0.0.0:8080", "WORKBENCH_DATA": "/data/data.db",
		"WORKBENCH_AUTH": "password", "WORKBENCH_PUBLIC_URL": "https://workbench.example.com",
		"WORKBENCH_ALLOWED_HOSTS": " one.example.com, , two.example.com ",
		"WORKBENCH_PASSWORD":      "Test-Password-123", "OPENAI_MODEL": "test-model",
		"WORKBENCH_LOG_LEVEL": "warn",
	}
	getenv := func(key string) string { return env[key] }
	opt, err := parseOptions(nil, getenv, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if opt.config.LogLevel != "warn" {
		t.Fatal("log level environment was not applied")
	}
	levelOverride, err := parseOptions([]string{"-log-level", "debug"}, getenv, io.Discard)
	if err != nil || levelOverride.config.LogLevel != "debug" {
		t.Fatal("log level flag did not override environment")
	}
	levelOverride.config.LogLevel = "trace"
	if err := levelOverride.config.Validate(); err == nil {
		t.Fatal("invalid startup log level accepted")
	}
	if opt.config.ListenAddress != env["WORKBENCH_LISTEN"] || opt.config.DataPath != "/data/data.db" || opt.config.AuthMode != "password" || opt.config.PublicURL != env["WORKBENCH_PUBLIC_URL"] || opt.config.Password != env["WORKBENCH_PASSWORD"] || opt.config.OpenAIModel != "test-model" || strings.Join(opt.config.AllowedHosts, ",") != "one.example.com,two.example.com" {
		t.Fatal("deployment environment was not applied")
	}
	opt, err = parseOptions([]string{"-listen", "127.0.0.1:9090", "-data", "/tmp/override.db", "-auth", "local", "-public-url=", "-allowed-host", "localhost:9090", "-allowed-host", "127.0.0.1:9090"}, getenv, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if opt.config.ListenAddress != "127.0.0.1:9090" || opt.config.DataPath != "/tmp/override.db" || opt.config.AuthMode != "local" || opt.config.PublicURL != "" || strings.Join(opt.config.AllowedHosts, ",") != "localhost:9090,127.0.0.1:9090" {
		t.Fatal("flags must override environment, including an explicitly empty public URL")
	}
	for _, args := range [][]string{{"unexpected"}, {"-allowed-host", " "}, {"-tls-cert", "old.pem"}} {
		if _, err := parseOptions(args, getenv, io.Discard); err == nil {
			t.Fatalf("accepted invalid arguments %v", args)
		}
	}
}

func TestHealthcheckUsesHTTPAndPublicHost(t *testing.T) {
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS != nil || r.Host != "workbench.example.com" || r.URL.Path != "/health/ready" {
			t.Error("probe must use HTTP with the configured public Host")
		}
		w.WriteHeader(status)
	}))
	defer server.Close()
	// Probe wildcard listeners through loopback, including when proxy env vars exist.
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	cfg := app.Config{ListenAddress: strings.Replace(server.Listener.Addr().String(), "127.0.0.1", "0.0.0.0", 1), PublicURL: "https://workbench.example.com"}
	if err := healthcheck(cfg); err != nil {
		t.Fatal(err)
	}
	status = http.StatusServiceUnavailable
	if err := healthcheck(cfg); err == nil {
		t.Fatal("unready service passed healthcheck")
	}
	status = http.StatusFound
	if err := healthcheck(cfg); err == nil {
		t.Fatal("redirect passed healthcheck")
	}
}

func TestFutuDeploymentConfiguration(t *testing.T) {
	getenv := func(name string) string {
		if name == "WORKBENCH_FUTU_PRIVATE_KEY_FILE" {
			return "/run/secrets/futu.pem"
		}
		return ""
	}
	opt, err := parseOptions(nil, getenv, io.Discard)
	if err != nil || opt.config.FutuPrivateKeyFile != "/run/secrets/futu.pem" {
		t.Fatal(opt.config.FutuPrivateKeyFile, err)
	}
	opt, err = parseOptions([]string{"-futu-private-key-file", "/tmp/futu.pem"}, getenv, io.Discard)
	if err != nil || opt.config.FutuPrivateKeyFile != "/tmp/futu.pem" {
		t.Fatal(opt.config.FutuPrivateKeyFile, err)
	}
}

func TestMobilePushDeploymentConfiguration(t *testing.T) {
	env := map[string]string{
		"WORKBENCH_MOBILE_PUSH_ENABLED":                  "true",
		"WORKBENCH_MOBILE_PUSH_APNS_P8_FILE":             "/run/secrets/workbench/apns.p8",
		"WORKBENCH_MOBILE_PUSH_APNS_TEAM_ID":             "TEAM",
		"WORKBENCH_MOBILE_PUSH_APNS_KEY_ID":              "KEY",
		"WORKBENCH_MOBILE_PUSH_APNS_BUNDLE_ID":           "com.example.app",
		"WORKBENCH_MOBILE_PUSH_APNS_SANDBOX":             "true",
		"WORKBENCH_MOBILE_PUSH_FCM_SERVICE_ACCOUNT_FILE": "/run/secrets/workbench/fcm.json",
	}
	getenv := func(key string) string { return env[key] }
	opt, err := parseOptions(nil, getenv, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	got := opt.config.MobilePush
	if !got.Enabled || !got.APNsSandbox || got.APNsP8File != env["WORKBENCH_MOBILE_PUSH_APNS_P8_FILE"] || got.APNsTeamID != "TEAM" || got.APNsKeyID != "KEY" || got.APNsBundleID != "com.example.app" || got.FCMServiceAccountFile != env["WORKBENCH_MOBILE_PUSH_FCM_SERVICE_ACCOUNT_FILE"] {
		t.Fatalf("mobile push environment = %+v", got)
	}
	env["WORKBENCH_MOBILE_PUSH_ENABLED"] = "invalid"
	if _, err := parseOptions(nil, getenv, io.Discard); err == nil {
		t.Fatal("invalid mobile push enabled value was accepted")
	}
	env["WORKBENCH_MOBILE_PUSH_ENABLED"] = "false"
	env["WORKBENCH_MOBILE_PUSH_APNS_SANDBOX"] = "invalid"
	if _, err := parseOptions(nil, getenv, io.Discard); err == nil {
		t.Fatal("invalid APNs sandbox value was accepted")
	}
}

func TestPostgresDeploymentConfiguration(t *testing.T) {
	env := map[string]string{"WORKBENCH_DB_DRIVER": "postgres", "WORKBENCH_DATABASE_URL": "postgres://workbench:secret@localhost/workbench"}
	getenv := func(key string) string { return env[key] }
	opt, err := parseOptions(nil, getenv, io.Discard)
	if err != nil || opt.config.DBDriver != "postgres" || opt.config.DatabaseURL != env["WORKBENCH_DATABASE_URL"] {
		t.Fatal("PostgreSQL deployment environment was not applied", err)
	}
	opt, err = parseOptions([]string{"-db-driver", "sqlite"}, getenv, io.Discard)
	if err != nil || opt.config.DBDriver != "sqlite" {
		t.Fatal("database driver flag did not override environment", err)
	}
	if opt.config.Validate() == nil {
		t.Fatal("SQLite silently accepted a PostgreSQL URL")
	}
}

func TestRuntimeIdleTimeout(t *testing.T) {
	for _, value := range []string{"45s", "0s", "-1m", "bad"} {
		opt, err := parseOptions(nil, func(key string) string {
			if key == "WORKBENCH_AI_RUNTIME_IDLE_TIMEOUT" {
				return value
			}
			return ""
		}, io.Discard)
		if value == "45s" {
			if err != nil || opt.config.AIRuntimeIdleTimeout.String() != value {
				t.Fatal(opt.config.AIRuntimeIdleTimeout, err)
			}
		} else if err == nil {
			t.Fatalf("accepted %q", value)
		}
	}
}
