package investment

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type futuBrowser struct {
	conn       *websocket.Conn
	owner      string
	generation string
}

func newFutuBrowserFixture(t *testing.T) (*Module, *fakeOpenD) {
	t.Helper()
	fake := startFakeOpenD(t)
	module := openInvestmentModule(t)
	module.deps.FutuOpenDAddress = fake.addr()
	if err := module.storeFutu(testContext(context.Background()), futuRecord{Enabled: true, OvernightEnabled: true}); err != nil {
		t.Fatal(err)
	}
	return module, fake
}

func openFutuBrowser(t *testing.T, module *Module) futuBrowser {
	t.Helper()
	server := httptest.NewServer(testAuthenticated(module.serveFutuStream))
	t.Cleanup(server.Close)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var ready struct {
		Stream struct {
			Status     string `json:"status"`
			Generation string `json:"generation"`
			Owner      string `json:"owner"`
		} `json:"stream"`
	}
	if err := conn.ReadJSON(&ready); err != nil {
		t.Fatal(err)
	}
	if ready.Stream.Status != "ready" || ready.Stream.Generation == "" || ready.Stream.Owner == "" {
		t.Fatalf("invalid ready: %+v", ready)
	}
	return futuBrowser{conn: conn, owner: ready.Stream.Owner, generation: ready.Stream.Generation}
}

func waitFutuBrowserRemoved(t *testing.T, gateway *futuGateway, owner string, basic, kline int) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		gateway.mu.Lock()
		online := false
		for client := range gateway.clients {
			online = online || client.owner == owner
		}
		countsMatch := true
		for sub, want := range map[int]int{subTypeBasic: basic, subTypeKL5Min: kline} {
			lease := gateway.refs[subKey{symbol: "AAPL", sub: sub}]
			countsMatch = countsMatch && ((lease == nil && want == 0) || (lease != nil && lease.count == want))
		}
		gateway.mu.Unlock()
		if !online && countsMatch {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("disconnected owner's references were not reclaimed")
}
