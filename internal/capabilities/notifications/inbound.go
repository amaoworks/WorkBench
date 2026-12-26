package notifications

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"

	"workbench/internal/capabilities/conversation"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

// Chain turns by peer so a slow chat cannot reorder later messages.
func (c *Channels) enqueue(ctx context.Context, p db.ResolvePeerParams, run func()) {
	select {
	case c.queue <- struct{}{}:
	default:
		return
	}
	c.mu.Lock()
	prev := c.tails[p]
	done := make(chan struct{})
	c.tails[p] = done
	c.mu.Unlock()
	c.wg.Go(func() {
		defer func() {
			c.mu.Lock()
			if c.tails[p] == done {
				delete(c.tails, p)
			}
			close(done)
			c.mu.Unlock()
			<-c.queue
		}()
		if prev != nil {
			select {
			case <-prev:
			case <-ctx.Done():
				return
			}
		}
		if ctx.Err() == nil {
			run()
		}
	})
}

func (c *Channels) inbound(ctx context.Context, p db.ResolvePeerParams, key, text string, reply func(context.Context, string)) {
	text = strings.TrimSpace(text)
	if key == "" || text == "" || p.PeerID == "" {
		return
	}
	c.enqueue(ctx, p, func() {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if fields := strings.Fields(text); fields[0] == "/bind" {
			if len(fields) == 2 && c.bind(ctx, p, fields[1]) {
				reply(ctx, "绑定成功")
			} else {
				reply(ctx, "绑定失败，请检查绑定码")
			}
			return
		}
		tx, err := c.db.BeginTx(ctx, nil)
		if err != nil {
			return
		}
		defer tx.Rollback()
		b, err := c.resolve(ctx, tx, p)
		if err != nil {
			return
		}
		count, err := db.New(tx).InsertReceipt(ctx, db.InsertReceiptParams{UserID: b.UserID, Channel: p.Channel, MessageKey: fmt.Sprintf("%d:%s:%s", p.Generation, p.PeerID, key), ReceivedAt: c.now().UnixMilli()})
		if err != nil || count == 0 || tx.Commit() != nil {
			return
		}
		ctx = contracts.WithPrincipal(ctx, contracts.Principal{UserID: b.UserID, Role: contracts.RoleUser})
		result := c.route(ctx, b, p, text)
		current, err := db.New(c.db).ResolvePeer(ctx, p)
		if err != nil || current.BindingID != b.BindingID {
			return
		}
		if active, _ := c.users.IsUserActive(ctx, b.UserID); active {
			reply(ctx, result)
		}
	})
}

func (c *Channels) route(ctx context.Context, b db.ChannelBinding, p db.ResolvePeerParams, text string) string {
	q := db.New(c.db)
	if b.Channel == "wechat" && strings.TrimFunc(text, unicode.IsDigit) == "" {
		if text != "1" && text != "2" && text != "3" {
			return "操作编号无效"
		}
		pos, _ := strconv.ParseInt(text, 10, 64)
		token, err := q.LatestWechatAction(ctx, db.LatestWechatActionParams{Owner: b.UserID, Slot: pos, Since: sql.NullInt64{Int64: c.now().Add(-10 * time.Minute).UnixMilli(), Valid: true}})
		if err != nil {
			return "操作已过期"
		}
		return c.execute(ctx, p, token)
	}
	switch text {
	case "/help":
		return "/today 查看今日待办和提醒，或直接发送问题。"
	case "/today":
		text = "列出我今天的待办和提醒，按时间排序，简短回答。"
	}
	if c.chat == nil || !c.chat.Available() {
		return "AI 未启用，仍可使用提醒操作。"
	}
	select {
	case c.turns <- struct{}{}:
		defer func() { <-c.turns }()
	case <-ctx.Done():
		return uncertain
	}
	ctx, cancel := context.WithCancel(ctx)
	c.mu.Lock()
	c.activeChats[&b] = cancel
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.activeChats, &b)
		c.mu.Unlock()
		cancel()
	}()
	current, err := q.ResolvePeer(ctx, p)
	if err != nil || current.BindingID != b.BindingID {
		return denied
	}
	if ok, _ := c.users.IsUserActive(ctx, b.UserID); !ok {
		return denied
	}
	id := b.ConversationID.String
	if id != "" {
		_, err := q.GetActiveConversation(ctx, db.GetActiveConversationParams{UserID: b.UserID, ID: id})
		if errors.Is(err, sql.ErrNoRows) {
			id = ""
		} else if err != nil {
			return uncertain
		}
	}
	resp, err := c.chat.Chat(ctx, conversation.ChatRequest{ConversationID: id, Message: text})
	if err != nil {
		return "暂时无法回复，请稍后再试。"
	}
	if id != resp.ConversationID {
		if q.SetBindingChat(ctx, db.SetBindingChatParams{UserID: b.UserID, BindingID: b.BindingID, ConversationID: sql.NullString{String: resp.ConversationID, Valid: true}}) != nil {
			return uncertain
		}
	}
	return resp.Text
}
