package todo

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"workbench/internal/contracts"
)

type disablingDirectory struct{ checks int }

func (*disablingDirectory) ActiveUserIDs(context.Context) ([]string, error) {
	return []string{"alice"}, nil
}

func (d *disablingDirectory) IsUserActive(context.Context, string) (bool, error) {
	d.checks++
	return d.checks == 1, nil
}

func (d *disablingDirectory) IsUserActiveTx(ctx context.Context, _ *sql.Tx, id string) (bool, error) {
	return d.IsUserActive(ctx, id)
}

func TestDueScanRechecksDisabledUserBeforeDelivery(t *testing.T) {
	m, _ := openTodoModule(t)
	now := time.Date(2026, 9, 7, 12, 0, 0, 0, time.UTC)
	m.now = func() time.Time { return now }
	due := now.Add(-time.Minute)
	if _, err := m.Create(userContext("alice"), CreateTask{Title: "private", DueAt: &due, Reminders: dueReminder()}); err != nil {
		t.Fatal(err)
	}
	m.users = &disablingDirectory{}
	recorder := &capturedNotifications{}
	m.notifications = recorder
	if err := m.scanDue(context.Background(), contracts.JobRun{}); err != nil {
		t.Fatal(err)
	}
	if len(recorder.items) != 0 {
		t.Fatalf("sent notification after disable: %+v", recorder.items)
	}
}

func TestTodoJobsRejectDirectoryWithMissingOwner(t *testing.T) {
	m, _ := openTodoModule(t)
	m.users = todoUsers{""}
	called := false
	if err := m.forActiveUsers(context.Background(), func(context.Context) error { called = true; return nil }); err == nil || called {
		t.Fatalf("empty owner accepted: called=%v err=%v", called, err)
	}
}
