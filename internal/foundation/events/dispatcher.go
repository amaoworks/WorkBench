package events

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sync"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/database/sqlc"
)

type EnabledFunc func(contracts.ModuleID) bool

type Dispatcher struct {
	db         *sql.DB
	store      *Store
	consumers  []contracts.EventConsumer
	enabled    EnabledFunc
	logger     *slog.Logger
	pollEvery  time.Duration
	now        func() time.Time
	registerMu sync.Mutex
	registered bool
	users      contracts.UserDirectory
}

// SetUserDirectory must be called before Run to enable private event delivery.
func (d *Dispatcher) SetUserDirectory(users contracts.UserDirectory) { d.users = users }

type inactiveUserError struct{}

func (inactiveUserError) Error() string   { return "event owner is inactive" }
func (inactiveUserError) Permanent() bool { return true }

func NewDispatcher(
	db *sql.DB,
	store *Store,
	consumers []contracts.EventConsumer,
	enabled EnabledFunc,
	logger *slog.Logger,
) (*Dispatcher, error) {
	if db == nil || store == nil || enabled == nil {
		return nil, errors.New("database, store, and enabled function are required")
	}
	if logger == nil {
		logger = slog.Default()
	}
	seen := make(map[contracts.ConsumerID]struct{}, len(consumers))
	for index := range consumers {
		consumer := &consumers[index]
		if consumer.ID == "" || consumer.Module == "" || len(consumer.Topics) == 0 || consumer.Handler == nil {
			return nil, fmt.Errorf("consumer at index %d is invalid", index)
		}
		if _, exists := seen[consumer.ID]; exists {
			return nil, fmt.Errorf("duplicate consumer id %q", consumer.ID)
		}
		seen[consumer.ID] = struct{}{}
		if consumer.Timeout <= 0 {
			consumer.Timeout = 30 * time.Second
		}
		if consumer.MaxAttempts <= 0 {
			consumer.MaxAttempts = 5
		}
	}
	return &Dispatcher{
		db:        db,
		store:     store,
		consumers: consumers,
		enabled:   enabled,
		logger:    logger,
		pollEvery: time.Second,
		now:       time.Now,
	}, nil
}

func (d *Dispatcher) Run(ctx context.Context) error {
	idle := d.pollEvery
	for ctx.Err() == nil {
		// Subscribe before querying so a commit during the scan cannot be missed.
		wake := d.store.Wake()
		next, err := d.dispatch(ctx)
		if err != nil && !errors.Is(err, context.Canceled) {
			d.logger.Error("event dispatch cycle failed", "error", err)
			idle = d.pollEvery
		}
		wait := idle
		if !next.IsZero() {
			wait = min(wait, next.Sub(d.now()))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-wake:
			idle = d.pollEvery
		case <-time.After(wait):
			idle = min(2*idle, 60*time.Second)
		}
	}
	return nil
}

func (d *Dispatcher) DispatchOnce(ctx context.Context) error {
	_, err := d.dispatch(ctx)
	return err
}

func (d *Dispatcher) dispatch(ctx context.Context) (time.Time, error) {
	if err := d.Register(ctx); err != nil {
		return time.Time{}, err
	}
	var next time.Time
	var errs []error
	q := dbsqlc.New(d.db)
	for _, consumer := range d.consumers {
		if !d.enabled(consumer.Module) {
			continue
		}
		for processed := 0; ; processed++ {
			ms, err := q.NextDeliveryAt(ctx, string(consumer.ID))
			if errors.Is(err, sql.ErrNoRows) {
				break
			}
			if err != nil {
				errs = append(errs, fmt.Errorf("schedule consumer %q: %w", consumer.ID, err))
				break
			}
			due := time.UnixMilli(ms)
			if due.After(d.now()) || processed == 100 {
				if next.IsZero() || due.Before(next) {
					next = due
				}
				break
			}
			delivery, found, err := d.claim(ctx, consumer)
			if err != nil {
				errs = append(errs, fmt.Errorf("claim consumer %q: %w", consumer.ID, err))
				break
			}
			if !found {
				break
			}
			d.handle(ctx, consumer, delivery)
		}
	}
	return next, errors.Join(errs...)
}

// Register replaces this dispatcher's topic registrations and backfills history
// atomically. Other dispatchers' registrations and delivery states are retained.
func (d *Dispatcher) Register(ctx context.Context) error {
	d.registerMu.Lock()
	defer d.registerMu.Unlock()
	if d.registered {
		return nil
	}
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin event consumer registration: %w", err)
	}
	defer tx.Rollback()
	queries := dbsqlc.New(tx)
	now := d.now().UTC().UnixMilli()
	for _, consumer := range d.consumers {
		if err := queries.DeleteEventConsumerTopics(ctx, string(consumer.ID)); err != nil {
			return fmt.Errorf("replace consumer %q topics: %w", consumer.ID, err)
		}
		for _, topic := range consumer.Topics {
			if err := queries.InsertEventConsumerTopic(ctx, dbsqlc.InsertEventConsumerTopicParams{
				ConsumerID: string(consumer.ID), Topic: topic,
			}); err != nil {
				return fmt.Errorf("register consumer %q topic: %w", consumer.ID, err)
			}
		}
		if consumer.SkipBackfill {
			continue
		}
		if err := queries.BackfillEventDeliveries(ctx, dbsqlc.BackfillEventDeliveriesParams{
			ConsumerID: string(consumer.ID), UpdatedAt: now,
		}); err != nil {
			return fmt.Errorf("backfill consumer %q deliveries: %w", consumer.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit event consumer registration: %w", err)
	}
	d.registered = true
	return nil
}

type claimedDelivery struct {
	event    contracts.Event
	attempts int
}

func (d *Dispatcher) claim(ctx context.Context, consumer contracts.EventConsumer) (claimedDelivery, bool, error) {
	now := d.now().UTC()
	leaseUntil := now.Add(consumer.Timeout + 5*time.Second).UnixMilli()
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return claimedDelivery{}, false, err
	}
	defer tx.Rollback()

	queries := dbsqlc.New(tx)
	row, err := queries.GetClaimableDelivery(ctx, dbsqlc.GetClaimableDeliveryParams{
		ConsumerID:    string(consumer.ID),
		NextAttemptAt: sql.NullInt64{Int64: now.UnixMilli(), Valid: true},
		LockedUntil:   sql.NullInt64{Int64: now.UnixMilli(), Valid: true},
	})
	if errors.Is(err, sql.ErrNoRows) {
		return claimedDelivery{}, false, nil
	}
	if err != nil {
		return claimedDelivery{}, false, err
	}
	delivery := claimedDelivery{
		event: contracts.Event{
			ID: contracts.EventID(row.EventID), UserID: row.UserID, Topic: row.Topic, SchemaVersion: int(row.SchemaVersion),
			SourceModule: contracts.ModuleID(row.SourceModule), AggregateID: row.AggregateID,
			OccurredAt: time.UnixMilli(row.OccurredAt).UTC(), Payload: json.RawMessage(row.PayloadJson),
		},
		attempts: int(row.Attempts) + 1,
	}
	rows, err := queries.MarkDeliveryRunning(ctx, dbsqlc.MarkDeliveryRunningParams{
		Attempts: int64(delivery.attempts), LockedUntil: sql.NullInt64{Int64: leaseUntil, Valid: true},
		StartedAt: sql.NullInt64{Int64: now.UnixMilli(), Valid: true}, UpdatedAt: now.UnixMilli(),
		EventID: row.EventID, ConsumerID: string(consumer.ID),
	})
	if err != nil || rows != 1 {
		return claimedDelivery{}, false, fmt.Errorf("claim update affected %d rows: %w", rows, err)
	}
	if err := tx.Commit(); err != nil {
		return claimedDelivery{}, false, err
	}
	return delivery, true, nil
}

func (d *Dispatcher) handle(parent context.Context, consumer contracts.EventConsumer, delivery claimedDelivery) {
	d.logger.Debug("event delivery started", "eventId", delivery.event.ID, "consumerId", consumer.ID, "attempt", delivery.attempts)
	ctx, cancel := context.WithTimeout(parent, consumer.Timeout)
	// Never inherit the dispatch loop caller's identity for a persisted event.
	ctx = contracts.WithPrincipal(ctx, contracts.Principal{})
	var err error
	if delivery.event.UserID != "" {
		if d.users == nil {
			err = errors.New("event user directory is unavailable")
		} else {
			var active bool
			active, err = d.users.IsUserActive(ctx, delivery.event.UserID)
			if err == nil && !active {
				err = inactiveUserError{}
			}
			if err == nil {
				ctx = contracts.WithPrincipal(ctx, contracts.Principal{UserID: delivery.event.UserID, Role: contracts.RoleUser})
			}
		}
	}
	if err == nil {
		err = consumer.Handler(ctx, delivery.event)
	}
	cancel()

	updateCtx, updateCancel := context.WithTimeout(context.WithoutCancel(parent), 3*time.Second)
	defer updateCancel()
	now := d.now().UTC()
	queries := dbsqlc.New(d.db)
	if err == nil {
		updateErr := queries.MarkDeliverySucceeded(updateCtx, dbsqlc.MarkDeliverySucceededParams{
			CompletedAt: sql.NullInt64{Int64: now.UnixMilli(), Valid: true}, UpdatedAt: now.UnixMilli(),
			EventID: string(delivery.event.ID), ConsumerID: string(consumer.ID),
		})
		if updateErr != nil {
			d.logger.Error("mark event delivery succeeded", "eventId", delivery.event.ID, "consumerId", consumer.ID, "error", updateErr)
		} else {
			d.logger.Debug("event delivered", "eventId", delivery.event.ID, "consumerId", consumer.ID)
		}
		return
	}

	status := "retry"
	delay := backoff(delivery.attempts)
	var retryAfter contracts.RetryAfterError
	if errors.As(err, &retryAfter) {
		delay = max(delay, retryAfter.RetryAfter())
	}
	nextAttempt := now.Add(delay).UnixMilli()
	var permanent contracts.PermanentDeliveryError
	if delivery.attempts >= consumer.MaxAttempts || (errors.As(err, &permanent) && permanent.Permanent()) {
		status = "dead"
		nextAttempt = 0
	}
	level := slog.LevelWarn
	if status == "dead" {
		level = slog.LevelError
	}
	d.logger.Log(parent, level, "event delivery failed", "eventId", delivery.event.ID, "consumerId", consumer.ID,
		"attempt", delivery.attempts, "status", status, "errorType", fmt.Sprintf("%T", err))
	updateErr := queries.MarkDeliveryFailed(updateCtx, dbsqlc.MarkDeliveryFailedParams{
		Status: status, NextAttemptAt: nextAttempt,
		LastError: sql.NullString{String: truncateError(err), Valid: true}, UpdatedAt: now.UnixMilli(),
		EventID: string(delivery.event.ID), ConsumerID: string(consumer.ID),
	})
	if updateErr != nil {
		d.logger.Error("mark event delivery failed", "eventId", delivery.event.ID, "consumerId", consumer.ID, "error", updateErr)
	}
}

func backoff(attempt int) time.Duration {
	seconds := math.Pow(2, float64(max(attempt-1, 0)))
	return min(time.Duration(seconds)*time.Second, 5*time.Minute)
}

func truncateError(err error) string {
	const maxLength = 2000
	message := err.Error()
	if len(message) > maxLength {
		return message[:maxLength]
	}
	return message
}
