package investment

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const testFutuKey = "fixture-app"

type fakeFutu struct {
	server       *httptest.Server
	mu           sync.Mutex
	basicQotList []map[string]any
	quoteN       int
	quoteError   string
	staticTypes  map[string]string
	history      func(*http.Request) (int, any)
	lastInterval string
	lastSession  string
	loggedOut    bool
	subStarted   chan struct{}
	releaseSub   chan struct{}
	conn         *websocket.Conn
	writeMu      sync.Mutex
}

func setupFutu(t *testing.T, m *Module) *fakeFutu {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeFutu{basicQotList: []map[string]any{
		{"code": "US.AAPL", "name": "Apple", "last_price": 100, "overnight": map[string]any{"price": 101}},
	}}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" {
			f.serveStream(t, w, r, pub)
			return
		}
		if r.URL.Path == "/api/v1.0/server-time" {
			_ = json.NewEncoder(w).Encode(map[string]string{"server_time_ms": "1797256800000"})
			return
		}
		body, _ := io.ReadAll(r.Body)
		digest := ""
		if len(body) > 0 {
			hash := sha256.Sum256(body)
			digest = hex.EncodeToString(hash[:])
		}
		line := strings.Join([]string{r.Header.Get("X-Timestamp"), r.Method, r.URL.EscapedPath(), r.URL.RawQuery, digest}, "\n")
		sig, _ := base64.StdEncoding.DecodeString(r.Header.Get("Authorization"))
		if r.Header.Get("X-Api-Key") != testFutuKey || r.Header.Get("X-Nonce") == "" || !ed25519.Verify(pub, []byte(line), sig) {
			t.Error("incorrect signed REST request")
			w.WriteHeader(401)
			return
		}
		var request struct {
			Codes []string `json:"code_list"`
		}
		_ = json.Unmarshal(body, &request)
		f.mu.Lock()
		defer f.mu.Unlock()
		code, data := 0, any(map[string]any{})
		switch {
		case strings.HasSuffix(r.URL.Path, "/permissions"):
			data = map[string]any{"open_api_granted": true, "markets": []any{map[string]any{"market": "US", "items": []any{
				map[string]string{"category": "stock", "level": "LV1"}, map[string]string{"category": "overnight", "level": "LV1"},
			}}}}
		case strings.Contains(r.URL.Path, "/quotas/"):
			data = map[string]any{"used": 0, "remaining": 100}
		case strings.HasSuffix(r.URL.Path, "/stock-basicinfo"):
			rows := make([]map[string]any, 0)
			for _, symbol := range request.Codes {
				kind := f.staticTypes[strings.TrimPrefix(symbol, "US.")]
				if kind == "" {
					kind = "STOCK"
				}
				rows = append(rows, map[string]any{"code": symbol, "name": symbol, "stock_type": kind, "exchange": "NASDAQ", "state": "NORMAL"})
			}
			data = map[string]any{"basic_list": rows}
		case strings.HasSuffix(r.URL.Path, "/stock-quote"):
			f.quoteN++
			if f.loggedOut {
				code = -12001
			}
			if f.quoteError != "" {
				code = -9
			}
			data = map[string]any{"quote_list": f.basicQotList}
		case strings.HasSuffix(r.URL.Path, "/history-kline"), strings.HasSuffix(r.URL.Path, "/cur-kline"):
			f.lastSession, f.lastInterval = r.URL.Query().Get("extended_time"), r.URL.Query().Get("ktype")
			if f.history != nil {
				status, payload := f.history(r)
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(payload)
				return
			}
			data = map[string]any{"kline_list": []any{}}
		default:
			t.Errorf("unexpected upstream REST endpoint %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": code, "data": data})
	}))
	t.Cleanup(f.server.Close)
	m.futu.rest.origin = f.server.URL
	m.futu.deps.streamURL = "ws" + strings.TrimPrefix(f.server.URL, "http") + "/ws"
	m.futu.deps.credentials = func(appKey string) (futuCredentials, error) {
		if appKey != "" && appKey != testFutuKey {
			t.Errorf("unexpected key %q", appKey)
		}
		return futuCredentials{testFutuKey, key}, nil
	}
	m.futu.deps.load = m.loadFutu
	return f
}

func (f *fakeFutu) serveStream(t *testing.T, w http.ResponseWriter, r *http.Request, pub ed25519.PublicKey) {
	upgrader := websocket.Upgrader{}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	f.mu.Lock()
	f.conn = conn
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		if f.conn == conn {
			f.conn = nil
		}
		f.mu.Unlock()
	}()
	for {
		var event struct {
			ID     string
			Action string
			Data   struct {
				Key       string      `json:"credential_id"`
				Signature string      `json:"authorization"`
				Timestamp json.Number `json:"timestamp_ms"`
				Nonce     string
			}
		}
		if err := conn.ReadJSON(&event); err != nil {
			return
		}
		var reply any
		switch event.Action {
		case "auth", "refresh":
			raw := event.Data.Timestamp.String() + "\n" + event.Data.Nonce + "\nWEBSOCKET\nws/auth"
			sig, _ := base64.StdEncoding.DecodeString(event.Data.Signature)
			if event.Data.Key != testFutuKey || event.Data.Nonce == "" || !ed25519.Verify(pub, []byte(raw), sig) {
				t.Error("incorrect signed stream request")
				return
			}
			reply = map[string]any{"id": event.ID, "session_id": "123"}
		case "subscribe", "unsubscribe":
			if f.subStarted != nil && event.Action == "subscribe" {
				f.subStarted <- struct{}{}
				<-f.releaseSub
			}
			reply = map[string]any{"ret_code": 0, "data": map[string]any{"id": event.ID}}
		default:
			t.Errorf("unexpected action %q", event.Action)
			return
		}
		f.writeMu.Lock()
		err = conn.WriteJSON(reply)
		f.writeMu.Unlock()
		if err != nil {
			return
		}
	}
}

func (f *fakeFutu) pushBar(t *testing.T, symbol, period string, at time.Time, price float64) {
	t.Helper()
	f.mu.Lock()
	conn := f.conn
	f.mu.Unlock()
	f.writeMu.Lock()
	defer f.writeMu.Unlock()
	err := conn.WriteJSON(map[string]any{"type": "KLINE", "symbol": futuCode(symbol), "data": map[string]any{
		"period": period, "adjust": "none", "kl_list": []any{map[string]any{
			"time_ms": at.Add(5 * time.Minute).UnixMilli(), "open_price": price, "high_price": price, "low_price": price, "close_price": price, "volume": 100,
		}},
	}})
	if err != nil {
		t.Fatal(err)
	}
}

func TestFutuSettingsDefaultAndMissingPEM(t *testing.T) {
	m := openInvestmentModule(t)
	r := httptest.NewRecorder()
	m.getFutu(r, testRequest("GET", "/", nil))
	requireStatus(t, r, 200)
	if !strings.Contains(r.Body.String(), `"keyFileConfigured":false`) {
		t.Fatal(r.Body.String())
	}
	r = httptest.NewRecorder()
	m.saveFutu(r, testRequest("PUT", "/", strings.NewReader(`{"enabled":true,"appKey":"fixture"}`)))
	requireStatus(t, r, 400)
}

func TestFutuUpstreamDisconnectReplacesGeneration(t *testing.T) {
	m, f := newFutuBrowserFixture(t)
	a := openFutuBrowser(t, m)
	futuBrowserCommand(t, m, a, "ADD", "5")
	f.mu.Lock()
	_ = f.conn.Close()
	f.mu.Unlock()
	if _, _, err := a.conn.ReadMessage(); err == nil {
		t.Fatal("browser stream stayed open after upstream disconnected")
	}
	b := openFutuBrowser(t, m)
	if a.generation == b.generation {
		t.Fatal("generation reused")
	}
	if futuBrowserCommand(t, m, a, "UNSUB", "5").Applied {
		t.Fatal("stale command accepted")
	}
	futuBrowserCommand(t, m, b, "ADD", "5")
	assertFutuBrowserCounts(t, m.futu, 0, 1)
}

func TestFutuHistoryPaginatesAndAlignsAtSessionBoundary(t *testing.T) {
	m, f := mainFutuFixture(t)
	from := time.Date(2026, 11, 17, 9, 30, 0, 0, nyZone)
	f.history = func(r *http.Request) (int, any) {
		q := r.URL.Query()
		if q.Get("autype") != "0" || q.Get("extended_time") != "0" || q.Get("ktype") != "6" {
			t.Errorf("wrong query %v", q)
		}
		if q.Get("page_token") == "" {
			if q.Get("end") != "2026-11-18" {
				t.Errorf("wrong end day %v", q)
			}
			return 200, map[string]any{"ret_code": 0, "data": map[string]any{"kline_list": []futuRESTBar{restBar(from.Add(2*time.Minute*5), 101)}}, "pagination": map[string]any{"has_more": true, "next_page_token": "abc"}}
		}
		if q.Get("page_token") != "abc" || q.Has("end") {
			t.Errorf("wrong token query %v", q)
		}
		return 200, map[string]any{"ret_code": 0, "data": map[string]any{"kline_list": []futuRESTBar{restBar(from.Add(5*time.Minute), 100)}, "volume_precision": 1}}
	}
	bars, err := m.futu.kline(context.Background(), "AAPL", "5", "regular", from.UnixMilli(), from.Add(time.Hour).UnixMilli(), true)
	if err != nil || len(bars) != 2 || bars[0].Time != from.UnixMilli() || bars[0].Volume != 10 || bars[1].Close != 101 {
		t.Fatalf("bars=%+v err=%v", bars, err)
	}
}

func TestFutuCurrentKlineUsesCurrentPriceFields(t *testing.T) {
	m, f := mainFutuFixture(t)
	at := time.Date(2026, 12, 14, 9, 35, 0, 0, nyZone)
	f.history = func(r *http.Request) (int, any) {
		if !strings.HasSuffix(r.URL.Path, "/cur-kline") || r.URL.Query().Get("num") != "370" {
			t.Errorf("unexpected current K line request %s", r.URL)
		}
		row := map[string]any{"time_key": at.UnixMilli(), "open_price": 100, "high_price": 102, "low_price": 99, "close_price": 101, "volume": 50}
		return 200, map[string]any{"ret_code": 0, "data": map[string]any{"kline_list": []any{row}}}
	}
	r := httptest.NewRecorder()
	m.getFutuKline(r, testRequest("GET", "/kline?symbol=AAPL&session=regular&resolution=5", nil))
	requireStatus(t, r, 200)
	var result struct{ Candles []futuBar }
	if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil || len(result.Candles) != 1 ||
		result.Candles[0].Time != at.Add(-5*time.Minute).UnixMilli() || result.Candles[0].Close != 101 {
		t.Fatalf("current K line: %s (%v)", r.Body, err)
	}
}
