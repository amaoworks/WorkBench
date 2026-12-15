package investment

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"workbench/internal/contracts"
	investmentsqlc "workbench/internal/modules/investment/sqlc"
)

const (
	futuPongWait  = 60 * time.Second
	futuPingEvery = futuPongWait * 9 / 10
	futuWriteWait = 10 * time.Second
)

type futuWSClient struct {
	main       bool
	userID     string
	sessionID  string
	conn       *websocket.Conn
	send       chan []byte
	owner      string
	generation string
	upstream   *futuStream
	subs       map[browserSubKey]struct{}
}

func (c *futuWSClient) writePump() {
	defer c.conn.Close()
	ticker := time.NewTicker(futuPingEvery)
	defer ticker.Stop()
	for {
		select {
		case message, ok := <-c.send:
			if !ok {
				return
			}
			_ = c.conn.SetWriteDeadline(time.Now().Add(futuWriteWait))
			if err := c.conn.WriteMessage(websocket.TextMessage, message); err != nil {
				return
			}
		case <-ticker.C:
			if err := c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(futuWriteWait)); err != nil {
				return
			}
		}
	}
}

type futuGateway struct {
	deps       futuGatewayDeps
	connectMu  sync.Mutex
	streamMu   sync.Mutex
	enabled    bool
	mu         sync.Mutex
	subMu      sync.Mutex
	client     *futuStream
	config     *futuMarket
	rest       *futuREST
	instanceID string
	generation uint64
	nextOwner  uint64
	closed     bool
	refs       map[subKey]int
	clients    map[*futuWSClient]struct{}
}

type futuGatewayDeps struct {
	load        func(context.Context) (futuRecord, error)
	credentials func(string) (futuCredentials, error)
	db          *sql.DB
	queries     *investmentsqlc.Queries
	now         func() time.Time
	streamURL   string
}

func newFutuGateway(deps futuGatewayDeps) *futuGateway {
	instanceID, err := randomHex(16)
	if err != nil {
		instanceID = strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	if deps.streamURL == "" {
		deps.streamURL = futuStreamURL
	}
	return &futuGateway{deps: deps, enabled: true, rest: newFutuREST(), instanceID: instanceID,
		refs: make(map[subKey]int), clients: make(map[*futuWSClient]struct{})}
}

func (g *futuGateway) generationTokenLocked() string {
	return g.instanceID + ":" + strconv.FormatUint(g.generation, 10)
}

func (g *futuGateway) reset() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.config = nil
	g.closeLocked()
}

func (g *futuGateway) close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.closed = true
	g.config = nil
	g.closeLocked()
}

func (g *futuGateway) closeLocked() {
	g.generation++
	if g.client != nil {
		g.client.close()
		g.client = nil
	}
	clear(g.refs)
	for client := range g.clients {
		g.removeLocked(client)
		_ = client.conn.Close()
	}
}

func (g *futuGateway) removeLocked(client *futuWSClient) {
	if _, ok := g.clients[client]; ok {
		delete(g.clients, client)
		close(client.send)
	}
}

func (g *futuGateway) market(ctx context.Context, night bool) (*futuMarket, error) {
	g.connectMu.Lock()
	defer g.connectMu.Unlock()
	return g.marketLocked(ctx, night)
}

func (g *futuGateway) marketLocked(ctx context.Context, night bool) (*futuMarket, error) {
	if !g.enabled {
		return nil, errFutuDisabled
	}
	rec, err := g.deps.load(ctx)
	if err != nil {
		return nil, errors.New("无法读取富途配置")
	}
	if night && (!rec.Enabled || !rec.OvernightEnabled) {
		return nil, errOverlayOff
	}
	if !rec.Enabled {
		return nil, errFutuDisabled
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil, errFutuDisabled
	}
	if g.config == nil || g.config.config != rec {
		creds, err := g.deps.credentials(rec.AppKey)
		if err != nil {
			return nil, err
		}
		g.config = &futuMarket{config: rec, creds: creds, rest: g.rest, metadata: make(map[string]futuMetadataEntry), history: make(map[futuHistoryKey]time.Time)}
	}
	return g.config, nil
}

func (g *futuGateway) addWS(ctx context.Context, client *futuWSClient) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	user, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	principal, _ := contracts.CurrentPrincipal(ctx)
	g.streamMu.Lock()
	defer g.streamMu.Unlock()
	market, err := g.market(ctx, !client.main)
	if err != nil {
		return err
	}
	g.mu.Lock()
	upstream := g.client
	generation := g.generation
	if g.closed || g.config != market {
		g.mu.Unlock()
		return errors.New("富途配置已变更")
	}
	g.mu.Unlock()
	if upstream == nil {
		upstream, err = dialFutuStream(ctx, g.deps.streamURL, market)
		if errors.Is(err, errFutuStreamAuth) {
			market.rest.syncClock(ctx)
			upstream, err = dialFutuStream(ctx, g.deps.streamURL, market)
		}
		if err != nil {
			return err
		}
		g.mu.Lock()
		if g.closed || g.generation != generation || g.config != market {
			g.mu.Unlock()
			upstream.close()
			return errors.New("富途配置已变更")
		}
		g.client = upstream
		g.mu.Unlock()
		go upstream.read(g)
		go upstream.maintain()
		go func() {
			<-upstream.stop
			g.mu.Lock()
			defer g.mu.Unlock()
			if g.client == upstream {
				g.closeLocked()
			}
		}()
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed || g.client != upstream {
		return errors.New("富途行情推送已断开")
	}
	client.userID = user
	client.sessionID = principal.SessionID
	g.nextOwner++
	client.owner = g.instanceID + ":ws:" + strconv.FormatUint(g.nextOwner, 10)
	client.generation = g.generationTokenLocked()
	client.upstream = upstream
	client.subs = make(map[browserSubKey]struct{})
	g.clients[client] = struct{}{}
	ready, _ := json.Marshal(map[string]any{"stream": map[string]any{
		"status": "ready", "generation": client.generation, "owner": client.owner,
	}})
	client.send <- ready
	return nil
}

func (g *futuGateway) removeWS(client *futuWSClient) {
	g.mu.Lock()
	g.removeLocked(client)
	g.mu.Unlock()
	_ = client.conn.Close()
	g.subMu.Lock()
	defer g.subMu.Unlock()
	for key := range client.subs {
		for _, up := range streamKeys(key) {
			ctx, cancel := context.WithTimeout(context.Background(), futuWriteWait)
			err := g.releaseStream(ctx, client.upstream, up)
			cancel()
			if err != nil {
				break
			}
		}
	}
	clear(client.subs)
}

func (g *futuGateway) broadcastKL(upstream *futuStream, symbol, resolution, period string, bar futuBar) {
	if strings.HasSuffix(period, "_ba") && subIncludesBar("regular", resolution, bar) {
		return
	}
	message, _ := json.Marshal(map[string]any{"data": []any{map[string]any{
		"service": "FUTU_KL", "symbol": symbol, "resolution": resolution, "bar": bar,
	}}})
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.client != upstream {
		return
	}
	for client := range g.clients {
		for key := range client.subs {
			if key.symbol != symbol || key.resolution != resolution {
				continue
			}
			if !subIncludesBar(key.session, resolution, bar) {
				continue
			}
			keys := streamKeys(key)
			if slices.Contains(keys, subKey{symbol, period}) {
				sendFutu(client, message)
				break
			}
		}
	}
}

func subIncludesBar(session, resolution string, bar futuBar) bool {
	return len(filterFutuBars([]futuBar{bar}, session, resolution)) == 1
}

func (g *futuGateway) broadcastQuote(upstream *futuStream, q futuOvernightQuote, main, snapshot bool) {
	message, _ := json.Marshal(map[string]any{"data": []any{map[string]any{
		"service": "FUTU_QUOTE", "symbol": q.Symbol, "quote": q, "snapshot": snapshot,
	}}})
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.client != upstream {
		return
	}
	for client := range g.clients {
		if client.main != main {
			continue
		}
		if _, ok := client.subs[browserSubKey{symbol: q.Symbol}]; ok {
			sendFutu(client, message)
		}
	}
}

func sendFutu(client *futuWSClient, message []byte) {
	select {
	case client.send <- message:
	default:
	}
}

var errOverlayOff = errors.New("夜盘覆盖未启用")
