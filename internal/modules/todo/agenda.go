package todo

import (
	"context"
	"net/http"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
	todosqlc "workbench/internal/modules/todo/sqlc"
)

const agendaTaskLimit = 8

type AgendaTask struct {
	Task
	Overdue bool `json:"overdue"`
}

type Agenda struct {
	TimeZone          string       `json:"timeZone"`
	Total             int64        `json:"total"`
	Overdue           int64        `json:"overdue"`
	Items             []AgendaTask `json:"items"`
	Reminders         []Reminder   `json:"reminders"`
	UpcomingRecurring []Task       `json:"upcomingRecurring"`
	CompletedToday    int64        `json:"completedToday"`
}

func (m *Module) agenda(ctx context.Context, zone string) (Agenda, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Agenda{}, err
	}
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" || zone == "Local" {
		zone, loc = "UTC", time.UTC
	}
	now := m.now().In(loc)
	endOfDay := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, loc)
	startOfDay := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	completedToday, err := m.queries.CountCompletedBetween(ctx, todosqlc.CountCompletedBetweenParams{
		UserID: userID, CompletedAt: startOfDay.UnixMilli(), CompletedAt_2: endOfDay.UnixMilli(),
	})
	if err != nil {
		return Agenda{}, err
	}
	counts, err := m.queries.CountAgendaTasks(ctx, todosqlc.CountAgendaTasksParams{UserID: userID, NowMs: now.UnixMilli(), DueBefore: endOfDay.UnixMilli()})
	if err != nil {
		return Agenda{}, err
	}
	rows, err := m.queries.ListAgendaTasks(ctx, todosqlc.ListAgendaTasksParams{UserID: userID, DueBefore: endOfDay.UnixMilli(), RowLimit: agendaTaskLimit})
	if err != nil {
		return Agenda{}, err
	}
	out := Agenda{
		TimeZone: zone, Total: counts.Total, Overdue: counts.Overdue, CompletedToday: completedToday,
		Items: make([]AgendaTask, 0, len(rows)), Reminders: []Reminder{}, UpcomingRecurring: []Task{},
	}

	for _, row := range rows {
		task := taskFromRow(row)
		out.Items = append(out.Items, AgendaTask{Task: task, Overdue: task.DueAt != nil && task.DueAt.Before(now)})
	}
	pending, err := m.reminders(ctx, "", "pending", "", 8)
	if err != nil {
		return Agenda{}, err
	}
	for _, r := range pending.Items {
		if r.NextFireAt.Before(endOfDay) {
			out.Reminders = append(out.Reminders, r)
		}
	}
	upcoming, err := m.queries.UpcomingRecurring(ctx, todosqlc.UpcomingRecurringParams{UserID: userID, StartMs: endOfDay.UnixMilli()})
	if err != nil {
		return Agenda{}, err
	}
	for _, row := range upcoming {
		out.UpcomingRecurring = append(out.UpcomingRecurring, taskFromRow(row))
	}
	return out, nil
}

func (m *Module) agendaHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	out, err := m.agenda(r.Context(), r.URL.Query().Get("tz"))
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "todo_agenda_failed", "无法读取今日待办")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, http.StatusOK, out)
}
