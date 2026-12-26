package notifications

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func (s *Service) RecordDelivery(ctx context.Context, n contracts.Notification, ch string, start time.Time, result error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	p := db.InsertDeliveryParams{ID: uuid.NewString(), NotificationID: n.ID, UserID: n.RecipientID, Channel: ch, AttemptedAt: start.UnixMilli(), Status: "delivered"}
	if result == nil {
		p.DeliveredAt = sql.NullInt64{Int64: s.now().UnixMilli(), Valid: true}
	} else {
		p.Status = "failed"
		p.Error = "推送失败"
		var permanent contracts.PermanentDeliveryError
		if errors.As(result, &permanent) && permanent.Permanent() {
			p.Status = "permanent_failure"
		}
		var safe *providerError
		if errors.As(result, &safe) {
			p.Error = safe.message
		}
	}
	if s.queries.InsertDelivery(ctx, p) != nil {
		slog.Warn("无法保存通知投递记录", "channel", ch)
	}
}

type delivery struct {
	ID             string     `json:"id"`
	NotificationID string     `json:"notificationId"`
	Channel        string     `json:"channel"`
	Status         string     `json:"status"`
	Error          string     `json:"error"`
	AttemptedAt    time.Time  `json:"attemptedAt"`
	DeliveredAt    *time.Time `json:"deliveredAt"`
}

func (h *HTTPHandler) Deliveries(w http.ResponseWriter, r *http.Request) {
	uid, err := contracts.RequireUserID(r.Context())
	if err != nil {
		httpapi.Error(w, 401, "authentication_required", "请登录")
		return
	}
	v := r.URL.Query()
	limit, _ := strconv.Atoi(v.Get("limit"))
	if limit <= 0 {
		limit = 30
	}
	limit = min(limit, 100)
	pos := cursor{CreatedAt: math.MaxInt64, ID: "\uffff"}
	if raw := v.Get("cursor"); raw != "" {
		data, e := base64.RawURLEncoding.DecodeString(raw)
		pos = cursor{}
		if e != nil || json.Unmarshal(data, &pos) != nil || pos.ID == "" {
			httpapi.Error(w, 400, "invalid_cursor", "游标无效")
			return
		}
	}
	rows, err := h.service.queries.PageDeliveries(r.Context(), db.PageDeliveriesParams{UserID: uid, Stamp: pos.CreatedAt, CursorID: pos.ID, PageSize: int64(limit + 1)})
	if err != nil {
		httpapi.Error(w, 500, "history_failed", "无法读取投递记录")
		return
	}
	items := make([]delivery, 0, limit)
	page := map[string]any{}
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		data, _ := json.Marshal(cursor{CreatedAt: last.AttemptedAt, ID: last.ID})
		page["nextCursor"] = base64.RawURLEncoding.EncodeToString(data)
	}
	for _, x := range rows {
		items = append(items, delivery{x.ID, x.NotificationID, x.Channel, x.Status, x.Error, time.UnixMilli(x.AttemptedAt).UTC(), nullableTime(x.DeliveredAt)})
	}
	page["items"] = items
	httpapi.Write(w, 200, page)
}

func (c *Channels) Consumer(ch string) contracts.EventConsumer {
	return notificationConsumer(c.db, "core.notification."+ch, func(ctx context.Context, n contracts.Notification) error {
		if !n.AllowsChannel(ch) || !c.allowed(n.SourceModule) {
			return nil
		}
		active, err := c.users.IsUserActive(ctx, n.RecipientID)
		if err != nil || !active {
			return err
		}
		q := db.New(c.db)
		b, err := q.GetBinding(ctx, db.GetBindingParams{UserID: n.RecipientID, Channel: ch})
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if b.Enabled == 0 || n.CreatedAt.UnixMilli() < b.ActivatedAt {
			return nil
		}
		var cfg feishuConfig
		if ch == "feishu" {
			cfg, err = c.feishuConfig(ctx)
			if err != nil {
				return err
			}
			if !cfg.Enabled || cfg.Generation != b.Generation || n.CreatedAt.UnixMilli() < cfg.ActivatedAt {
				return nil
			}
		}
		now := c.now()
		if n.ExpiresAt == nil && now.Sub(n.CreatedAt) > 15*time.Minute || n.ExpiresAt != nil && !now.Before(*n.ExpiresAt) {
			return &providerError{message: "通知已过期", permanent: true}
		}
		var actions []db.NotificationAction
		if b.Verified == 1 {
			actions, err = q.LiveActions(ctx, db.LiveActionsParams{UserID: b.UserID, NotificationID: n.ID, ExpiresAt: now.UnixMilli()})
			if err != nil {
				return err
			}
		}
		text := telegramContent(n, c.tg.publicURL)
		if ch == "feishu" {
			return c.sendFeishu(ctx, cfg, b.PeerID, text, &n, actions)
		}
		err = c.sendWechat(ctx, b, text, actions)
		c.service.RecordDelivery(ctx, n, ch, now, err)
		return err
	})
}
