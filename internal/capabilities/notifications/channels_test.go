package notifications

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"workbench/internal/capabilities/ai"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

func TestBoundActionClaimAndHistory(t *testing.T) {
	tg, s, now := setupTelegram(t)
	s.SetUserDirectory(activeUsers{})
	if _, err := s.db.Exec(`INSERT INTO auth_users(id,username,display_name,password_hash,role,status,credential_version,must_change_password,created_at,updated_at) VALUES('owner','owner','Owner','hash','admin','active',1,0,1,1)`); err != nil {
		t.Fatal(err)
	}
	ctx := testContext()
	calls := 0
	tool := contracts.AITool{Name: "todo.snooze_reminder", Module: "todo", SchemaVersion: 1, Risk: contracts.ToolRiskLowWrite,
		ParametersSchema: json.RawMessage(`{"type":"object","properties":{"revision":{"type":"integer"},"until":{"type":"string"}},"required":["revision","until"],"additionalProperties":false}`),
		Handler: func(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
			calls++
			var args struct {
				Until    time.Time
				Revision int
			}
			if contracts.IsAdmin(ctx) || contracts.UserID(ctx) != "owner" || call.IdempotencyKey != "notification:"+call.ID+":1" || json.Unmarshal(call.Arguments, &args) != nil || args.Revision != 2 || !args.Until.Equal(now.Add(15*time.Minute)) {
				t.Fatal(call)
			}
			return contracts.ToolResult{}, nil
		}}
	runtime, err := ai.NewToolRuntime(s.db, []contracts.AITool{tool}, tg.allowed)
	if err != nil {
		t.Fatal(err)
	}
	c := NewChannels(s, tg, runtime, nil)
	c.now = s.now
	peer := db.ResolvePeerParams{Channel: "telegram", PeerID: "123"}
	code, _, err := c.issue(ctx, "owner", "telegram")
	if err != nil || !c.bind(ctx, peer, code) || c.bind(ctx, peer, code) {
		t.Fatal("one-time binding", err)
	}
	if _, err = s.db.Exec(`INSERT INTO auth_users(id,username,display_name,password_hash,role,status,credential_version,must_change_password,created_at,updated_at) VALUES('bob','bob','Bob','hash','user','active',1,0,1,1)`); err != nil {
		t.Fatal(err)
	}
	code, _, err = c.issue(ctx, "bob", "telegram")
	if err != nil || c.bind(ctx, peer, code) {
		t.Fatal("peer stolen", err)
	}
	a := contracts.NotificationAction{Label: "推迟", ToolName: tool.Name, SnoozeMinutes: 15, Arguments: json.RawMessage(`{"revision":2}`)}
	input := contracts.NewNotification{SourceModule: "todo", External: true, Severity: "info", Title: "due", IdempotencyKey: "due", Actions: []contracts.NotificationAction{a, a}}
	note, err := s.Create(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	actions, err := s.queries.LiveActions(ctx, db.LiveActionsParams{UserID: "owner", NotificationID: note.ID})
	if err != nil || len(actions) != 2 {
		t.Fatal(actions, err)
	}
	token := actions[0].Token
	if c.execute(ctx, peer, token) != "操作已过期" {
		t.Fatal("undelivered action")
	}
	tg.client.Transport = telegramTransport(func(r *http.Request) (*http.Response, error) {
		var body struct {
			Markup struct {
				Buttons [][]map[string]string `json:"inline_keyboard"`
			} `json:"reply_markup"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Markup.Buttons) != 2 || body.Markup.Buttons[0][0]["callback_data"] != "a:"+token {
			t.Fatal(body)
		}
		return telegramResponse(200, `{"ok":true}`), nil
	})
	if err = tg.Deliver(ctx, note); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(time.Minute)
	if !strings.HasPrefix(c.execute(ctx, peer, token), "已推迟至") || c.execute(ctx, peer, actions[1].Token) != "该提醒已处理" || calls != 1 {
		t.Fatal("claim failed", calls)
	}
	s.RecordDelivery(ctx, note, "wechat", *now, errors.New("secret"))
	h := NewHTTPHandler(s, nil)
	page := func(ctx context.Context, cursor string) string {
		w := httptest.NewRecorder()
		h.Deliveries(w, httptest.NewRequest("GET", "/?limit=1&cursor="+cursor, nil).WithContext(ctx))
		if w.Code != 200 || strings.Contains(w.Body.String(), "secret") {
			t.Fatal(w.Body.String())
		}
		return w.Body.String()
	}
	var first struct{ NextCursor string }
	if json.Unmarshal([]byte(page(ctx, "")), &first) != nil || first.NextCursor == "" || !strings.Contains(page(ctx, first.NextCursor), "telegram") || strings.Contains(page(contracts.WithPrincipal(ctx, contracts.Principal{UserID: "bob", Role: contracts.RoleAdmin}), ""), note.ID) {
		t.Fatal("delivery pagination/isolation")
	}
}
