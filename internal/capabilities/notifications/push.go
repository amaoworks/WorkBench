package notifications

import (
	"encoding/json"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
)

func (h *HTTPHandler) Push(w http.ResponseWriter, r *http.Request, credential string) {
	var in struct {
		Title, Content, ActionLabel, ActionRoute string
		Severity                                 contracts.NotificationSeverity
		Channels                                 json.RawMessage
		ExpiresAt                                *time.Time
	}
	if httpapi.Decode(w, r, &in, 32768) != nil {
		httpapi.Error(w, 400, "invalid_request", "invalid notification")
		return
	}
	var channels []string
	if in.Channels != nil && (json.Unmarshal(in.Channels, &channels) != nil || channels == nil) {
		httpapi.Error(w, 400, "invalid_channels", "invalid channels")
		return
	}
	slices.Sort(channels)
	for i, ch := range channels {
		if ch != "telegram" && ch != "feishu" && ch != "wechat" && ch != "mobile_push" || i > 0 && ch == channels[i-1] {
			httpapi.Error(w, 400, "invalid_channels", "invalid channels")
			return
		}
	}
	if in.Severity == "" {
		in.Severity = contracts.NotificationInfo
	}
	key := r.Header.Get("Idempotency-Key")
	if len(key) > 256 || len(r.Header.Values("Idempotency-Key")) > 1 {
		httpapi.Error(w, 400, "invalid_request", "invalid idempotency key")
		return
	}
	if key == "" {
		key = uuid.NewString()
	}
	if in.ExpiresAt != nil {
		t := in.ExpiresAt.UTC().Truncate(time.Millisecond)
		in.ExpiresAt = &t
	}
	input := contracts.NewNotification{
		SourceModule: "core", External: true, RecipientID: contracts.UserID(r.Context()), Title: in.Title,
		Content: in.Content, Severity: in.Severity, Channels: channels, ActionLabel: in.ActionLabel,
		ActionRoute: in.ActionRoute, ExpiresAt: in.ExpiresAt, IdempotencyKey: "open:" + credential + ":" + key,
	}
	if err := validateNew(input); err != nil {
		httpapi.Error(w, 400, "invalid_request", err.Error())
		return
	}
	n, err := h.service.Create(r.Context(), input)
	if err != nil {
		httpapi.Error(w, 500, "notification_failed", "could not create notification")
		return
	}
	if n.Title != input.Title ||
		n.Content != input.Content ||
		n.Severity != input.Severity ||
		n.ActionLabel != input.ActionLabel ||
		n.ActionRoute != input.ActionRoute ||
		(n.Channels == nil) != (input.Channels == nil) ||
		!slices.Equal(n.Channels, input.Channels) ||
		(n.ExpiresAt == nil) != (input.ExpiresAt == nil) ||
		n.ExpiresAt != nil && !n.ExpiresAt.Equal(*input.ExpiresAt) {
		httpapi.Error(w, 409, "idempotency_conflict", "idempotency key already used")
		return
	}
	httpapi.Write(w, 201, n)
}
