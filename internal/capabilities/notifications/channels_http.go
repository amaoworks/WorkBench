package notifications

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func (c *Channels) Register(r chi.Router, admin func(http.Handler) http.Handler) {
	const root = "/api/settings/channels"
	r.Get(root, c.overview)
	r.Post(root+"/{channel}/bind-code", c.bindCode)
	r.Delete(root+"/{channel}", c.unbind)
	r.Post(root+"/wechat/qr", c.wechatQR)
	r.Get(root+"/wechat/qr/{sessionId}", c.wechatQR)
	for _, path := range []string{root + "/wechat", "/api/settings/feishu/recipient"} {
		r.Get(path, c.recipient)
		r.Put(path, c.recipient)
		r.Post(path+"/test", c.recipient)
	}
	a := r.With(admin)
	a.Get("/api/settings/feishu", c.feishuAdmin)
	a.Put("/api/settings/feishu", c.feishuAdmin)
	a.Post("/api/settings/feishu/test", c.feishuAdmin)
	a.Get("/api/settings/feishu/recipients/{userID}", c.recipient)
	a.Put("/api/settings/feishu/recipients/{userID}", c.recipient)
}

type channelStatus struct {
	Enabled    bool `json:"enabled"`
	Configured bool `json:"configured"`
	Verified   bool `json:"verified"`
	PushReady  bool `json:"pushReady"`
}

func (c *Channels) status(ctx context.Context, uid, ch string) (channelStatus, error) {
	var s channelStatus
	q := db.New(c.db)
	b, err := q.GetBinding(ctx, db.GetBindingParams{UserID: uid, Channel: ch})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return s, err
	}
	switch ch {
	case "telegram":
		var cfg telegramConfig
		if err := c.tg.load(ctx, ch, &cfg); err != nil {
			return s, err
		}
		r, err := c.tg.recipient(ctx, uid)
		if err != nil {
			return s, err
		}
		s.Configured = r.ChatID != "" && r.BotGeneration == cfg.Generation
		s.Enabled = s.Configured && r.Enabled == 1
		s.Verified = s.Configured && b.Verified == 1 && b.PeerID == r.ChatID && b.Generation == cfg.Generation
		s.PushReady = s.Enabled && cfg.Enabled
	case "feishu":
		cfg, err := c.feishuConfig(ctx)
		if err != nil {
			return s, err
		}
		s.Configured = b.PeerID != "" && b.Generation == cfg.Generation
		s.Enabled = s.Configured && b.Enabled == 1
		s.Verified = s.Configured && b.Verified == 1
		s.PushReady = s.Enabled && cfg.Enabled
	case "wechat":
		if b.BindingID == "" {
			return s, nil
		}
		state, err := q.GetWechat(ctx, b.BindingID)
		if err != nil {
			return s, err
		}
		s.Configured = true
		s.Enabled = b.Enabled == 1
		s.Verified = b.Verified == 1
		s.PushReady = s.Enabled && s.Verified && state.ContextToken != ""
	}
	return s, nil
}

func (c *Channels) overview(w http.ResponseWriter, r *http.Request) {
	out := map[string]channelStatus{}
	for _, ch := range []string{"telegram", "feishu", "wechat"} {
		s, err := c.status(r.Context(), contracts.UserID(r.Context()), ch)
		if err != nil {
			httpapi.Error(w, 500, "settings_failed", "无法读取渠道设置")
			return
		}
		out[ch] = s
	}
	httpapi.Write(w, 200, out)
}

func (c *Channels) bindCode(w http.ResponseWriter, r *http.Request) {
	uid, ch := contracts.UserID(r.Context()), r.PathValue("channel")
	if ch != "telegram" && ch != "feishu" {
		httpapi.Error(w, 400, "invalid_channel", "渠道无效")
		return
	}
	if !c.allowRequest(ch+":"+uid, 5) {
		httpapi.Error(w, 429, "rate_limited", "请稍后再试")
		return
	}
	code, expires, err := c.issue(r.Context(), uid, ch)
	if err != nil {
		httpapi.Error(w, 409, "channel_disabled", "渠道未启用")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, 201, map[string]any{"code": code, "expiresAt": expires})
}

func (c *Channels) unbind(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid, ch := contracts.UserID(ctx), r.PathValue("channel")
	switch ch {
	case "telegram":
		c.tg.mu.Lock()
		defer c.tg.mu.Unlock()
	case "feishu":
	case "wechat":
		c.mu.Lock()
		c.stop("wechat:" + uid)
		delete(c.qr, uid)
		c.mu.Unlock()
	default:
		httpapi.Error(w, 400, "invalid_channel", "渠道无效")
		return
	}
	tx, err := c.db.BeginTx(ctx, nil)
	if err == nil {
		defer tx.Rollback()
		q := db.New(tx)
		err = clearBinding(ctx, q, uid, ch)
		if err == nil && ch == "telegram" {
			err = q.RemoveTelegramRecipient(ctx, uid)
		}
		if err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		httpapi.Error(w, 500, "unbind_failed", "解绑失败")
		return
	}
	c.mu.Lock()
	for b, cancel := range c.activeChats {
		if b.UserID == uid && b.Channel == ch {
			cancel()
		}
	}
	c.mu.Unlock()
	w.WriteHeader(204)
}
