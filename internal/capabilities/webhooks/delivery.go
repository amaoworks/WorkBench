package webhooks

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

var topics = []string{
	"todo.task.created", "todo.task.updated", "todo.task.completed", "todo.task.deleted",
	"core.notification.created", "core.notification.updated", "core.notification.archived",
	"news.articles.ingested", "news.article.changed", "news.article.analyzed", "news.digest.created",
}

type Service struct {
	db      *sql.DB
	client  *http.Client
	private bool
}

func allowed(ip netip.Addr, private bool) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.Zone() != "" || ip.IsPrivate() && !private {
		return false
	}
	for _, prefix := range []string{"0.0.0.0/8", "100.64.0.0/10", "168.63.129.16/32", "240.0.0.0/4", "fd00:ec2::254/128", "64:ff9b::/96", "2002::/16", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32", "2001::/32", "64:ff9b:1::/48", "100::/64"} {
		if netip.MustParsePrefix(prefix).Contains(ip) {
			return false
		}
	}
	return true
}

func (s *Service) validURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Scheme != "https" && u.Scheme != "http" {
		return false
	}
	if ip, e := netip.ParseAddr(u.Hostname()); e == nil {
		return allowed(ip, s.private)
	}
	return !strings.EqualFold(u.Hostname(), "localhost")
}

func RestrictedDialer(private bool) *net.Dialer {
	return &net.Dialer{Control: func(_, address string, _ syscall.RawConn) error {
		target, err := netip.ParseAddrPort(address)
		if err != nil || !allowed(target.Addr(), private) {
			return errors.New("blocked network address")
		}
		return nil
	}}
}
func New(database *sql.DB, private bool) *Service {
	dialer := RestrictedDialer(private)
	client := &http.Client{
		Transport:     &http.Transport{Proxy: nil, DialContext: dialer.DialContext, DisableKeepAlives: true, MaxResponseHeaderBytes: 32768},
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return &Service{db: database, client: client, private: private}
}

func (s *Service) Consumer() contracts.EventConsumer {
	return contracts.EventConsumer{
		ID: "core.webhooks", Module: "core", SkipBackfill: true, Topics: topics, Timeout: 30 * time.Second,
		MaxAttempts: 8, Handler: s.deliver,
	}
}

func eventBody(e contracts.Event) []byte {
	var payload struct {
		TaskID          string   `json:"taskId,omitempty"`
		ID              string   `json:"id,omitempty"`
		DigestID        string   `json:"digestId,omitempty"`
		NotificationID  string   `json:"notificationId,omitempty"`
		NotificationIDs []string `json:"notificationIds,omitempty"`
		Before          int64    `json:"before,omitempty"`
		Source          string   `json:"source,omitempty"`
	}
	_ = json.Unmarshal(e.Payload, &payload)
	body, _ := json.Marshal(map[string]any{
		"id":            e.ID,
		"topic":         e.Topic,
		"schemaVersion": e.SchemaVersion,
		"sourceModule":  e.SourceModule,
		"aggregateId":   e.AggregateID,
		"occurredAt":    e.OccurredAt,
		"payload":       payload,
	})
	return body
}

func (s *Service) send(ctx context.Context, h db.Webhook, e contracts.Event) (int, string) {
	body := eventBody(e)
	req, err := http.NewRequestWithContext(ctx, "POST", h.Url, bytes.NewReader(body))
	if err != nil {
		return 0, "invalid URL"
	}
	stamp := strconv.FormatInt(time.Now().Unix(), 10)
	id := h.ID + "." + string(e.ID)
	mac := hmac.New(sha256.New, []byte(h.Secret))
	mac.Write([]byte(stamp + "." + id + "."))
	mac.Write(body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Workbench-Timestamp", stamp)
	req.Header.Set("X-Workbench-Event", e.Topic)
	req.Header.Set("X-Workbench-Delivery", id)
	req.Header.Set("X-Workbench-Signature", "v1="+hex.EncodeToString(mac.Sum(nil)))
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, "delivery failed"
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode/100 != 2 {
		return resp.StatusCode, "HTTP " + strconv.Itoa(resp.StatusCode)
	}
	return resp.StatusCode, ""
}

func (s *Service) deliver(ctx context.Context, e contracts.Event) error {
	if e.UserID == "" || contracts.UserID(ctx) != e.UserID {
		return contracts.ErrUnauthenticated
	}
	q := db.New(s.db)
	hooks, err := q.PendingHooks(ctx, db.PendingHooksParams{UserID: e.UserID, Topic: e.Topic, ActivatedAt: e.OccurredAt.UnixMilli(), EventID: string(e.ID)})
	if err != nil {
		return err
	}
	var retry error
	for _, h := range hooks {
		status, msg := s.send(ctx, h, e)
		now := time.Now().UnixMilli()
		if err := q.HookStatus(ctx, db.HookStatusParams{
			ID: h.ID, UserID: h.UserID, LastStatus: sql.NullInt64{Int64: int64(status), Valid: true},
			LastError:       sql.NullString{String: msg, Valid: msg != ""},
			LastDeliveredAt: sql.NullInt64{Int64: now, Valid: true},
		}); err != nil {
			return err
		}
		outcome := "succeeded"
		if msg != "" {
			if status == 0 || status == 408 || status == 429 || status >= 500 {
				retry = errors.New("webhook delivery failed")
				continue
			}
			outcome = "dead"
		}
		if err := q.FinishHook(ctx, db.FinishHookParams{WebhookID: h.ID, EventID: string(e.ID), Outcome: outcome, CreatedAt: now}); err != nil {
			return err
		}
	}
	return retry
}
