package todo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"workbench/internal/capabilities/notifications"
	"workbench/internal/contracts"
	workbenchdb "workbench/internal/foundation/database"
	dbsqlc "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/events"
)

func todoContext() context.Context {
	return contracts.WithPrincipal(context.Background(), contracts.Principal{UserID: contracts.LegacyUserID, Role: contracts.RoleAdmin})
}

func todoRequest(method, target string, body io.Reader) *http.Request {
	return httptest.NewRequest(method, target, body).WithContext(todoContext())
}

type todoUsers []string

func (users todoUsers) ActiveUserIDs(context.Context) ([]string, error) { return users, nil }
func (users todoUsers) IsUserActive(_ context.Context, id string) (bool, error) {
	for _, user := range users {
		if user == id {
			return true, nil
		}
	}
	return false, nil
}

func (users todoUsers) IsUserActiveTx(ctx context.Context, _ *sql.Tx, id string) (bool, error) {
	return users.IsUserActive(ctx, id)
}

func (failingPublisher) CommitEvents(tx *sql.Tx) error { return tx.Commit() }

type failingPublisher struct{}

func (failingPublisher) Publish(context.Context, contracts.NewEvent) (contracts.EventID, error) {
	return "", errors.New("event store unavailable")
}

func (failingPublisher) PublishTx(context.Context, *sql.Tx, contracts.NewEvent) (contracts.EventID, error) {
	return "", errors.New("event store unavailable")
}

func openTodoModule(t *testing.T) (*Module, *workbenchdb.Database) {
	t.Helper()
	ctx := todoContext()
	database, err := workbenchdb.Open(ctx, workbenchdb.Config{Path: filepath.Join(t.TempDir(), "data.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := database.MigrateCore(ctx); err != nil {
		t.Fatal(err)
	}
	eventStore := events.NewStore(database.SQL())
	notificationService, err := notifications.NewService(database.SQL(), eventStore)
	if err != nil {
		t.Fatal(err)
	}
	module, err := New(database.SQL(), eventStore, notificationService, todoUsers{contracts.LegacyUserID})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateModule(ctx, "todo", module.Migrations()); err != nil {
		t.Fatal(err)
	}
	return module, database
}

func TestTaskLifecyclePublishesDomainEvents(t *testing.T) {
	module, database := openTodoModule(t)
	created, err := module.Create(todoContext(), CreateTask{Title: "  Write tests  ", Description: "Cover events"})
	if err != nil {
		t.Fatal(err)
	}
	if created.Title != "Write tests" {
		t.Fatalf("created title = %q", created.Title)
	}
	completed := true
	updated, err := module.update(todoContext(), created.ID, UpdateTask{Completed: &completed})
	if err != nil {
		t.Fatal(err)
	}
	if updated.CompletedAt == nil {
		t.Fatal("task was not completed")
	}
	rows, err := database.SQL().Query("SELECT topic FROM events_log ORDER BY created_at, id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var topics []string
	for rows.Next() {
		var topic string
		if err := rows.Scan(&topic); err != nil {
			t.Fatal(err)
		}
		topics = append(topics, topic)
	}
	if len(topics) != 2 || topics[0] != "todo.task.created" || topics[1] != "todo.task.completed" {
		t.Fatalf("topics = %v", topics)
	}
}

func TestDueScanCreatesOneIdempotentNotification(t *testing.T) {
	module, database := openTodoModule(t)
	now := time.Unix(1_000, 0).UTC()
	module.now = func() time.Time { return now }
	due := now.Add(-time.Minute)
	task, err := module.Create(todoContext(), CreateTask{Title: "Overdue", DueAt: &due, Reminders: dueReminder()})
	if err != nil {
		t.Fatal(err)
	}
	run := contracts.JobRun{ID: "run", JobID: "todo.scan_due", ScheduledAt: now, Attempt: 1}
	if err := module.scanDue(todoContext(), run); err != nil {
		t.Fatal(err)
	}
	if err := module.scanDue(todoContext(), run); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := database.SQL().QueryRow("SELECT COUNT(*) FROM notifications").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("notification count = %d, want 1", count)
	}
	var id string
	if err := database.SQL().QueryRow("SELECT id FROM notifications").Scan(&id); err != nil {
		t.Fatal(err)
	}
	actions, err := dbsqlc.New(database.SQL()).LiveActions(todoContext(), dbsqlc.LiveActionsParams{UserID: "owner", NotificationID: id})
	if err != nil || len(actions) != 3 {
		t.Fatal(actions, err)
	}
	for i, a := range actions {
		var args struct{ Revision int64 }
		if json.Unmarshal([]byte(a.ArgumentsJson), &args) != nil || i == 0 && args.Revision != task.Revision || i > 0 && args.Revision != 2 {
			t.Fatal("wrong action revision", a)
		}
	}
	var external int
	if err := database.SQL().QueryRow("SELECT external FROM notifications WHERE source_module = 'todo'").Scan(&external); err != nil {
		t.Fatal(err)
	}
	if external != 1 {
		t.Fatalf("notification external = %d, want 1", external)
	}
	ctx := todoContext()
	if _, err := database.SQL().Exec("UPDATE notifications SET created_at=?, read_at=?", now.UnixMilli(), now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := dbsqlc.New(database.SQL()).DeleteOldHandledNotifications(ctx, now.Add(time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := module.scanDue(ctx, run); err != nil {
		t.Fatal(err)
	}
	if err := database.SQL().QueryRow("SELECT COUNT(*) FROM notifications").Scan(&count); err != nil || count != 0 {
		t.Fatalf("duplicate reminder after cleanup: %d %v", count, err)
	}
	changed := due.Add(-time.Hour)
	if _, err := module.update(ctx, task.ID, UpdateTask{DueAt: &changed}); err != nil {
		t.Fatal(err)
	}
	if err := module.scanDue(ctx, run); err != nil {
		t.Fatal(err)
	}
	if err := database.SQL().QueryRow("SELECT COUNT(*) FROM notifications").Scan(&count); err != nil || count != 1 {
		t.Fatalf("rescheduled reminders: %d %v", count, err)
	}
}

func TestDueScanVisitsEveryBatchWithEqualDueTimes(t *testing.T) {
	module, database := openTodoModule(t)
	ctx := todoContext()
	now := time.Unix(1_000, 0).UTC()
	module.now = func() time.Time { return now }
	due := now.Add(-time.Minute)
	for i := range 205 {
		if _, err := module.Create(ctx, CreateTask{Title: fmt.Sprintf("Overdue %03d", i), DueAt: &due, Reminders: dueReminder()}); err != nil {
			t.Fatal(err)
		}
	}
	future := now.Add(time.Minute)
	if _, err := module.Create(ctx, CreateTask{Title: "Not due", DueAt: &future}); err != nil {
		t.Fatal(err)
	}
	completed, err := module.Create(ctx, CreateTask{Title: "Completed", DueAt: &due, Reminders: dueReminder()})
	if err != nil {
		t.Fatal(err)
	}
	done := true
	if _, err := module.update(ctx, completed.ID, UpdateTask{Completed: &done}); err != nil {
		t.Fatal(err)
	}
	for scan := range 2 {
		if err := module.scanDue(ctx, contracts.JobRun{}); err != nil {
			t.Fatal(err)
		}
		var count int
		if err := database.SQL().QueryRow("SELECT COUNT(*) FROM notifications WHERE source_module = 'todo'").Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 205 {
			t.Fatalf("scan %d created %d notifications, want 205", scan, count)
		}
	}
}

func TestCreateRollsBackWhenDomainEventFails(t *testing.T) {
	_, database := openTodoModule(t)
	notificationService, err := notifications.NewService(database.SQL(), events.NewStore(database.SQL()))
	if err != nil {
		t.Fatal(err)
	}
	module, err := New(database.SQL(), failingPublisher{}, notificationService)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := module.Create(todoContext(), CreateTask{Title: "Must roll back"}); err == nil {
		t.Fatal("Create succeeded when event publication failed")
	}
	var tasks int
	if err := database.SQL().QueryRow("SELECT COUNT(*) FROM todo_tasks").Scan(&tasks); err != nil {
		t.Fatal(err)
	}
	if tasks != 0 {
		t.Fatalf("tasks after event failure = %d, want 0", tasks)
	}
}
func dueReminder() []CreateReminderInput {
	return []CreateReminderInput{{Kind: "relative", OffsetMinutes: new(int64)}}
}
