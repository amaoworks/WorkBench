package notifications

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"strconv"
	"strings"

	"github.com/google/uuid"
	db "workbench/internal/foundation/database/sqlc"
)

const ilink = "https://ilinkai.weixin.qq.com"
const notReady = "微信推送未就绪，请先向机器人发送一条消息。"

func (c *Channels) ilinkPost(ctx context.Context, s db.WechatState, path string, body map[string]any, out any) error {
	if s.Baseurl != ilink {
		return &providerError{message: "微信服务地址无效", permanent: true}
	}
	var buf [4]byte
	rand.Read(buf[:])
	uin := strconv.FormatUint(uint64(binary.BigEndian.Uint32(buf[:])), 10)
	headers := map[string]string{"AuthorizationType": "ilink_bot_token", "Authorization": "Bearer " + s.BotToken, "X-WECHAT-UIN": base64.StdEncoding.EncodeToString([]byte(uin))}
	body["base_info"] = map[string]string{"channel_version": "1.0.3"}
	return c.request(ctx, s.Baseurl+"/ilink/bot/"+path, body, headers, out)
}

func (c *Channels) sendWechat(ctx context.Context, b db.ChannelBinding, text string, actions []db.NotificationAction) error {
	s, err := db.New(c.db).GetWechat(ctx, b.BindingID)
	if err != nil {
		return err
	}
	if s.ContextToken == "" {
		return &providerError{message: notReady, permanent: true}
	}
	var labels []string
	for _, a := range actions {
		label := a.Label
		if a.SnoozeMinutes == 15 {
			label = "推迟15分"
		} else if a.SnoozeMinutes == 60 {
			label = "推迟1小时"
		}
		labels = append(labels, fmt.Sprintf("%d %s", a.Position, label))
	}
	if len(labels) > 0 {
		text += "\n回复 " + strings.Join(labels, " · ")
	}
	msg := map[string]any{
		"from_user_id": "", "to_user_id": b.PeerID, "client_id": uuid.NewString(),
		"message_type": 2, "message_state": 2, "context_token": s.ContextToken,
		"item_list": []any{map[string]any{"type": 1, "text_item": map[string]string{"text": text}}},
	}
	var result struct{ Ret, Errcode int }
	if err := c.ilinkPost(ctx, s, "sendmessage", map[string]any{"msg": msg}, &result); err != nil {
		return err
	}
	if result.Errcode == -14 || result.Ret == -14 {
		c.expireWechat(ctx, b)
		return &providerError{message: "微信登录已过期", permanent: true}
	}
	if result.Errcode != 0 || result.Ret != 0 {
		return &providerError{message: "微信推送失败"}
	}
	return nil
}
