package notifications

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/identity"
)

type Service struct {
	db      *sql.DB
	queries *dbsqlc.Queries
	events  contracts.EventPublisher
	now     func() time.Time
	newID   func() (string, error)
	users   contracts.UserDirectory
}

func (s *Service) SetUserDirectory(users contracts.UserDirectory) { s.users = users }

func NewService(db *sql.DB, events contracts.EventPublisher) (*Service, error) {
	if db == nil || events == nil {
		return nil, errors.New("database and event publisher are required")
	}
	return &Service{db: db, queries: dbsqlc.New(db), events: events, now: time.Now, newID: identity.New}, nil
}

func (s *Service) Create(ctx context.Context, input contracts.NewNotification) (contracts.Notification, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return contracts.Notification{}, fmt.Errorf("begin notification transaction: %w", err)
	}
	defer tx.Rollback()
	notification, err := s.CreateTx(ctx, tx, input)
	if err != nil {
		return contracts.Notification{}, err
	}
	if err := s.events.CommitEvents(tx); err != nil {
		return contracts.Notification{}, fmt.Errorf("commit notification: %w", err)
	}
	return notification, nil
}

func (s *Service) CommitEvents(tx *sql.Tx) error { return s.events.CommitEvents(tx) }

func (s *Service) CreateTx(ctx context.Context, tx *sql.Tx, input contracts.NewNotification) (contracts.Notification, error) {
	if tx == nil {
		return contracts.Notification{}, errors.New("transaction is required")
	}
	caller := contracts.UserID(ctx)
	if input.RecipientID != "" && caller != "" && input.RecipientID != caller {
		return contracts.Notification{}, errors.New("notification recipient must match current user")
	}
	if input.RecipientID == "" {
		input.RecipientID = caller
	}
	if input.RecipientID == "" {
		return contracts.Notification{}, contracts.ErrUnauthenticated
	}
	if s.users != nil || caller == "" {
		if s.users == nil {
			return contracts.Notification{}, errors.New("notification user directory is unavailable")
		}
		active, err := s.users.IsUserActiveTx(ctx, tx, input.RecipientID)
		if err != nil || !active {
			return contracts.Notification{}, errors.New("notification recipient is inactive")
		}
	}
	if err := validateNew(input); err != nil {
		return contracts.Notification{}, err
	}
	id, err := s.newID()
	if err != nil {
		return contracts.Notification{}, fmt.Errorf("generate notification id: %w", err)
	}
	now := s.now().UTC().Truncate(time.Millisecond)
	input.Channels = slices.Clone(input.Channels)
	slices.Sort(input.Channels)
	var expiresAt sql.NullInt64
	if input.ExpiresAt != nil {
		expiresAt = sql.NullInt64{Int64: input.ExpiresAt.UTC().UnixMilli(), Valid: true}
	}
	queries := dbsqlc.New(tx)
	rows, err := queries.InsertNotification(ctx, dbsqlc.InsertNotificationParams{
		Channels: sql.NullString{String: strings.Join(input.Channels, " "), Valid: input.Channels != nil}, ID: id, RecipientID: input.RecipientID, SourceModule: string(input.SourceModule), External: boolInt64(input.External), Severity: string(input.Severity),
		Title: input.Title, Content: input.Content, ActionLabel: input.ActionLabel,
		ActionRoute: input.ActionRoute, IdempotencyKey: input.IdempotencyKey,
		SourceEventID: string(input.SourceEventID), CreatedAt: now.UnixMilli(), ExpiresAt: expiresAt,
	})
	if err != nil {
		return contracts.Notification{}, fmt.Errorf("insert notification: %w", err)
	}
	if rows == 0 {
		return getByIdempotencyKey(ctx, queries, input.RecipientID, input.IdempotencyKey)
	}

	if err := insertActions(ctx, queries, input, id, now); err != nil {
		return contracts.Notification{}, err
	}
	payload, _ := json.Marshal(map[string]string{"notificationId": id})
	if _, err := s.events.PublishTx(ctx, tx, contracts.NewEvent{
		UserID: input.RecipientID, Topic: "core.notification.created", SchemaVersion: 1, SourceModule: "core", AggregateID: id, Payload: payload,
	}); err != nil {
		return contracts.Notification{}, fmt.Errorf("publish notification event: %w", err)
	}
	return contracts.Notification{
		ID: id, RecipientID: input.RecipientID, SourceModule: input.SourceModule, External: input.External, Channels: input.Channels, Severity: input.Severity,
		Title: input.Title, Content: input.Content, ActionLabel: input.ActionLabel,
		ActionRoute: input.ActionRoute, IdempotencyKey: input.IdempotencyKey,
		SourceEventID: input.SourceEventID, CreatedAt: now, ExpiresAt: input.ExpiresAt,
	}, nil
}

func validateNew(input contracts.NewNotification) error {
	if input.SourceModule == "" || input.IdempotencyKey == "" {
		return errors.New("source module and idempotency key are required")
	}
	if input.Title == "" || len(input.Title) > 200 {
		return errors.New("notification title must contain 1 to 200 bytes")
	}
	if len(input.Content) > 10_000 {
		return errors.New("notification content exceeds 10000 bytes")
	}
	switch input.Severity {
	case contracts.NotificationInfo, contracts.NotificationSuccess, contracts.NotificationWarning, contracts.NotificationError:
	default:
		return fmt.Errorf("invalid notification severity %q", input.Severity)
	}
	if input.ActionRoute != "" {
		u, err := url.Parse(input.ActionRoute)
		if err != nil || !strings.HasPrefix(input.ActionRoute, "/") || strings.HasPrefix(input.ActionRoute, "//") || strings.Contains(input.ActionRoute, `\`) || strings.Contains(u.Path, `\`) || u.IsAbs() || u.Host != "" {
			return errors.New("action route must be a site-relative path")
		}
	}
	return nil
}

func getByIdempotencyKey(ctx context.Context, queries *dbsqlc.Queries, recipient, key string) (contracts.Notification, error) {
	row, err := queries.GetNotificationByIdempotencyKey(ctx, dbsqlc.GetNotificationByIdempotencyKeyParams{RecipientID: recipient, IdempotencyKey: key})
	if err != nil {
		return contracts.Notification{}, err
	}
	return contracts.Notification{
		ID: row.ID, RecipientID: row.RecipientID, SourceModule: contracts.ModuleID(row.SourceModule), Channels: contracts.NotificationChannels(row.Channels), External: row.External != 0, Severity: contracts.NotificationSeverity(row.Severity),
		Title: row.Title, Content: row.Content, ActionLabel: row.ActionLabel, ActionRoute: row.ActionRoute,
		IdempotencyKey: row.IdempotencyKey, SourceEventID: contracts.EventID(row.SourceEventID),
		CreatedAt: time.UnixMilli(row.CreatedAt).UTC(), ReadAt: nullableTime(row.ReadAt),
		ArchivedAt: nullableTime(row.ArchivedAt), ExpiresAt: nullableTime(row.ExpiresAt),
	}, nil
}

func boolInt64(value bool) int64 {
	if value {
		return 1
	}
	return 0
}

func nullableTime(value sql.NullInt64) *time.Time {
	if !value.Valid {
		return nil
	}
	result := time.UnixMilli(value.Int64).UTC()
	return &result
}

type cursor struct {
	CreatedAt int64  `json:"createdAt"`
	ID        string `json:"id"`
}

func (s *Service) List(ctx context.Context, query contracts.NotificationQuery) (contracts.NotificationPage, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return contracts.NotificationPage{}, err
	}
	if query.Limit <= 0 {
		query.Limit = 50
	}
	if query.Limit > 100 {
		query.Limit = 100
	}
	position := cursor{CreatedAt: math.MaxInt64, ID: "\uffff"}
	if query.Cursor != "" {
		decoded, err := base64.RawURLEncoding.DecodeString(query.Cursor)
		if err != nil || json.Unmarshal(decoded, &position) != nil || position.ID == "" {
			return contracts.NotificationPage{}, errors.New("invalid notification cursor")
		}
	}

	rows, err := s.queries.ListNotifications(ctx, dbsqlc.ListNotificationsParams{
		RecipientID:     userID,
		CursorCreatedAt: position.CreatedAt,
		CursorID:        position.ID,
		UnreadOnly:      boolInt64(query.UnreadOnly),
		ExpiresAt:       sql.NullInt64{Int64: s.now().UTC().UnixMilli(), Valid: true},
		SourceModule:    string(query.SourceModule),
		PageSize:        int64(query.Limit + 1),
	})
	if err != nil {
		return contracts.NotificationPage{}, fmt.Errorf("list notifications: %w", err)
	}

	page := contracts.NotificationPage{Items: make([]contracts.Notification, 0, query.Limit)}
	for _, row := range rows {
		page.Items = append(page.Items, contracts.Notification{
			ID: row.ID, RecipientID: row.RecipientID, SourceModule: contracts.ModuleID(row.SourceModule), Channels: contracts.NotificationChannels(row.Channels), External: row.External != 0,
			Severity: contracts.NotificationSeverity(row.Severity), Title: row.Title, Content: row.Content,
			ActionLabel: row.ActionLabel, ActionRoute: row.ActionRoute, IdempotencyKey: row.IdempotencyKey,
			SourceEventID: contracts.EventID(row.SourceEventID), CreatedAt: time.UnixMilli(row.CreatedAt).UTC(),
			ReadAt: nullableTime(row.ReadAt), ArchivedAt: nullableTime(row.ArchivedAt), ExpiresAt: nullableTime(row.ExpiresAt),
		})
	}
	if len(page.Items) > query.Limit {
		page.Items = page.Items[:query.Limit]
		last := page.Items[len(page.Items)-1]
		encoded, _ := json.Marshal(cursor{CreatedAt: last.CreatedAt.UnixMilli(), ID: last.ID})
		page.NextCursor = base64.RawURLEncoding.EncodeToString(encoded)
	}
	return page, nil
}

func (s *Service) MarkRead(ctx context.Context, ids []string) error {
	return s.updateMany(ctx, ids, "read_at", "core.notification.updated")
}

func (s *Service) Archive(ctx context.Context, ids []string) error {
	return s.updateMany(ctx, ids, "archived_at", "core.notification.archived")
}

func (s *Service) updateMany(ctx context.Context, ids []string, column, topic string) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	if len(ids) > 100 {
		return errors.New("at most 100 notification ids may be updated")
	}
	placeholders := strings.TrimRight(strings.Repeat("?,", len(ids)), ",")
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	args := []any{s.now().UTC().UnixMilli(), userID}
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := tx.QueryContext(ctx, "UPDATE notifications SET "+column+" = ? WHERE recipient_id = ? AND "+column+" IS NULL AND id IN ("+placeholders+") RETURNING id", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var changed []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		changed = append(changed, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(changed) == 0 {
		return nil
	}
	payload, _ := json.Marshal(map[string][]string{"notificationIds": changed})
	if _, err := s.events.PublishTx(ctx, tx, contracts.NewEvent{
		UserID: userID, Topic: topic, SchemaVersion: 1, SourceModule: "core", Payload: payload,
	}); err != nil {
		return err
	}
	return s.events.CommitEvents(tx)
}

func (s *Service) MarkAllRead(ctx context.Context, before time.Time) error {
	return s.markAllRead(ctx, before, "")
}

func (s *Service) markAllRead(ctx context.Context, before time.Time, source contracts.ModuleID) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := s.now().UTC().UnixMilli()
	if err := dbsqlc.New(tx).MarkAllNotificationsRead(ctx, dbsqlc.MarkAllNotificationsReadParams{
		RecipientID: userID, ReadAt: sql.NullInt64{Int64: now, Valid: true}, CreatedAt: before.UTC().UnixMilli(),
		SourceModule: string(source), ExpiresAt: sql.NullInt64{Int64: now, Valid: true},
	}); err != nil {
		return err
	}
	payload, _ := json.Marshal(map[string]any{"before": before.UTC().UnixMilli(), "source": source})
	if _, err := s.events.PublishTx(ctx, tx, contracts.NewEvent{
		UserID: userID, Topic: "core.notification.updated", SchemaVersion: 1, SourceModule: "core", Payload: payload,
	}); err != nil {
		return err
	}
	return s.events.CommitEvents(tx)
}

func (s *Service) UnreadCount(ctx context.Context) (int64, error) {
	return s.UnreadCountBySource(ctx, "")
}

func (s *Service) UnreadCountBySource(ctx context.Context, source contracts.ModuleID) (int64, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return 0, err
	}
	return s.queries.CountUnreadNotificationsBySource(ctx, dbsqlc.CountUnreadNotificationsBySourceParams{
		RecipientID:  userID,
		ExpiresAt:    sql.NullInt64{Int64: s.now().UTC().UnixMilli(), Valid: true},
		SourceModule: string(source),
	})
}
