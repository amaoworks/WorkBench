package webhooks

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func (s *Service) Routes(r chi.Router) {
	const root = "/api/settings/webhooks"
	r.Get(root, s.list)
	r.Post(root, s.save)
	r.Put(root+"/{id}", s.save)
	r.Delete(root+"/{id}", s.remove)
	r.Post(root+"/{id}/rotate-secret", s.rotate)
	r.Post(root+"/{id}/test", s.test)
}

func failure(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		httpapi.Error(w, 404, "not_found", "webhook not found")
		return
	}
	httpapi.Error(w, 500, "webhook_failed", "webhook operation failed")
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := db.New(s.db)
	rows, err := q.ListHooks(ctx, contracts.UserID(ctx))
	if err != nil {
		failure(w, err)
		return
	}
	items := []any{}
	for _, h := range rows {
		subscribed, err := q.HookTopics(ctx, h.ID)
		if err != nil {
			failure(w, err)
			return
		}
		var delivered *time.Time
		if h.LastDeliveredAt.Valid {
			t := time.UnixMilli(h.LastDeliveredAt.Int64).UTC()
			delivered = &t
		}
		items = append(items, map[string]any{
			"id":              h.ID,
			"name":            h.Name,
			"url":             h.Url,
			"enabled":         h.Enabled != 0,
			"topics":          subscribed,
			"createdAt":       time.UnixMilli(h.CreatedAt).UTC(),
			"lastDeliveredAt": delivered,
			"lastStatus":      h.LastStatus.Int64,
			"lastError":       h.LastError.String,
		})
	}
	httpapi.Write(w, 200, map[string]any{"items": items})
}

func (s *Service) save(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name, URL string
		Enabled   *bool
		Topics    []string
	}
	if httpapi.Decode(w, r, &in, 8192) != nil {
		httpapi.Error(w, 400, "invalid_webhook", "invalid webhook settings")
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.URL = strings.TrimSpace(in.URL)
	if in.Name == "" || len(in.Name) > 120 || !s.validURL(in.URL) || len(in.Topics) == 0 {
		httpapi.Error(w, 400, "invalid_webhook", "invalid webhook settings")
		return
	}
	for i, t := range in.Topics {
		if !slices.Contains(topics, t) || slices.Contains(in.Topics[:i], t) {
			httpapi.Error(w, 400, "invalid_topics", "invalid webhook topics")
			return
		}
	}
	ctx := r.Context()
	uid := contracts.UserID(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		failure(w, err)
		return
	}
	defer tx.Rollback()
	q := db.New(tx)
	now := time.Now().UnixMilli()
	enabled := int64(1)
	if in.Enabled != nil && !*in.Enabled {
		enabled = 0
	}
	id := r.PathValue("id")
	secret := ""
	if r.Method == "POST" {
		id = uuid.NewString()
		secret = rand.Text()
		err = q.CreateHook(ctx, db.CreateHookParams{
			ID: id, UserID: uid, Name: in.Name, Url: in.URL, Secret: secret, Enabled: enabled, CreatedAt: now,
			ActivatedAt: now,
		})
	} else {
		var count int64
		count, err = q.UpdateHook(ctx, db.UpdateHookParams{ID: id, UserID: uid, Name: in.Name, Url: in.URL, Enabled: enabled, ActivatedAt: now})
		if err == nil && count == 0 {
			err = sql.ErrNoRows
		}
		if err == nil {
			err = q.ClearTopics(ctx, id)
		}
	}
	if err != nil {
		failure(w, err)
		return
	}
	for _, t := range in.Topics {
		if err := q.AddTopic(ctx, db.AddTopicParams{WebhookID: id, Topic: t}); err != nil {
			failure(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		failure(w, err)
		return
	}
	if secret != "" {
		httpapi.Write(w, 201, map[string]string{"id": id, "secret": secret})
		return
	}
	w.WriteHeader(204)
}

func (s *Service) remove(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if err := db.New(s.db).DeleteHook(ctx, db.DeleteHookParams{ID: r.PathValue("id"), UserID: contracts.UserID(ctx)}); err != nil {
		failure(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *Service) rotate(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := r.PathValue("id")
	secret := rand.Text()
	n, err := db.New(s.db).RotateHook(ctx, db.RotateHookParams{ID: id, UserID: contracts.UserID(ctx), Secret: secret})
	if err != nil {
		failure(w, err)
		return
	}
	if n == 0 {
		failure(w, sql.ErrNoRows)
		return
	}
	httpapi.Write(w, 200, map[string]string{"id": id, "secret": secret})
}

func (s *Service) test(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	h, err := db.New(s.db).GetHook(ctx, db.GetHookParams{ID: r.PathValue("id"), UserID: contracts.UserID(ctx)})
	if err != nil {
		failure(w, err)
		return
	}
	status, msg := s.send(ctx, h, contracts.Event{
		ID: contracts.EventID(uuid.NewString()), Topic: "core.webhook.test", SchemaVersion: 1,
		SourceModule: "core", OccurredAt: time.Now().UTC(),
	})
	httpapi.Write(w, 200, map[string]any{"ok": msg == "", "status": status, "error": msg})
}
