package contracts

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

type EventID string
type ConsumerID string

type Event struct {
	UserID        string          `json:"userId,omitempty"`
	ID            EventID         `json:"id"`
	Topic         string          `json:"topic"`
	SchemaVersion int             `json:"schemaVersion"`
	SourceModule  ModuleID        `json:"sourceModule"`
	AggregateID   string          `json:"aggregateId,omitempty"`
	OccurredAt    time.Time       `json:"occurredAt"`
	Payload       json.RawMessage `json:"payload"`
}

type NewEvent struct {
	UserID        string
	Topic         string
	SchemaVersion int
	SourceModule  ModuleID
	AggregateID   string
	Payload       json.RawMessage
}

type EventPublisher interface {
	// CommitEvents commits a transaction containing events and wakes dispatchers on success.
	CommitEvents(*sql.Tx) error
	Publish(ctx context.Context, event NewEvent) (EventID, error)
	PublishTx(ctx context.Context, tx *sql.Tx, event NewEvent) (EventID, error)
}

type EventConsumer struct {
	SkipBackfill bool
	ID           ConsumerID
	Module       ModuleID
	Topics       []string
	Timeout      time.Duration
	MaxAttempts  int
	Handler      func(context.Context, Event) error
}

// RetryAfterError lets an external service postpone a retry without sleeping
// inside the event handler. The dispatcher persists the requested delay.
type RetryAfterError interface {
	error
	RetryAfter() time.Duration
}

type PermanentDeliveryError interface {
	error
	Permanent() bool
}
