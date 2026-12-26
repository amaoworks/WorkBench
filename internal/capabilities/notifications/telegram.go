package notifications

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"workbench/internal/contracts"
	dbsqlc "workbench/internal/foundation/database/sqlc"
)

const telegramConsumerID = "core.notification.telegram"

type telegramConfig struct {
	note        contracts.Notification
	buttons     [][]map[string]string
	Enabled     bool   `json:"enabled"`
	BotToken    string `json:"botToken"`
	ChatID      string `json:"chatId"`
	ActivatedAt int64  `json:"activatedAt"`
	Generation  int64  `json:"generation"`
}

type telegramStatus struct {
	LastAttemptAt *time.Time `json:"lastAttemptAt"`
	LastSuccessAt *time.Time `json:"lastSuccessAt"`
	LastError     string     `json:"lastError"`
}

// Telegram uses the existing durable event deliveries. A separate dispatcher
// keeps HTTP timeouts and per-chat pacing out of the browser SSE delivery path.
type Telegram struct {
	channels  *Channels
	db        *sql.DB
	logger    *slog.Logger
	publicURL string
	allowed   func(contracts.ModuleID) bool
	mu        sync.Mutex // serializes configuration, sends, tests and rate-limit state
	client    *http.Client
	baseURL   string
	now       func() time.Time
	rates     map[string]*telegramRate
	users     contracts.UserDirectory
}

func (t *Telegram) SetUserDirectory(users contracts.UserDirectory) { t.users = users }

func (t *Telegram) recipient(ctx context.Context, userID string) (dbsqlc.TelegramRecipient, error) {
	row, err := dbsqlc.New(t.db).GetTelegramRecipient(ctx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return dbsqlc.TelegramRecipient{UserID: userID, StatusJson: "{}"}, nil
	}
	return row, err
}

func (t *Telegram) recipientActive(ctx context.Context, userID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	if t.users == nil {
		return contracts.UserID(ctx) == userID, nil
	}
	return t.users.IsUserActive(ctx, userID)
}

type telegramRate struct{ nextSend, blockedUntil time.Time }

func NewTelegram(db *sql.DB, publicURL string, allowed func(contracts.ModuleID) bool, logger *slog.Logger) *Telegram {
	if logger == nil {
		logger = slog.Default()
	}
	return &Telegram{db: db, logger: logger, publicURL: strings.TrimRight(publicURL, "/"), allowed: allowed, rates: make(map[string]*telegramRate),
		client:  restrictedClient(10 * time.Second),
		baseURL: "https://api.telegram.org", now: time.Now}
}

func (*Telegram) ID() string { return "telegram" }

func (t *Telegram) Consumer() contracts.EventConsumer {
	return notificationConsumer(t.db, telegramConsumerID, t.Deliver)
}
func notificationConsumer(database *sql.DB, id string, deliver func(context.Context, contracts.Notification) error) contracts.EventConsumer {
	return contracts.EventConsumer{ID: contracts.ConsumerID(id), Module: "core", Topics: []string{"core.notification.created"}, Timeout: 15 * time.Second, MaxAttempts: 12,
		Handler: func(ctx context.Context, event contracts.Event) error {
			var payload struct {
				NotificationID string `json:"notificationId"`
			}
			if json.Unmarshal(event.Payload, &payload) != nil || payload.NotificationID == "" {
				return &providerError{message: "通知事件格式无效", permanent: true}
			}
			if event.UserID == "" || contracts.UserID(ctx) != event.UserID {
				return &providerError{message: "notification event owner is required", permanent: true}
			}
			row, err := dbsqlc.New(database).GetNotificationByID(ctx, dbsqlc.GetNotificationByIDParams{ID: payload.NotificationID, RecipientID: event.UserID})
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			if err != nil {
				return errors.New("无法读取待推送通知")
			}
			note := contracts.Notification{
				ID: row.ID, RecipientID: row.RecipientID, SourceModule: contracts.ModuleID(row.SourceModule), Channels: contracts.NotificationChannels(row.Channels), External: row.External != 0,
				Severity: contracts.NotificationSeverity(row.Severity), Title: row.Title, Content: row.Content,
				ActionLabel: row.ActionLabel, ActionRoute: row.ActionRoute, IdempotencyKey: row.IdempotencyKey,
				SourceEventID: contracts.EventID(row.SourceEventID), CreatedAt: time.UnixMilli(row.CreatedAt).UTC(),
				ReadAt: nullableTime(row.ReadAt), ArchivedAt: nullableTime(row.ArchivedAt), ExpiresAt: nullableTime(row.ExpiresAt),
			}
			return deliver(ctx, note)
		}}
}

func (t *Telegram) load(ctx context.Context, section string, target any) error {
	raw, err := dbsqlc.New(t.db).GetChannelSetting(ctx, section)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), target)
}

func (t *Telegram) save(ctx context.Context, section string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return dbsqlc.New(t.db).SaveChannelSetting(ctx, dbsqlc.SaveChannelSettingParams{Section: section, Value: string(raw)})
}

func (t *Telegram) Deliver(ctx context.Context, note contracts.Notification) error {
	if !note.AllowsChannel("telegram") {
		return nil
	}
	if note.RecipientID == "" || (contracts.UserID(ctx) != "" && contracts.UserID(ctx) != note.RecipientID) {
		return &providerError{message: "notification recipient is required", permanent: true}
	}
	active, err := t.recipientActive(ctx, note.RecipientID)
	if err != nil {
		return err
	}
	if !active {
		return nil
	}
	ctx = contracts.WithPrincipal(ctx, contracts.Principal{UserID: note.RecipientID, Role: contracts.RoleUser})
	t.mu.Lock()
	defer t.mu.Unlock()
	var config telegramConfig
	if err := t.load(ctx, "telegram", &config); err != nil {
		return errors.New("无法读取 Telegram 配置")
	}
	recipient, err := t.recipient(ctx, note.RecipientID)
	if err != nil {
		return errors.New("无法读取 Telegram 接收设置")
	}
	if recipient.Enabled == 0 || recipient.ChatID == "" || recipient.BotGeneration != config.Generation {
		return nil
	}
	config.ChatID = recipient.ChatID
	config.ActivatedAt = max(config.ActivatedAt, recipient.ActivatedAt)
	now := t.now()
	if !config.Enabled || note.CreatedAt.UnixMilli() < config.ActivatedAt || (t.allowed != nil && !t.allowed(note.SourceModule)) {
		return nil
	}
	if (note.ExpiresAt == nil && now.Sub(note.CreatedAt) > 15*time.Minute) || (note.ExpiresAt != nil && !now.Before(*note.ExpiresAt)) {
		return &providerError{message: "通知已超过投递有效期，停止补发，请查看站内记录", permanent: true}
	}
	config.note = note
	q := dbsqlc.New(t.db)
	b, e := q.ResolvePeer(ctx, dbsqlc.ResolvePeerParams{Channel: "telegram", PeerID: config.ChatID, Generation: config.Generation})
	if e == nil && b.UserID == note.RecipientID && note.CreatedAt.UnixMilli() >= b.ActivatedAt {
		actions, err := q.LiveActions(ctx, dbsqlc.LiveActionsParams{UserID: b.UserID, NotificationID: note.ID, ExpiresAt: now.UnixMilli()})
		if err != nil {
			return err
		}
		for _, a := range actions {
			config.buttons = append(config.buttons, []map[string]string{{"text": a.Label, "callback_data": "a:" + a.Token}})
		}
	} else if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return e
	}
	return t.sendTracked(ctx, config, telegramContent(note, t.publicURL))
}

func (t *Telegram) sendTracked(ctx context.Context, config telegramConfig, content string) error {
	var status telegramStatus
	recipient, loadErr := t.recipient(ctx, contracts.UserID(ctx))
	if loadErr != nil || json.Unmarshal([]byte(recipient.StatusJson), &status) != nil {
		return errors.New("无法读取 Telegram 投递状态")
	}
	now := t.now().UTC()
	status.LastAttemptAt = &now
	err := t.sendRateLimited(ctx, config, content)
	status.LastError = ""
	if err == nil {
		status.LastSuccessAt = &now
	} else {
		status.LastError = err.Error()
	}
	statusCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	raw, _ := json.Marshal(status)
	if saveErr := dbsqlc.New(t.db).SaveTelegramRecipientStatus(statusCtx, dbsqlc.SaveTelegramRecipientStatusParams{UserID: contracts.UserID(ctx), StatusJson: string(raw)}); saveErr != nil {
		// An auxiliary status write must never turn confirmed delivery into a
		// retry. The durable event completion is handled by the dispatcher.
		t.logger.Warn("cannot persist Telegram status")
	}
	return err
}

func (t *Telegram) sendRateLimited(ctx context.Context, config telegramConfig, content string) error {
	botID := strings.SplitN(config.BotToken, ":", 2)[0]
	rate := t.rates[botID]
	if rate == nil {
		rate = &telegramRate{}
		t.rates[botID] = rate
	}
	if delay := rate.blockedUntil.Sub(t.now()); delay > 0 {
		return &providerError{message: "Telegram 请求受限，等待重试", retryAfter: delay}
	}
	if wait := rate.nextSend.Sub(t.now()); wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return errors.New("Telegram 发送已取消")
		case <-timer.C:
		}
	}
	start := t.now()
	err := t.send(ctx, config, content)
	if config.note.ID != "" && t.channels != nil {
		t.channels.service.RecordDelivery(ctx, config.note, "telegram", start, err)
	}
	rate.nextSend = t.now().Add(3100 * time.Millisecond)
	var limit *providerError
	if errors.As(err, &limit) && limit.retryAfter > 0 {
		rate.blockedUntil = t.now().Add(limit.retryAfter)
	}
	return err
}

type providerError struct {
	message    string
	retryAfter time.Duration
	permanent  bool
}

func (e *providerError) Error() string             { return e.message }
func (e *providerError) RetryAfter() time.Duration { return e.retryAfter }
func (e *providerError) Permanent() bool           { return e.permanent }

func telegramText(value string) string {
	const limit = 4096
	characters := []rune(value)
	if len(characters) <= limit {
		return value
	}
	return string(characters[:limit-1]) + "…"
}

func telegramContent(note contracts.Notification, publicURL string) string {
	const limit = 4096
	body := note.Title + "\n\n" + note.Content
	link := ""
	if publicURL != "" && note.ActionRoute != "" {
		link = strings.TrimRight(publicURL, "/") + note.ActionRoute
	}
	if link == "" {
		return telegramText(body)
	}
	suffix := "\n\n" + link
	if len([]rune(body+suffix)) <= limit {
		return body + suffix
	}
	available := limit - len([]rune(suffix))
	if available <= 0 {
		return telegramText(link)
	}
	bodyRunes := []rune(body)
	if len(bodyRunes) > available {
		if available == 1 {
			body = "…"
		} else {
			body = string(bodyRunes[:available-1]) + "…"
		}
	}
	return body + suffix
}

func (t *Telegram) send(ctx context.Context, config telegramConfig, content string) error {
	body := map[string]any{"chat_id": config.ChatID, "text": telegramText(content), "link_preview_options": map[string]bool{"is_disabled": true}}
	if len(config.buttons) > 0 {
		body["reply_markup"] = map[string]any{"inline_keyboard": config.buttons}
	}
	raw, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.baseURL+"/bot"+config.BotToken+"/sendMessage", bytes.NewReader(raw))
	if err != nil {
		return errors.New("无法创建 Telegram 请求")
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.client.Do(req)
	// Request URLs contain the token: never propagate a transport error or the
	// upstream body/description to logs, the database or an API response.
	if err != nil {
		return errors.New("无法连接 Telegram，请检查服务器网络")
	}
	defer resp.Body.Close()
	var result struct {
		OK         bool `json:"ok"`
		ErrorCode  int  `json:"error_code"`
		Parameters struct {
			RetryAfter int64 `json:"retry_after"`
		} `json:"parameters"`
	}
	decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&result)
	code := resp.StatusCode
	if result.ErrorCode != 0 {
		code = result.ErrorCode
	}
	if code == 429 {
		seconds := result.Parameters.RetryAfter
		if header, err := strconv.ParseInt(resp.Header.Get("Retry-After"), 10, 64); err == nil {
			seconds = max(seconds, header)
		}
		seconds = max(1, min(seconds, 86400))
		return &providerError{message: "Telegram 请求受限，等待重试", retryAfter: time.Duration(seconds) * time.Second}
	}
	if code == 400 || code == 401 || code == 403 || code == 404 {
		return &providerError{message: "Telegram 拒绝发送，请检查 Bot Token、Chat ID 以及机器人会话/群组权限", permanent: true}
	}
	if code < 200 || code >= 300 || decodeErr != nil || !result.OK {
		return errors.New("Telegram 发送失败，稍后重试")
	}
	return nil
}
