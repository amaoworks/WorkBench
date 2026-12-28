package contracts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

type NotificationSeverity string

const (
	NotificationInfo    NotificationSeverity = "info"
	NotificationSuccess NotificationSeverity = "success"
	NotificationWarning NotificationSeverity = "warning"
	NotificationError   NotificationSeverity = "error"
)

var ErrRevisionConflict = errors.New("task was changed by another request")

type NotificationAction struct {
	Label, ToolName string
	Arguments       json.RawMessage
	SnoozeMinutes   int64
}

type NewNotification struct {
	Actions        []NotificationAction
	Channels       []string
	RecipientID    string
	SourceModule   ModuleID
	External       bool
	Severity       NotificationSeverity
	Title          string
	Content        string
	ActionLabel    string
	ActionRoute    string
	IdempotencyKey string
	SourceEventID  EventID
	ExpiresAt      *time.Time
}

type Notification struct {
	Channels       []string             `json:"-"`
	RecipientID    string               `json:"-"`
	ID             string               `json:"id"`
	SourceModule   ModuleID             `json:"sourceModule"`
	External       bool                 `json:"-"`
	Severity       NotificationSeverity `json:"severity"`
	Title          string               `json:"title"`
	Content        string               `json:"content"`
	ActionLabel    string               `json:"actionLabel,omitempty"`
	ActionRoute    string               `json:"actionRoute,omitempty"`
	IdempotencyKey string               `json:"-"`
	SourceEventID  EventID              `json:"sourceEventId,omitempty"`
	CreatedAt      time.Time            `json:"createdAt"`
	ReadAt         *time.Time           `json:"readAt,omitempty"`
	ArchivedAt     *time.Time           `json:"archivedAt,omitempty"`
	ExpiresAt      *time.Time           `json:"expiresAt,omitempty"`
}

type NotificationQuery struct {
	UnreadOnly   bool
	SourceModule ModuleID
	Limit        int
	Cursor       string
}

type NotificationPage struct {
	Items      []Notification `json:"items"`
	NextCursor string         `json:"nextCursor,omitempty"`
}

type NotificationService interface {
	// CommitEvents commits a transaction containing events and wakes dispatchers on success.
	CommitEvents(*sql.Tx) error
	Create(context.Context, NewNotification) (Notification, error)
	CreateTx(context.Context, *sql.Tx, NewNotification) (Notification, error)
	List(context.Context, NotificationQuery) (NotificationPage, error)
	MarkRead(context.Context, []string) error
	MarkAllRead(context.Context, time.Time) error
	Archive(context.Context, []string) error
	UnreadCount(context.Context) (int64, error)
}

type NotificationChannel interface {
	ID() string
	Deliver(context.Context, Notification) error
}

func (n Notification) AllowsChannel(channelID string) bool {
	return n.External && (n.Channels == nil || slices.Contains(n.Channels, channelID))
}

func NotificationChannels(value sql.NullString) []string {
	if !value.Valid {
		return nil
	}
	return strings.Fields(value.String)
}
