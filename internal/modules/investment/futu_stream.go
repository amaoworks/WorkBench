package investment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

var errFutuStreamAuth = errors.New("富途行情推送鉴权失败")

type futuStream struct {
	conn    *websocket.Conn
	market  *futuMarket
	ops     chan struct{}
	replies chan futuStreamFrame
	stop    chan struct{}
	once    sync.Once
}

type futuStreamFrame struct {
	futuResponse
	ID      string          `json:"id"`
	Session json.RawMessage `json:"session_id"`
	Type    string          `json:"type"`
	Symbol  string          `json:"symbol"`
}

func dialFutuStream(ctx context.Context, address string, market *futuMarket) (*futuStream, error) {
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, address, nil)
	if err != nil {
		return nil, errors.New("无法连接富途行情推送")
	}
	conn.SetReadLimit(4 << 20)
	s := &futuStream{conn: conn, market: market, ops: make(chan struct{}, 1), replies: make(chan futuStreamFrame, 1), stop: make(chan struct{})}
	auth, err := s.authFrame("auth")
	if err == nil {
		err = s.write(ctx, auth)
	}
	if err != nil {
		s.close()
		return nil, err
	}
	_ = conn.SetReadDeadline(futuStreamDeadline(ctx))
	var reply futuStreamFrame
	if err = conn.ReadJSON(&reply); err != nil {
		s.close()
		return nil, errors.New("未收到富途推送鉴权结果")
	}
	if reply.code() != 0 || !reply.hasSession() {
		s.close()
		switch reply.code() {
		case 4002:
			return nil, errFutuStreamAuth
		case 4003:
			return nil, errors.New("富途行情推送权限不足")
		default:
			return nil, errors.New("富途行情推送鉴权失败")
		}
	}
	_ = conn.SetReadDeadline(time.Now().Add(futuPongWait))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(futuPongWait)) })
	return s, nil
}

func (f futuStreamFrame) hasSession() bool {
	return len(f.Session) > 0 && string(f.Session) != "null" && string(f.Session) != `""`
}

func (s *futuStream) authFrame(action string) (map[string]any, error) {
	nonce, err := randomHex(16)
	if err != nil {
		return nil, err
	}
	stamp := s.market.rest.timestamp()
	creds := s.market.creds
	signature, err := creds.sign(fmt.Sprintf("%d\n%s\nWEBSOCKET\nws/auth", stamp, nonce))
	if err != nil {
		return nil, errors.New("无法签署富途推送请求")
	}
	return map[string]any{"action": action, "id": nonce, "data": map[string]any{
		"auth_type": "appkey", "credential_id": creds.appKey, "authorization": signature, "timestamp_ms": stamp, "nonce": nonce,
	}}, nil
}

func (s *futuStream) close() {
	s.once.Do(func() { close(s.stop); _ = s.conn.Close() })
}

func futuStreamDeadline(ctx context.Context) time.Time {
	deadline := time.Now().Add(futuWriteWait)
	if limit, ok := ctx.Deadline(); ok && limit.Before(deadline) {
		return limit
	}
	return deadline
}

func (s *futuStream) write(ctx context.Context, request map[string]any) error {
	_ = s.conn.SetWriteDeadline(futuStreamDeadline(ctx))
	if err := s.conn.WriteJSON(request); err != nil {
		return errors.New("无法发送富途推送请求")
	}
	return nil
}

func (s *futuStream) exchange(ctx context.Context, request map[string]any) (futuStreamFrame, error) {
	ctx, cancel := context.WithTimeout(ctx, futuWriteWait)
	defer cancel()
	select {
	case s.ops <- struct{}{}:
		defer func() { <-s.ops }()
	case <-ctx.Done():
		return futuStreamFrame{}, ctx.Err()
	case <-s.stop:
		return futuStreamFrame{}, errors.New("富途行情推送已断开")
	}
	if err := ctx.Err(); err != nil {
		return futuStreamFrame{}, err
	}
	if err := s.write(ctx, request); err != nil {
		s.close()
		return futuStreamFrame{}, err
	}
	id, _ := request["id"].(string)
	for {
		select {
		case reply := <-s.replies:
			echo := reply.ID
			if echo == "" && reply.code() == 0 && !reply.hasSession() {
				var ack struct {
					ID string `json:"id"`
				}
				if json.Unmarshal(reply.Data, &ack) == nil {
					echo = ack.ID
				}
			}
			if echo == "" || echo == id {
				return reply, nil
			}
		case <-ctx.Done():
			s.close()
			return futuStreamFrame{}, ctx.Err()
		case <-s.stop:
			return futuStreamFrame{}, errors.New("富途行情推送已断开")
		}
	}
}

func (s *futuStream) subscribe(ctx context.Context, key subKey, subscribe bool) error {
	id, err := randomHex(12)
	if err != nil {
		return err
	}
	action := "subscribe"
	if !subscribe {
		action = "unsubscribe"
	}
	request := map[string]any{"id": id, "action": action}
	if key.period == "" {
		request["quote"] = []string{futuCode(key.symbol)}
	} else {
		request["kline"] = []map[string]string{{"symbol": futuCode(key.symbol), "period": key.period, "adjust": "none"}}
	}
	reply, err := s.exchange(ctx, request)
	if err != nil {
		return err
	}
	if reply.code() != 0 {
		if reply.code() == 4001 || reply.code() == 4002 || reply.Error.Code == "invalid_session" {
			s.close()
			return errFutuStreamAuth
		}
		if reply.code() == 4003 {
			return errors.New("富途行情推送权限不足")
		}
		return futuUpstreamError(200, reply.code(), reply.Error.Code)
	}
	for _, skipped := range reply.Skipped {
		if skipped.Code == futuCode(key.symbol) {
			return futuUnavailableSymbol(key.symbol, skipped.Reason)
		}
	}
	return nil
}

func (s *futuStream) read(g *futuGateway) {
	defer s.close()
	for {
		var frame futuStreamFrame
		if err := s.conn.ReadJSON(&frame); err != nil {
			return
		}
		switch frame.Type {
		case "QUOTE", "KLINE":
			g.streamUpdate(s, frame)
		case "":
			if frame.RetCode == nil && frame.Code == nil && !frame.hasSession() {
				continue
			}
			select {
			case s.replies <- frame:
			case <-s.stop:
				return
			}
		}
	}
}

func (s *futuStream) maintain() {
	ping := time.NewTicker(futuPingEvery)
	refresh := time.NewTicker(5 * time.Minute)
	defer ping.Stop()
	defer refresh.Stop()
	defer s.close()
	for {
		select {
		case <-ping.C:
			if s.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(futuWriteWait)) != nil {
				return
			}
		case <-refresh.C:
			request, err := s.authFrame("refresh")
			if err != nil {
				return
			}
			reply, err := s.exchange(context.Background(), request)
			if err != nil || reply.code() != 0 || !reply.hasSession() {
				return
			}
		case <-s.stop:
			return
		}
	}
}

type futuStreamBars struct {
	Period string `json:"period"`
	Adjust string `json:"adjust"`
	List   []struct {
		Time   int64   `json:"time_ms"`
		Open   float64 `json:"open_price"`
		High   float64 `json:"high_price"`
		Low    float64 `json:"low_price"`
		Close  float64 `json:"close_price"`
		Volume float64 `json:"volume"`
	} `json:"kl_list"`
}

func (g *futuGateway) streamUpdate(client *futuStream, frame futuStreamFrame) {
	symbol, ok := futuSymbolFromCode(frame.Symbol)
	if !ok {
		return
	}
	switch frame.Type {
	case "QUOTE":
		var row futuQuoteRow
		if json.Unmarshal(frame.Data, &row) != nil {
			return
		}
		now := g.deps.now()
		for _, main := range []bool{true, false} {
			if !main && (!client.market.config.OvernightEnabled || !isOvernightET(now)) {
				continue
			}
			if quote, ok := row.quote(symbol, "", now, client.market.config.OvernightEnabled, !main); ok {
				g.broadcastQuote(client, quote, main, false)
			}
		}
	case "KLINE":
		var data futuStreamBars
		if json.Unmarshal(frame.Data, &data) != nil || (data.Adjust != "" && data.Adjust != "none") {
			return
		}
		base, _, _ := strings.Cut(data.Period, "_")
		for resolution, p := range futuPeriods {
			if p.stream != base {
				continue
			}
			for _, row := range data.List {
				bar, ok := normalizeFutuBar(resolution, row.Time, 0, row.Open, row.High, row.Low, row.Close, row.Volume)
				if ok {
					g.broadcastKL(client, symbol, resolution, data.Period, bar)
				}
			}
			return
		}
	}
}
