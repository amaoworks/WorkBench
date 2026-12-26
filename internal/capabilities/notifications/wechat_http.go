package notifications

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

type qrSession struct {
	id, code string
	expires  time.Time
}
type loginResult struct {
	Status, Baseurl string
	Token           string `json:"bot_token"`
	BotID           string `json:"ilink_bot_id"`
	Peer            string `json:"ilink_user_id"`
}

func (c *Channels) wechatQR(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid, err := contracts.RequireUserID(ctx)
	if err != nil {
		httpapi.Error(w, 401, "authentication_required", "请登录")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "POST" {
		if !c.allowRequest("wechat:"+uid, 3) {
			httpapi.Error(w, 429, "rate_limited", "请稍后再试")
			return
		}
		var qr struct {
			Qrcode  string
			Content string `json:"qrcode_img_content"`
		}
		if c.request(ctx, ilink+"/ilink/bot/get_bot_qrcode?bot_type=3", nil, nil, &qr) != nil || qr.Qrcode == "" || qr.Content == "" {
			httpapi.Error(w, 502, "qr_failed", "无法获取二维码")
			return
		}
		s := qrSession{uuid.NewString(), qr.Qrcode, c.now().Add(5 * time.Minute)}
		c.mu.Lock()
		c.qr[uid] = s
		c.mu.Unlock()
		httpapi.Write(w, 201, map[string]string{"sessionId": s.id, "qrContent": qr.Content})
		return
	}
	c.mu.Lock()
	s := c.qr[uid]
	c.mu.Unlock()
	res := loginResult{Status: "expired"}
	if s.id != "" && s.id == r.PathValue("sessionId") && s.expires.After(c.now()) {
		if c.request(ctx, ilink+"/ilink/bot/get_qrcode_status?qrcode="+url.QueryEscape(s.code), nil, map[string]string{"iLink-App-ClientVersion": "1"}, &res) != nil {
			httpapi.Error(w, 502, "qr_failed", "无法查询扫码状态")
			return
		}
		switch res.Status {
		case "wait", "scaned", "expired":
		case "confirmed":
			res.Baseurl = strings.TrimSuffix(strings.TrimSpace(res.Baseurl), "/")
			if res.Baseurl == "" {
				res.Baseurl = ilink
			}
			if res.Baseurl != ilink || res.Peer == "" || res.BotID == "" || res.Token == "" || !c.confirmWechat(ctx, uid, s, res) {
				httpapi.Error(w, 409, "bind_failed", "微信绑定失败")
				return
			}
		default:
			httpapi.Error(w, 502, "qr_failed", "扫码状态无效")
			return
		}
	}
	httpapi.Write(w, 200, map[string]string{"status": res.Status})
}

func (c *Channels) confirmWechat(ctx context.Context, uid string, s qrSession, res loginResult) bool {
	c.mu.Lock()
	if c.qr[uid] != s || !s.expires.After(c.now()) {
		c.mu.Unlock()
		return false
	}
	delete(c.qr, uid)
	c.stop("wechat:" + uid)
	c.mu.Unlock()
	defer c.reload("wechat:" + uid)
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return false
	}
	defer tx.Rollback()
	q := db.New(tx)
	active, err := c.users.IsUserActiveTx(ctx, tx, uid)
	if err != nil || !active || clearBinding(ctx, q, uid, "wechat") != nil {
		return false
	}
	id := uuid.NewString()
	if q.InsertBinding(ctx, db.InsertBindingParams{UserID: uid, Channel: "wechat", PeerID: res.Peer, BindingID: id, Enabled: 1, Verified: 1, ActivatedAt: c.now().UnixMilli()}) != nil {
		return false
	}
	if q.InsertWechat(ctx, db.InsertWechatParams{BindingID: id, IlinkBotID: res.BotID, Baseurl: res.Baseurl, BotToken: res.Token}) != nil {
		return false
	}
	return tx.Commit() == nil
}
