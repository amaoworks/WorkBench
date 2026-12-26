package webhooks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/database"
	"workbench/internal/foundation/events"
)

func TestAddressPolicy(t *testing.T) {
	for _, raw := range []string{
		"127.0.0.1", "::1", "::ffff:127.1.2.3", "169.254.169.254", "fe80::1", "0.0.0.0", "::", "224.0.0.1",
		"100.100.100.200", "fd00:ec2::254",
	} {
		if allowed(netip.MustParseAddr(raw), true) {
			t.Error(raw)
		}
	}
	for _, raw := range []string{"10.0.0.1", "192.168.1.2", "fd00::4"} {
		ip := netip.MustParseAddr(raw)
		if allowed(ip, false) || !allowed(ip, true) {
			t.Error(raw)
		}
	}
	if !allowed(netip.MustParseAddr("8.8.8.8"), false) {
		t.Fatal("public address blocked")
	}
}

func TestSignedPartialRetry(t *testing.T) {
	ctx := contracts.WithPrincipal(t.Context(), contracts.Principal{UserID: "owner", Role: contracts.RoleUser})
	d, err := database.Open(ctx, database.Config{Path: filepath.Join(t.TempDir(), "hooks.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.MigrateCore(ctx); err != nil {
		t.Fatal(err)
	}
	hits := map[string]int{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		id := r.Header.Get("X-Workbench-Delivery")
		mac := hmac.New(sha256.New, []byte("secret"))
		mac.Write([]byte(r.Header.Get("X-Workbench-Timestamp") + "." + id + "."))
		mac.Write(body)
		if r.Header.Get("X-Workbench-Signature") != "v1="+hex.EncodeToString(mac.Sum(nil)) || strings.Contains(string(body), "userId") || !strings.Contains(string(body), `"taskId":"abc"`) {
			t.Error("invalid webhook", string(body))
		}
		hits[id]++
		if id == "b.event" && hits[id] == 1 {
			w.WriteHeader(503)
		}
	}))
	defer server.Close()
	sql := d.SQL()
	for _, stmt := range []string{
		`INSERT INTO auth_users VALUES('owner','admin','admin','','admin','active',1,0,1,1)`,
		`INSERT INTO events_log(id,topic,schema_version,source_module,payload_json,occurred_at,available_at,created_at,user_id) VALUES('event','todo.task.created',1,'todo','{}',1,1,1,'owner')`,
	} {
		if _, err := sql.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"a", "b"} {
		if _, err := sql.Exec("INSERT INTO webhooks(id,user_id,name,url,secret,enabled,created_at,activated_at) VALUES(?,'owner','test',?,'secret',1,1,1)", id, server.URL); err != nil {
			t.Fatal(err)
		}
		if _, err := sql.Exec("INSERT INTO webhook_topics VALUES(?,'todo.task.created')", id); err != nil {
			t.Fatal(err)
		}
	}
	service := New(sql, false)
	consumer := service.Consumer()
	dispatcher, err := events.NewDispatcher(sql, events.NewStore(sql), []contracts.EventConsumer{consumer}, func(contracts.ModuleID) bool { return true }, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := dispatcher.Register(ctx); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := sql.QueryRow("SELECT count(*) FROM event_deliveries").Scan(&n); err != nil || n != 0 {
		t.Fatal("backfill", n, err)
	}
	e := contracts.Event{ID: "event", UserID: "owner", Topic: "todo.task.created", OccurredAt: time.Now(), Payload: []byte(`{"userId":"owner","taskId":"abc"}`)}
	if err := consumer.Handler(ctx, e); err == nil || len(hits) != 0 {
		t.Fatal("loopback dial allowed")
	}
	service.client = server.Client()
	if err := consumer.Handler(ctx, e); err == nil {
		t.Fatal("expected retry")
	}
	if err := consumer.Handler(ctx, e); err != nil {
		t.Fatal(err)
	}
	if hits["a.event"] != 1 || hits["b.event"] != 2 {
		t.Fatal(hits)
	}
}
