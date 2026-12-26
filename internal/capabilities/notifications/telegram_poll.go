package notifications

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	db "workbench/internal/foundation/database/sqlc"
)

type telegramMessage struct {
	ID   int64 `json:"message_id"`
	Text string
	Chat struct {
		ID   int64
		Type string
	}
	From telegramSender
}
type telegramSender struct {
	ID  int64
	Bot bool `json:"is_bot"`
}
type telegramUpdate struct {
	ID       int64 `json:"update_id"`
	Message  telegramMessage
	Callback struct {
		ID, Data string
		From     telegramSender
		Message  telegramMessage
	} `json:"callback_query"`
}

func (c *Channels) pollTelegram(ctx context.Context, cfg telegramConfig) {
	var state struct {
		Generation int64 `json:"generation"`
		Offset     int64 `json:"offset"`
	}
	if c.tg.load(ctx, "telegram_poll", &state) != nil {
		return
	}
	if state.Generation != cfg.Generation {
		state.Generation = cfg.Generation
		state.Offset = 0
		if c.tg.save(ctx, "telegram_poll", state) != nil {
			return
		}
	}
	base := c.tg.baseURL + "/bot" + cfg.BotToken + "/"
	for ctx.Err() == nil {
		var resp struct {
			OK         bool
			Result     []telegramUpdate
			Parameters struct {
				Retry int `json:"retry_after"`
			}
		}
		err := c.request(ctx, base+"getUpdates", map[string]any{"timeout": 25, "offset": state.Offset, "allowed_updates": []string{"message", "callback_query"}}, nil, &resp)
		if err != nil || !resp.OK {
			pause(ctx, time.Duration(max(5, min(86400, resp.Parameters.Retry)))*time.Second)
			continue
		}
		for _, u := range resp.Result {
			c.telegramUpdate(ctx, cfg, u)
			state.Offset = u.ID + 1
		}
		if len(resp.Result) > 0 && c.tg.save(ctx, "telegram_poll", state) != nil {
			pause(ctx, time.Second)
		}
	}
}

func (c *Channels) telegramUpdate(ctx context.Context, cfg telegramConfig, u telegramUpdate) {
	m, from := u.Message, u.Message.From
	cb := u.Callback
	if cb.ID != "" {
		m, from = cb.Message, cb.From
	}
	if m.Chat.Type != "private" || from.Bot || from.ID <= 0 || from.ID != m.Chat.ID {
		return
	}
	p := db.ResolvePeerParams{Channel: "telegram", Generation: cfg.Generation, PeerID: strconv.FormatInt(from.ID, 10)}
	base := c.tg.baseURL + "/bot" + cfg.BotToken + "/"
	if cb.ID != "" {
		token, ok := strings.CutPrefix(cb.Data, "a:")
		if !ok {
			return
		}
		result := c.execute(ctx, p, token)
		var ack json.RawMessage
		c.request(ctx, base+"answerCallbackQuery", map[string]any{"callback_query_id": cb.ID, "text": result}, nil, &ack)
		c.request(ctx, base+"editMessageReplyMarkup", map[string]any{"chat_id": from.ID, "message_id": m.ID, "reply_markup": map[string]any{"inline_keyboard": [][]string{}}}, nil, &ack)
		return
	}
	c.inbound(ctx, p, strconv.FormatInt(u.ID, 10), m.Text, func(ctx context.Context, text string) {
		cfg.ChatID = p.PeerID
		c.tg.mu.Lock()
		defer c.tg.mu.Unlock()
		c.tg.sendRateLimited(ctx, cfg, text)
	})
}
