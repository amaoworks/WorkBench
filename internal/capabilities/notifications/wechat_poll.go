package notifications

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	db "workbench/internal/foundation/database/sqlc"
)

type wechatUpdates struct {
	Ret, Errcode int
	Buffer       *string `json:"get_updates_buf"`
	Messages     []struct {
		ID    json.Number `json:"message_id"`
		From  string      `json:"from_user_id"`
		Type  int         `json:"message_type"`
		Token string      `json:"context_token"`
		Items []struct {
			Type int
			Text struct{ Text string } `json:"text_item"`
		} `json:"item_list"`
	} `json:"msgs"`
}

func (c *Channels) expireWechat(ctx context.Context, b db.ChannelBinding) {
	_, err := db.New(c.db).SetBindingEnabled(ctx, db.SetBindingEnabledParams{BindingID: b.BindingID, ActivatedAt: b.ActivatedAt})
	slog.Warn("微信登录已过期", "user", b.UserID, "disabled", err == nil)
}

func (c *Channels) pollWechat(ctx context.Context, b db.ChannelBinding) {
	q := db.New(c.db)
	s, err := q.GetWechat(ctx, b.BindingID)
	if err != nil {
		return
	}
	for ctx.Err() == nil {
		var updates wechatUpdates
		err = c.ilinkPost(ctx, s, "getupdates", map[string]any{"get_updates_buf": s.GetUpdatesBuf}, &updates)
		if updates.Errcode == -14 || updates.Ret == -14 {
			c.expireWechat(ctx, b)
			return
		}
		if err != nil || updates.Ret != 0 || updates.Errcode != 0 {
			pause(ctx, 5*time.Second)
			continue
		}
		if active, e := c.users.IsUserActive(ctx, b.UserID); e != nil || !active {
			return
		}
		if updates.Buffer != nil {
			s.GetUpdatesBuf = *updates.Buffer
		}
		for _, m := range updates.Messages {
			if m.From == b.PeerID && m.Type == 1 && m.Token != "" {
				s.ContextToken = m.Token
			}
		}
		n, e := q.SaveWechatProgress(ctx, db.SaveWechatProgressParams{BindingID: b.BindingID, GetUpdatesBuf: s.GetUpdatesBuf, ContextToken: s.ContextToken})
		if e != nil || n == 0 {
			return
		}
		for _, m := range updates.Messages {
			if m.From != b.PeerID || m.Type != 1 {
				continue
			}
			for _, item := range m.Items {
				if item.Type == 1 && item.Text.Text != "" {
					c.inbound(ctx, db.ResolvePeerParams{Channel: "wechat", PeerID: b.PeerID, Generation: b.Generation}, m.ID.String(), item.Text.Text, func(ctx context.Context, text string) { c.sendWechat(ctx, b, text, nil) })
					break
				}
			}
		}
	}
}
