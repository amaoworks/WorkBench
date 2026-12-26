package notifications

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func (c *Channels) feishuAdmin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.Method == "PUT" {
		c.settingsMu.Lock()
		defer c.settingsMu.Unlock()
	}
	cfg, err := c.feishuConfig(ctx)
	if err != nil {
		httpapi.Error(w, 500, "settings_failed", "无法读取飞书设置")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "GET" {
		httpapi.Write(w, 200, map[string]any{"enabled": cfg.Enabled, "appId": cfg.AppID, "domain": cfg.Domain, "hasAppSecret": cfg.AppSecret != ""})
		return
	}
	var in struct {
		Enabled                  *bool
		AppID, AppSecret, Domain string
		ClearAppSecret           bool
	}
	if httpapi.Decode(w, r, &in, 4096) != nil || in.ClearAppSecret && in.AppSecret != "" {
		httpapi.Error(w, 400, "invalid_settings", "飞书设置无效")
		return
	}
	old := cfg
	if in.Enabled != nil {
		cfg.Enabled = *in.Enabled
	}
	if in.AppID != "" {
		cfg.AppID = strings.TrimSpace(in.AppID)
	}
	if in.Domain != "" {
		cfg.Domain = strings.TrimRight(strings.TrimSpace(in.Domain), "/")
	}
	if in.AppSecret != "" || in.ClearAppSecret {
		cfg.AppSecret = strings.TrimSpace(in.AppSecret)
	}
	if cfg.Domain != feishuDomain && cfg.Domain != "https://open.larksuite.com" || (cfg.Enabled || r.Method == "POST") && (cfg.AppSecret == "" || cfg.AppID == "") {
		httpapi.Error(w, 400, "invalid_settings", "飞书设置无效")
		return
	}
	if r.Method == "POST" {
		if _, err = c.tenant(ctx, cfg, ""); err != nil {
			httpapi.Error(w, 502, "test_failed", "飞书认证失败")
			return
		}
		httpapi.Write(w, 200, map[string]bool{"ok": true})
		return
	}
	if cfg.AppID != old.AppID || cfg.Domain != old.Domain {
		cfg.Generation++
	}
	if cfg.Enabled && (!old.Enabled || cfg.Generation != old.Generation) {
		cfg.ActivatedAt = c.now().UnixMilli()
	}
	if c.tg.save(ctx, "feishu", cfg) != nil {
		httpapi.Error(w, 500, "settings_failed", "无法保存飞书设置")
		return
	}
	c.reload("feishu")
	httpapi.Write(w, 200, map[string]bool{"saved": true})
}

func (c *Channels) recipient(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid := contracts.UserID(ctx)
	ch := "feishu"
	if strings.HasPrefix(r.URL.Path, "/api/settings/channels/wechat") {
		ch = "wechat"
	}
	mapping := r.PathValue("userID") != ""
	if mapping {
		uid = r.PathValue("userID")
	}
	if active, err := c.users.IsUserActive(ctx, uid); err != nil || !active {
		httpapi.Error(w, 404, "user_not_found", "用户不存在")
		return
	}
	q := db.New(c.db)
	b, err := q.GetBinding(ctx, db.GetBindingParams{UserID: uid, Channel: ch})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		httpapi.Error(w, 500, "settings_failed", "无法读取接收设置")
		return
	}
	s, err := c.status(ctx, uid, ch)
	if err != nil {
		httpapi.Error(w, 500, "settings_failed", "无法读取接收设置")
		return
	}
	if r.Method == "GET" {
		if mapping {
			httpapi.Write(w, 200, struct {
				channelStatus
				OpenID string `json:"openId"`
			}{s, b.PeerID})
		} else {
			httpapi.Write(w, 200, s)
		}
		return
	}
	var cfg feishuConfig
	if ch == "feishu" {
		cfg, err = c.feishuConfig(ctx)
		if err != nil {
			httpapi.Error(w, 500, "settings_failed", "无法读取飞书设置")
			return
		}
	}
	if r.Method == "POST" {
		if !s.PushReady {
			msg := "渠道未就绪"
			if ch == "wechat" {
				msg = notReady
			}
			httpapi.Error(w, 409, "not_ready", msg)
			return
		}
		if ch == "wechat" {
			err = c.sendWechat(ctx, b, "Workbench 测试通知", nil)
		} else {
			err = c.sendFeishu(ctx, cfg, b.PeerID, "Workbench 测试通知", nil, nil)
		}
		if err != nil {
			httpapi.Error(w, 502, "test_failed", "测试推送失败")
			return
		}
		httpapi.Write(w, 200, map[string]bool{"ok": true})
		return
	}
	var in struct {
		Enabled *bool
		OpenID  *string
	}
	if httpapi.Decode(w, r, &in, 4096) != nil || in.Enabled == nil {
		httpapi.Error(w, 400, "invalid_settings", "接收设置无效")
		return
	}
	if !mapping && in.OpenID != nil {
		httpapi.Error(w, 403, "admin_required", "接收目标由管理员分配")
		return
	}
	if mapping && in.OpenID != nil && (*in.OpenID != b.PeerID || cfg.Generation != b.Generation) {
		peer := strings.TrimSpace(*in.OpenID)
		if peer == "" && *in.Enabled {
			httpapi.Error(w, 400, "invalid_settings", "请填写接收目标")
			return
		}
		tx, e := c.db.BeginTx(ctx, nil)
		err = e
		if err == nil {
			defer tx.Rollback()
			q = db.New(tx)
			err = clearBinding(ctx, q, uid, ch)
			if err == nil && peer != "" {
				err = q.InsertBinding(ctx, db.InsertBindingParams{Channel: ch, UserID: uid, PeerID: peer, BindingID: uuid.NewString(), Generation: cfg.Generation, Enabled: boolInt64(*in.Enabled), ActivatedAt: c.now().UnixMilli()})
			}
			if err == nil {
				err = tx.Commit()
			}
		}
	} else {
		if !s.Configured {
			httpapi.Error(w, 409, "not_configured", "请先绑定渠道")
			return
		}
		if s.Enabled != *in.Enabled {
			var rows int64
			rows, err = q.SetBindingEnabled(ctx, db.SetBindingEnabledParams{BindingID: b.BindingID, Enabled: boolInt64(*in.Enabled), ActivatedAt: c.now().UnixMilli()})
			if rows == 0 {
				err = sql.ErrNoRows
			}
		}
	}
	if err != nil {
		httpapi.Error(w, 409, "settings_failed", "无法保存接收设置")
		return
	}
	if ch == "wechat" {
		c.reload("wechat:" + uid)
	}
	httpapi.Write(w, 200, map[string]bool{"saved": true})
}
