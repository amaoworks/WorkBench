package todo

import (
	"fmt"
	"testing"
	"time"
)

func TestAgendaListsOverdueAndTodayOnly(t *testing.T) {
	module, _ := openTodoModule(t)
	ctx := todoContext()
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Skip("no tzdata")
	}
	now := time.Date(2026, 10, 26, 10, 0, 0, 0, shanghai)
	module.now = func() time.Time { return now }
	at := func(d time.Duration) *time.Time { v := now.Add(d); return &v }
	for _, input := range []CreateTask{
		{Title: "overdue", DueAt: at(-26 * time.Hour)},
		{Title: "later today", DueAt: at(8 * time.Hour)},
		{Title: "tomorrow", DueAt: at(15 * time.Hour)},
		{Title: "no due"},
	} {
		if _, err := module.Create(ctx, input); err != nil {
			t.Fatal(err)
		}
	}
	done, err := module.Create(ctx, CreateTask{Title: "done", DueAt: at(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	completed := true
	if _, err := module.update(ctx, done.ID, UpdateTask{Completed: &completed}); err != nil {
		t.Fatal(err)
	}
	agenda, err := module.agenda(ctx, "Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	if agenda.Total != 2 || agenda.Overdue != 1 || len(agenda.Items) != 2 || agenda.Items[0].Title != "overdue" || !agenda.Items[0].Overdue || agenda.Items[1].Overdue {
		t.Fatalf("agenda %+v", agenda)
	}
	if len(agenda.Reminders) != 0 {
		t.Fatal("bare tasks created reminders")
	}
}

func TestAgendaLimitsItemsAndKeepsTotal(t *testing.T) {
	module, _ := openTodoModule(t)
	ctx := todoContext()
	now := time.Date(2026, 10, 26, 8, 0, 0, 0, time.UTC)
	module.now = func() time.Time { return now }

	for i := range 10 {
		due := now.Add(time.Duration(i+1) * time.Hour)
		if _, err := module.Create(ctx, CreateTask{Title: fmt.Sprintf("task-%02d", i), DueAt: &due}); err != nil {
			t.Fatal(err)
		}
	}

	agenda, err := module.agenda(ctx, "UTC")
	if err != nil {
		t.Fatal(err)
	}
	if agenda.Total != 10 {
		t.Fatalf("total = %d, want 10", agenda.Total)
	}
	if len(agenda.Items) != agendaTaskLimit {
		t.Fatalf("items = %d, want %d", len(agenda.Items), agendaTaskLimit)
	}
	if agenda.Items[0].Title != "task-00" || agenda.Items[7].Title != "task-07" {
		t.Fatalf("items are not the earliest eight tasks: %+v", agenda.Items)
	}
}
