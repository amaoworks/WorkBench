package notifications

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

func TestFeishuMultipartACK(t *testing.T) {
	tg, s, _ := setupTelegram(t)
	c := NewChannels(s, tg, nil, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	ack := make(chan frame, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		f := frame{seq: 101, log: 202, service: 1, method: 1, headers: map[string]string{"message_id": "m", "type": "card", "sum": "2"}, encoding: "utf8", kind: "json", logNew: "trace"}
		for _, i := range []string{"1", "0"} {
			f.headers["seq"] = i
			if i == "0" {
				f.payload = []byte(`{"header":{"event_type":"card.action.trigger"},`)
			} else {
				f.payload = []byte(`"event":{"operator":{"open_id":"unbound"},"action":{"value":{"action":"bad"}}}}`)
			}
			if err := conn.WriteMessage(websocket.BinaryMessage, f.marshal()); err != nil {
				t.Error(err)
				return
			}
		}
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Error(err)
			return
		}
		result, err := parseFrame(raw)
		if err != nil {
			t.Error(err)
			return
		}
		ack <- result
	}))
	defer server.Close()
	c.ws.NetDialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	c.Client.Transport = telegramTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("locale") != "zh" || r.URL.Path != "/callback/ws/endpoint" {
			t.Error("wrong discovery request")
		}
		return telegramResponse(200, `{"code":0,"data":{"URL":"wss://ws.feishu.cn/ws?service_id=1"}}`), nil
	})
	c.feishuSocket(ctx, feishuConfig{Domain: feishuDomain})
	c.Stop()
	select {
	case f := <-ack:
		var resp struct {
			Code int
			Data []byte
		}
		if f.seq != 101 || f.logNew != "trace" || json.Unmarshal(f.payload, &resp) != nil || resp.Code != 200 || !strings.Contains(string(resp.Data), denied) {
			t.Fatal(f, string(resp.Data))
		}
	default:
		t.Fatal("no ACK")
	}
}

func TestWechatProgressAndReply(t *testing.T) {
	tg, s, _ := setupTelegram(t)
	s.SetUserDirectory(activeUsers{})
	c := NewChannels(s, tg, nil, nil)
	if _, err := s.db.Exec(`INSERT INTO auth_users(id,username,display_name,password_hash,role,status,credential_version,must_change_password,created_at,updated_at) VALUES('owner','owner','Owner','hash','admin','active',1,0,1,1)`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	session := qrSession{"id", "code", time.Now().Add(time.Minute)}
	c.qr["owner"] = session
	if !c.confirmWechat(ctx, "owner", session, loginResult{Peer: "wx", BotID: "bot", Token: "test", Baseurl: ilink}) {
		t.Fatal("wechat login")
	}
	b, err := s.queries.GetBinding(ctx, db.GetBindingParams{UserID: "owner", Channel: "wechat"})
	if err != nil {
		t.Fatal(err)
	}
	if err = c.sendWechat(ctx, b, "test", nil); err == nil || err.Error() != notReady {
		t.Fatal(err)
	}
	sent := make(chan struct{})
	polls := 0
	c.Client.Transport = telegramTransport(func(r *http.Request) (*http.Response, error) {
		body, _ := io.ReadAll(r.Body)
		if r.Header.Get("AuthorizationType") != "ilink_bot_token" || r.Header.Get("Authorization") != "Bearer test" || r.Header.Get("X-WECHAT-UIN") == "" || !strings.Contains(string(body), `"channel_version":"1.0.3"`) {
			t.Error("invalid iLink request")
		}
		if strings.HasSuffix(r.URL.Path, "sendmessage") {
			if !strings.Contains(string(body), `"context_token":"ok"`) || !strings.Contains(string(body), "操作编号无效") {
				t.Error(string(body))
			}
			close(sent)
			return telegramResponse(200, `{"ret":0}`), nil
		}
		polls++
		if polls == 1 {
			return telegramResponse(200, `{"get_updates_buf":"next","msgs":[{"message_type":1,"message_id":1,"from_user_id":"wx","context_token":"ok","item_list":[{"type":1,"text_item":{"text":"9"}}]},{"message_type":1,"from_user_id":"other","context_token":"wrong"}]}`), nil
		}
		select {
		case <-sent:
		case <-ctx.Done():
			t.Error("no reply")
		}
		return telegramResponse(200, `{"errcode":-14}`), nil
	})
	c.pollWechat(ctx, b)
	c.Stop()
	state, err := s.queries.GetWechat(ctx, b.BindingID)
	status, e := c.status(ctx, "owner", "wechat")
	if err != nil || e != nil || status.Enabled || state.ContextToken != "ok" || state.GetUpdatesBuf != "next" {
		t.Fatal(status, err, e)
	}
}

func TestFeishuExpiredTokenRetry(t *testing.T) {
	tg, s, _ := setupTelegram(t)
	c := NewChannels(s, tg, nil, nil)
	cfg := feishuConfig{Domain: feishuDomain, AppID: "app"}
	note, err := s.Create(testContext(), contracts.NewNotification{SourceModule: "core", Title: "notice", Severity: "info", IdempotencyKey: "retry"})
	if err != nil {
		t.Fatal(err)
	}
	tokens, sends := 0, 0
	c.Client.Transport = telegramTransport(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/internal") {
			tokens++
			return telegramResponse(200, `{"tenant_access_token":"token","expire":7200}`), nil
		}
		sends++
		var msg map[string]string
		if json.NewDecoder(r.Body).Decode(&msg) != nil || msg["uuid"] != note.ID || msg["msg_type"] != "interactive" || !strings.Contains(msg["content"], `"action":"key"`) {
			t.Fatal(msg)
		}
		if sends == 1 {
			return telegramResponse(400, `{"code":99991663}`), nil
		}
		return telegramResponse(200, `{"code":0}`), nil
	})
	err = c.sendFeishu(t.Context(), cfg, "peer", "test", &note, []db.NotificationAction{{Label: "click", Token: "key"}})
	if err != nil || tokens != 2 || sends != 2 {
		t.Fatal(err, tokens, sends)
	}
	var count int
	if err = s.db.QueryRow("SELECT COUNT(*) FROM notification_deliveries WHERE notification_id=?", note.ID).Scan(&count); err != nil || count != 2 {
		t.Fatal(err, count)
	}
}
