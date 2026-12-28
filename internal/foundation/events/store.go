package events

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/identity"
)

var topicPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$`)

type Store struct {
	db     *sql.DB
	wakeMu sync.Mutex
	wake   chan struct{}
	now    func() time.Time
	newID  func() (string, error)
	users  contracts.UserDirectory
}

func (s *Store) SetUserDirectory(users contracts.UserDirectory) { s.users = users }

func NewStore(db *sql.DB) *Store {
	return &Store{
		db:    db,
		wake:  make(chan struct{}),
		now:   time.Now,
		newID: identity.New,
	}
}

func (s *Store) Wake() <-chan struct{} { s.wakeMu.Lock(); defer s.wakeMu.Unlock(); return s.wake }

// ResetConsumers clears registration metadata once at workspace startup, before
// services and modules are created. Existing deliveries retain their state.
func (s *Store) ResetConsumers(ctx context.Context) error {
	if err := dbsqlc.New(s.db).ResetEventConsumers(ctx); err != nil {
		return fmt.Errorf("reset event consumers: %w", err)
	}
	return nil
}

func (s *Store) Publish(ctx context.Context, event contracts.NewEvent) (contracts.EventID, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("begin event transaction: %w", err)
	}
	defer tx.Rollback()
	id, err := s.PublishTx(ctx, tx, event)
	if err != nil {
		return "", err
	}
	if err := s.CommitEvents(tx); err != nil {
		return "", fmt.Errorf("commit event: %w", err)
	}
	return id, nil
}

func (s *Store) PublishTx(ctx context.Context, tx *sql.Tx, event contracts.NewEvent) (contracts.EventID, error) {
	if tx == nil {
		return "", errors.New("transaction is required")
	}
	if !topicPattern.MatchString(event.Topic) {
		return "", fmt.Errorf("invalid event topic %q", event.Topic)
	}
	if event.SchemaVersion < 1 {
		return "", errors.New("event schema version must be positive")
	}
	if event.SourceModule == "" {
		return "", errors.New("event source module is required")
	}
	if !strings.HasPrefix(event.Topic, string(event.SourceModule)+".") {
		return "", fmt.Errorf("event topic %q does not belong to source module %q", event.Topic, event.SourceModule)
	}
	if len(event.Payload) == 0 {
		event.Payload = json.RawMessage(`{}`)
	}
	if !json.Valid(event.Payload) {
		return "", errors.New("event payload is not valid JSON")
	}
	id, err := s.newID()
	if err != nil {
		return "", fmt.Errorf("generate event id: %w", err)
	}
	caller := contracts.UserID(ctx)
	if caller != "" && event.UserID != "" && event.UserID != caller {
		return "", errors.New("event owner must match current user")
	}
	if event.UserID == "" {
		event.UserID = caller
	}
	if event.UserID != "" && (s.users != nil || caller == "") {
		if s.users == nil {
			return "", errors.New("event user directory is unavailable")
		}
		active, err := s.users.IsUserActiveTx(ctx, tx, event.UserID)
		if err != nil || !active {
			return "", errors.New("event owner is inactive")
		}
	}
	now := s.now().UTC().UnixMilli()
	queries := dbsqlc.New(tx)
	err = queries.InsertEvent(ctx, dbsqlc.InsertEventParams{
		ID: id, UserID: event.UserID, Topic: event.Topic, SchemaVersion: int64(event.SchemaVersion),
		SourceModule: string(event.SourceModule), AggregateID: event.AggregateID,
		PayloadJson: string(event.Payload), OccurredAt: now, AvailableAt: now, CreatedAt: now,
	})
	if err != nil {
		return "", fmt.Errorf("insert event: %w", err)
	}
	if err := queries.InsertEventDeliveries(ctx, dbsqlc.InsertEventDeliveriesParams{
		EventID: id, UpdatedAt: now,
	}); err != nil {
		return "", fmt.Errorf("insert event deliveries: %w", err)
	}
	return contracts.EventID(id), nil
}

func (s *Store) CommitEvents(tx *sql.Tx) error {
	if err := tx.Commit(); err != nil {
		return err
	}
	s.Notify()
	return nil
}

// Broadcast to all dispatchers sharing this store.
func (s *Store) Notify() {
	s.wakeMu.Lock()
	defer s.wakeMu.Unlock()
	close(s.wake)
	s.wake = make(chan struct{})
}
