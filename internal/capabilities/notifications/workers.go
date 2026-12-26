package notifications

import (
	"context"
	"database/sql"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"workbench/internal/capabilities/ai"
	"workbench/internal/capabilities/conversation"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

type Channels struct {
	db      *sql.DB
	users   contracts.UserDirectory
	runtime *ai.ToolRuntime
	chat    *conversation.Service
	allowed func(contracts.ModuleID) bool
	now     func() time.Time
	service *Service
	tg      *Telegram
	Client  *http.Client
	ws      *websocket.Dialer

	mu           sync.Mutex
	root         context.Context
	cancel       context.CancelFunc
	workers      map[string]context.CancelFunc
	wg           sync.WaitGroup
	rates        map[string][]time.Time
	qr           map[string]qrSession
	tails        map[db.ResolvePeerParams]chan struct{}
	activeChats  map[*db.ChannelBinding]context.CancelFunc
	queue, turns chan struct{}
	settingsMu   sync.Mutex
	feishuMu     sync.Mutex
	access       tenantToken
}

func NewChannels(s *Service, t *Telegram, r *ai.ToolRuntime, chat *conversation.Service) *Channels {
	c := &Channels{
		db: s.db, users: s.users, runtime: r, chat: chat, allowed: t.allowed, now: time.Now, service: s, tg: t,
		Client:      restrictedClient(35 * time.Second),
		ws:          &websocket.Dialer{NetDialContext: publicDialer.DialContext, HandshakeTimeout: 10 * time.Second},
		workers:     make(map[string]context.CancelFunc),
		rates:       make(map[string][]time.Time),
		qr:          make(map[string]qrSession),
		tails:       make(map[db.ResolvePeerParams]chan struct{}),
		activeChats: make(map[*db.ChannelBinding]context.CancelFunc),
		queue:       make(chan struct{}, 64), turns: make(chan struct{}, 4),
	}
	t.channels = c
	return c
}

func (c *Channels) Start(ctx context.Context) {
	c.mu.Lock()
	c.root, c.cancel = context.WithCancel(ctx)
	c.mu.Unlock()
	c.reload("telegram")
	c.reload("feishu")
	bindings, err := db.New(c.db).EnabledWechat(ctx)
	if err != nil {
		c.tg.logger.Error("无法加载微信绑定")
		return
	}
	for _, b := range bindings {
		c.reload("wechat:" + b.UserID)
	}
}

func (c *Channels) Stop() {
	c.mu.Lock()
	if c.cancel != nil {
		c.cancel()
	}
	c.mu.Unlock()
	c.wg.Wait()
}

func (c *Channels) stop(key string) {
	if cancel := c.workers[key]; cancel != nil {
		cancel()
		delete(c.workers, key)
	}
}

func (c *Channels) RevokeUser(uid string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stop("wechat:" + uid)
	delete(c.qr, uid)
	for key, cancel := range c.activeChats {
		if key.UserID == uid {
			cancel()
		}
	}
}

func (c *Channels) UserEnabled(uid string) { c.reload("wechat:" + uid) }

func (c *Channels) reload(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stop(key)
	if c.root == nil || c.root.Err() != nil {
		return
	}
	ctx, cancel := context.WithCancel(c.root)
	c.workers[key] = cancel
	c.wg.Go(func() {
		defer cancel()
		switch key {
		case "telegram":
			var cfg telegramConfig
			if c.tg.load(ctx, key, &cfg) == nil && cfg.Enabled {
				c.pollTelegram(ctx, cfg)
			}
		case "feishu":
			cfg, err := c.feishuConfig(ctx)
			if err == nil && cfg.Enabled {
				for ctx.Err() == nil {
					c.feishuSocket(ctx, cfg)
					pause(ctx, 5*time.Second)
				}
			}
		default:
			uid := key[len("wechat:"):]
			b, e := db.New(c.db).GetBinding(ctx, db.GetBindingParams{UserID: uid, Channel: "wechat"})
			if e == nil && b.Enabled == 1 && b.Verified == 1 {
				if ok, _ := c.users.IsUserActive(ctx, uid); ok {
					c.pollWechat(ctx, b)
				}
			}
		}
	})
}

func pause(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}
