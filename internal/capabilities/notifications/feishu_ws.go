package notifications

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	db "workbench/internal/foundation/database/sqlc"
)

func (c *Channels) feishuSocket(ctx context.Context, cfg feishuConfig) {
	var res struct {
		Code int
		Data struct {
			URL          string
			ClientConfig struct{ PingInterval int }
		}
	}
	if c.request(ctx, cfg.Domain+"/callback/ws/endpoint", map[string]string{"AppID": cfg.AppID, "AppSecret": cfg.AppSecret}, map[string]string{"locale": "zh"}, &res) != nil || res.Code != 0 {
		return
	}
	u, err := url.Parse(res.Data.URL)
	if err != nil || u.Scheme != "wss" || u.User != nil || u.Fragment != "" || u.Port() != "" && u.Port() != "443" {
		return
	}
	host := strings.ToLower(u.Hostname())
	if !strings.HasSuffix(host, ".feishu.cn") && !strings.HasSuffix(host, ".larksuite.com") {
		return
	}
	service, err := strconv.ParseUint(u.Query().Get("service_id"), 10, 32)
	if err != nil {
		return
	}
	conn, _, err := c.ws.DialContext(ctx, u.String(), nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit((1 << 20) + 65536)
	interval := res.Data.ClientConfig.PingInterval
	if interval <= 0 {
		interval = 120
	}
	period := time.Duration(interval) * time.Second
	var mu sync.Mutex
	write := func(f frame) error {
		mu.Lock()
		defer mu.Unlock()
		conn.SetWriteDeadline(time.Now().Add(time.Second))
		return conn.WriteMessage(websocket.BinaryMessage, f.marshal())
	}
	stop := make(chan struct{})
	defer close(stop)
	c.wg.Go(func() {
		ticker := time.NewTicker(period)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				conn.Close()
				return
			case <-ticker.C:
				if write(frame{service: service, headers: map[string]string{"type": "ping"}}) != nil {
					conn.Close()
					return
				}
			}
		}
	})
	parts := assembler{}
	for {
		conn.SetReadDeadline(time.Now().Add(3 * period))
		kind, raw, e := conn.ReadMessage()
		if e != nil {
			return
		}
		if kind != websocket.BinaryMessage {
			continue
		}
		f, e := parseFrame(raw)
		if e != nil {
			continue
		}
		if f.method == 0 {
			if f.headers["type"] == "ping" {
				f.headers["type"] = "pong"
				if write(f) != nil {
					return
				}
			}
			continue
		}
		payload := parts.join(f, c.now())
		if payload == nil {
			continue
		}
		data, after := c.feishuEvent(ctx, cfg, payload)
		f.payload, _ = json.Marshal(map[string]any{"code": 200, "headers": nil, "data": data})
		if write(f) != nil {
			return
		}
		if after != nil {
			after()
		}
	}
}

type feishuEvent struct {
	Header struct {
		Type string `json:"event_type"`
		App  string `json:"app_id"`
	}
	Event struct {
		Sender struct {
			Type string `json:"sender_type"`
			ID   struct {
				Open string `json:"open_id"`
			} `json:"sender_id"`
		}
		Message struct {
			ID      string `json:"message_id"`
			Chat    string `json:"chat_type"`
			Type    string `json:"message_type"`
			Content string
		}
		Operator struct {
			Open string `json:"open_id"`
		}
		Action struct{ Value struct{ Action string } }
	}
}

func (c *Channels) feishuEvent(ctx context.Context, cfg feishuConfig, payload []byte) ([]byte, func()) {
	var e feishuEvent
	if json.Unmarshal(payload, &e) != nil || e.Header.App != "" && e.Header.App != cfg.AppID {
		return nil, nil
	}
	p := db.ResolvePeerParams{Channel: "feishu", Generation: cfg.Generation}
	reply := func(ctx context.Context, text string) { c.sendFeishu(ctx, cfg, p.PeerID, text, nil, nil) }
	switch e.Header.Type {
	case "im.message.receive_v1":
		m := e.Event.Message
		var body struct{ Text string }
		if m.Chat != "p2p" || m.Type != "text" || e.Event.Sender.Type != "user" || json.Unmarshal([]byte(m.Content), &body) != nil {
			return nil, nil
		}
		p.PeerID = e.Event.Sender.ID.Open
		return nil, func() { c.inbound(ctx, p, m.ID, body.Text, reply) }
	case "card.action.trigger":
		p.PeerID = e.Event.Operator.Open
		token := e.Event.Action.Value.Action
		if p.PeerID == "" || token == "" {
			return nil, nil
		}
		result := make(chan string)
		slow := make(chan struct{})
		c.wg.Go(func() {
			text := c.execute(ctx, p, token)
			select {
			case result <- text:
			case <-slow:
				reply(ctx, text)
			}
		})
		text := "处理中"
		select {
		case text = <-result:
		case <-time.After(700 * time.Millisecond):
			close(slow)
		}
		body := map[string]any{"toast": map[string]string{"type": "info", "content": text}}
		if text != "处理中" && text != denied {
			body["card"] = map[string]any{"type": "raw", "data": card(text, nil)}
		}
		raw, _ := json.Marshal(body)
		return raw, nil
	}
	return nil, nil
}
