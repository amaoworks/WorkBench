package notifications

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

const feishuDomain = "https://open.feishu.cn"

type feishuConfig struct {
	Enabled     bool   `json:"enabled"`
	AppID       string `json:"appId"`
	AppSecret   string `json:"appSecret"`
	Domain      string `json:"domain"`
	Generation  int64  `json:"generation"`
	ActivatedAt int64  `json:"activatedAt"`
}

func (c *Channels) feishuConfig(ctx context.Context) (feishuConfig, error) {
	cfg := feishuConfig{Domain: feishuDomain}
	err := c.tg.load(ctx, "feishu", &cfg)
	if cfg.Domain != feishuDomain && cfg.Domain != "https://open.larksuite.com" {
		return cfg, errors.New("飞书域名无效")
	}
	return cfg, err
}

type tenantToken struct {
	config feishuConfig
	value  string
	expiry time.Time
}

func (c *Channels) tenant(ctx context.Context, cfg feishuConfig, expired string) (string, error) {
	c.feishuMu.Lock()
	defer c.feishuMu.Unlock()
	if c.access.config == cfg && c.access.value != expired && c.now().Before(c.access.expiry) {
		return c.access.value, nil
	}
	var result struct {
		Code   int
		Token  string `json:"tenant_access_token"`
		Expire int64
	}
	err := c.request(ctx, cfg.Domain+"/open-apis/auth/v3/tenant_access_token/internal", map[string]string{"app_id": cfg.AppID, "app_secret": cfg.AppSecret}, nil, &result)
	if err != nil || result.Code != 0 || result.Token == "" {
		return "", errors.New("飞书认证失败")
	}
	c.access = tenantToken{cfg, result.Token, c.now().Add(time.Duration(result.Expire-60) * time.Second)}
	return result.Token, nil
}

func card(text string, actions []db.NotificationAction) map[string]any {
	elements := []any{map[string]any{"tag": "div", "text": map[string]string{"tag": "plain_text", "content": text}}}
	for _, a := range actions {
		elements = append(elements, map[string]any{
			"tag":       "button",
			"text":      map[string]string{"tag": "plain_text", "content": a.Label},
			"behaviors": []any{map[string]any{"type": "callback", "value": map[string]string{"action": a.Token}}},
		})
	}
	return map[string]any{"schema": "2.0", "body": map[string]any{"elements": elements}}
}

func (c *Channels) sendFeishu(ctx context.Context, cfg feishuConfig, peer, text string, note *contracts.Notification, actions []db.NotificationAction) error {
	kind := "text"
	var content any = map[string]string{"text": text}
	if len(actions) > 0 {
		kind = "interactive"
		content = card(text, actions)
	}
	raw, _ := json.Marshal(content)
	id := uuid.NewString()
	if note != nil {
		id = note.ID
	}
	body := map[string]string{"receive_id": peer, "msg_type": kind, "uuid": id, "content": string(raw)}
	expired := ""
	for attempt := 0; ; attempt++ {
		start := c.now()
		token, err := c.tenant(ctx, cfg, expired)
		retry := false
		if err == nil {
			var res struct{ Code *int }
			err = c.request(ctx, cfg.Domain+"/open-apis/im/v1/messages?receive_id_type=open_id", body, map[string]string{"Authorization": "Bearer " + token}, &res)
			if res.Code == nil {
				err = errors.New("飞书响应无效")
			} else {
				switch *res.Code {
				case 0:
				case 99991663, 99991664, 99991668:
					expired = token
					retry = attempt == 0
					err = &providerError{message: "飞书认证已过期"}
				default:
					err = &providerError{message: "飞书推送失败"}
				}
			}
		}
		if note != nil {
			c.service.RecordDelivery(ctx, *note, "feishu", start, err)
		}
		if !retry {
			return err
		}
	}
}
