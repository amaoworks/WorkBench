package todo

import (
	"database/sql"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"workbench/internal/contracts"
)

func TestRecurrenceCalendar(t *testing.T) {
	for _, tc := range []struct{ mode, unit, due, now, want string }{
		{"fixed", "month", "2024-01-31T09:00:00-05:00", "2024-02-01T00:00:00Z", "2024-02-29T09:00:00-05:00"},
		{"fixed", "month", "2024-01-31T09:00:00-05:00", "2024-02-29T14:00:00Z", "2024-03-31T09:00:00-04:00"},
		{"fixed", "day", "2024-03-09T02:30:00-05:00", "2024-03-09T00:00:00Z", "2024-03-10T03:30:00-04:00"},
		{"fixed", "day", "2024-03-09T02:30:00-05:00", "2024-03-10T07:30:00Z", "2024-03-11T02:30:00-04:00"},
		{"fixed", "day", "2024-11-02T01:30:00-04:00", "2024-11-02T12:00:00Z", "2024-11-03T01:30:00-04:00"},
		{"after_completion", "year", "2023-12-01T00:00:00Z", "2024-02-29T14:00:00Z", "2025-02-28T09:00:00-05:00"},
	} {
		due, err := time.Parse(time.RFC3339, tc.due)
		if err != nil {
			t.Fatal(err)
		}
		now, err := time.Parse(time.RFC3339, tc.now)
		if err != nil {
			t.Fatal(err)
		}
		task := Task{DueAt: &due}
		if err := task.schedule(&Recurrence{Mode: tc.mode, Unit: tc.unit, Every: 1, TimeZone: "America/New_York"}); err != nil {
			t.Fatal(err)
		}
		got, err := task.nextDue(now)
		loc, _ := time.LoadLocation("America/New_York")
		if err != nil || got.In(loc).Format(time.RFC3339) != tc.want {
			t.Errorf("%+v got %v %v", tc, got, err)
		}
	}
}

func TestCompletionCASAndUndo(t *testing.T) {
	m, _ := openTodoModule(t)
	ctx := todoContext()
	now := time.Date(2026, 1, 31, 9, 0, 0, 0, time.UTC)
	m.now = func() time.Time { return now }
	task, err := m.Create(ctx, CreateTask{Title: "rent", DueAt: &now, Recurrence: &Recurrence{Mode: "fixed", Every: 1, Unit: "month", TimeZone: "UTC"}, Reminders: dueReminder()})
	if err != nil {
		t.Fatal(err)
	}
	in := completeInput{Revision: &task.Revision, Amount: "30 USD"}
	events := m.events
	m.events = failingPublisher{}
	if _, err := m.complete(ctx, task.ID, in); err == nil {
		t.Fatal("event failure ignored")
	}
	m.events = events
	results := make(chan error, 2)
	for range 2 {
		go func() { _, err := m.complete(ctx, task.ID, in); results <- err }()
	}
	a, b := <-results, <-results
	if (a == nil) == (b == nil) {
		t.Fatalf("expected one commit: %v %v", a, b)
	}
	history, err := m.completions(ctx, task.ID, "", 50)
	if err != nil || len(history.Items) != 1 || history.Items[0].TaskRevision != 2 || !history.Items[0].ScheduledDueAt.Equal(now) {
		t.Fatalf("history %+v %v", history, err)
	}
	read := func() Reminder {
		page, err := m.reminders(ctx, task.ID, "", "", 50)
		if err != nil || len(page.Items) != 1 {
			t.Fatalf("reminders %+v %v", page, err)
		}
		return page.Items[0]
	}
	if r := read(); r.Revision != 2 || r.NextFireAt.Day() != 28 {
		t.Fatalf("advance %+v", r)
	}
	undo := UpdateTask{Revision: new(int64(2)), undo: new(int64(2))}
	m.events = failingPublisher{}
	if _, err := m.update(ctx, task.ID, undo); err == nil {
		t.Fatal("undo committed")
	}
	m.events = events
	restored, err := m.update(ctx, task.ID, undo)
	if err != nil || restored.Revision != 3 || !restored.DueAt.Equal(now) || !read().NextFireAt.Equal(now) {
		t.Fatalf("restore %+v %v", restored, err)
	}
	if _, err = m.complete(ctx, task.ID, completeInput{Revision: &restored.Revision}); err != nil {
		t.Fatal(err)
	}
	r := read()
	if _, err = m.changeReminder(ctx, r.ID, r.Revision, nil, new(now.Add(time.Hour))); err != nil {
		t.Fatal(err)
	}
	if _, err = m.update(ctx, task.ID, UpdateTask{Revision: new(int64(4)), undo: new(int64(4))}); !errors.Is(err, ErrTaskConflict) {
		t.Fatalf("undo after snooze: %v", err)
	}
}

func TestStandaloneRepeatAndBareDeadline(t *testing.T) {
	m, _ := openTodoModule(t)
	ctx := todoContext()
	now := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	m.now = func() time.Time { return now }
	due := now.Add(-time.Hour)
	if _, err := m.Create(ctx, CreateTask{Title: "silent", DueAt: &due}); err != nil {
		t.Fatal(err)
	}
	r, err := m.changeReminder(ctx, "", 0, &CreateReminderInput{Title: "repeat", Kind: "absolute", At: &due, RepeatMinutes: new(int64(5))}, nil)
	if err != nil {
		t.Fatal(err)
	}
	until := now.Add(time.Minute)
	if _, err = m.changeReminder(ctx, r.ID, r.Revision, nil, &until); err != nil {
		t.Fatal(err)
	}
	recorder := &capturedNotifications{}
	m.notifications = recorder
	scan := func() {
		if err := m.scanDue(ctx, contracts.JobRun{}); err != nil {
			t.Fatal(err)
		}
	}
	scan()
	if len(recorder.items) != 0 {
		t.Fatal("early or implicit reminder")
	}
	now = until.Add(12 * time.Minute)
	scan()
	scan()
	page, err := m.reminders(ctx, "", "pending", "", 50)
	if err != nil || len(recorder.items) != 1 || len(page.Items) != 1 || !page.Items[0].NextFireAt.Equal(due.Add(75*time.Minute)) {
		t.Fatalf("dispatch %+v %+v %v", recorder.items, page, err)
	}
}

func TestOfflineImportOwnerIsolation(t *testing.T) {
	m, _ := openTodoModule(t)
	const body = `{"timeZone":"UTC","dueHour":9,"offsetMinutes":0,"subscriptions":[{"id":1,"name":"Music","next_payment":"2026-09-10","cycle":"3","frequency":1,"price":"9.90","currency_code":"USD","logo":"music.png","auto_renew":1},{"id":"2","inactive":true}]}`
	for _, id := range []string{"alice", "bob"} {
		for _, want := range []string{`{"created":1,"skipped":1}`, `{"created":0,"skipped":2}`} {
			w := httptest.NewRecorder()
			m.importHTTP(w, userRequest(id, "POST", "/", body))
			if w.Code != 200 || w.Body.String() != want+"\n" {
				t.Fatalf("import %d %s", w.Code, w.Body)
			}
		}
	}
	alice, bob := userContext("alice"), userContext("bob")
	page, err := m.reminders(alice, "", "all", "", 50)
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("owner reminders %+v %v", page, err)
	}
	r := page.Items[0]
	done, err := m.complete(alice, r.TaskID, completeInput{Revision: new(int64(1))})
	if err != nil || done.Completion.Amount != "9.90 USD" || done.Task.Recurrence.Unit != "month" {
		t.Fatalf("imported %+v %v", done, err)
	}
	if _, err = m.completions(bob, r.TaskID, "", 50); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("foreign history %v", err)
	}
	if _, err = m.changeReminder(bob, r.ID, 2, nil, nil); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("foreign deletion %v", err)
	}
	if _, err = m.changeReminder(bob, "", 0, &r.CreateReminderInput, nil); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("foreign attachment %v", err)
	}
}
