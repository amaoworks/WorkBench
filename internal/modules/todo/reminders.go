package todo

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/identity"
	"workbench/internal/modules/todo/sqlc"
)

type CreateReminderInput struct {
	TaskID        string     `json:"taskId,omitempty"`
	Title         string     `json:"title,omitempty"`
	Kind          string     `json:"kind"`
	At            *time.Time `json:"at,omitempty"`
	OffsetMinutes *int64     `json:"offsetMinutes,omitempty"`
	RepeatMinutes *int64     `json:"repeatMinutes,omitempty"`
}

type Reminder struct {
	CreateReminderInput
	ID          string     `json:"id"`
	TaskTitle   string     `json:"taskTitle,omitempty"`
	NextFireAt  *time.Time `json:"nextFireAt,omitempty"`
	LastFiredAt *time.Time `json:"lastFiredAt,omitempty"`
	Revision    int64      `json:"revision"`
}

func reminderFromRow(r todosqlc.TodoReminder, title string) Reminder {
	in := CreateReminderInput{TaskID: r.TaskID.String, Title: r.Title.String, Kind: "absolute", At: nullableTime(r.AbsoluteAt)}
	if r.OffsetMinutes.Valid {
		in.Kind = "relative"
		in.OffsetMinutes = &r.OffsetMinutes.Int64
	}
	if r.RepeatMinutes.Valid {
		in.RepeatMinutes = &r.RepeatMinutes.Int64
	}
	return Reminder{CreateReminderInput: in, ID: r.ID, TaskTitle: title, NextFireAt: nullableTime(r.NextFireAt), LastFiredAt: nullableTime(r.LastFiredAt), Revision: r.Revision}
}

func relativeFire(due *time.Time, offset int64) (sql.NullInt64, error) {
	if offset > 0 || offset < math.MinInt64/60000 {
		return sql.NullInt64{}, errors.New("invalid offsetMinutes")
	}
	if due == nil {
		return sql.NullInt64{}, nil
	}
	ms := due.UnixMilli() + offset*60000
	if ms > due.UnixMilli() || time.UnixMilli(ms).UTC().Year() < 0 {
		return sql.NullInt64{}, errors.New("reminder outside date range")
	}
	return sql.NullInt64{Int64: ms, Valid: true}, nil
}

func (in CreateReminderInput) row(user, id string, task Task) (todosqlc.TodoReminder, error) {
	title := strings.TrimSpace(in.Title)
	r := todosqlc.TodoReminder{UserID: user, ID: id, TaskID: toNullString(in.TaskID), Title: toNullString(title), Revision: 1}
	if len(title) > 300 || (in.TaskID == "" && title == "") {
		return r, errors.New("invalid reminder title")
	}
	if n := in.RepeatMinutes; n != nil {
		if *n < 1 || *n > 5256000 {
			return r, errors.New("invalid repeatMinutes")
		}
		r.RepeatMinutes = sql.NullInt64{Int64: *n, Valid: true}
	}
	switch {
	case in.Kind == "relative" && in.TaskID != "" && in.OffsetMinutes != nil && in.At == nil:
		r.OffsetMinutes = sql.NullInt64{Int64: *in.OffsetMinutes, Valid: true}
		next, err := relativeFire(task.DueAt, *in.OffsetMinutes)
		if err != nil {
			return r, err
		}
		r.NextFireAt = next
	case in.Kind == "absolute" && in.At != nil && in.OffsetMinutes == nil:
		r.AbsoluteAt = toNullTime(in.At)
		r.NextFireAt = r.AbsoluteAt
	default:
		return r, errors.New("invalid reminder schedule")
	}
	return r, nil
}

func insertReminder(ctx context.Context, q *todosqlc.Queries, user string, in CreateReminderInput, task Task) (Reminder, error) {
	id, err := identity.New()
	if err != nil {
		return Reminder{}, err
	}
	r, err := in.row(user, id, task)
	if err != nil {
		return Reminder{}, err
	}
	err = q.InsertReminder(ctx, todosqlc.InsertReminderParams{
		UserID: user, ID: id, TaskID: r.TaskID,
		Title: r.Title, AbsoluteAt: r.AbsoluteAt, OffsetMinutes: r.OffsetMinutes,
		RepeatMinutes: r.RepeatMinutes, NextFireAt: r.NextFireAt,
	})
	return reminderFromRow(r, task.Title), err
}

func checkMutation(n int64, err error) error {
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrTaskConflict
	}
	return nil
}

func saveReminder(ctx context.Context, q *todosqlc.Queries, r todosqlc.TodoReminder) error {
	return checkMutation(q.UpdateReminder(ctx, todosqlc.UpdateReminderParams{
		UserID: r.UserID, ID: r.ID, Revision: r.Revision,
		Title: r.Title, AbsoluteAt: r.AbsoluteAt, OffsetMinutes: r.OffsetMinutes,
		RepeatMinutes: r.RepeatMinutes, NextFireAt: r.NextFireAt, LastFiredAt: r.LastFiredAt,
	}))
}

func (m *Module) changeReminder(ctx context.Context, id string, rev int64, in *CreateReminderInput, until *time.Time) (Reminder, error) {
	user, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Reminder{}, err
	}
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return Reminder{}, err
	}
	defer tx.Rollback()
	q := m.queries.WithTx(tx)
	var row todosqlc.GetReminderRow
	if id != "" {
		row, err = q.GetReminder(ctx, todosqlc.GetReminderParams{UserID: user, ID: id})
		if err != nil {
			return Reminder{}, err
		}
		if rev < 1 {
			return Reminder{}, errors.New("revision required")
		}
		if rev != row.TodoReminder.Revision {
			return Reminder{}, ErrTaskConflict
		}
	}
	r := row.TodoReminder
	switch {
	case until != nil:
		if until.UnixMilli() <= m.now().UnixMilli() {
			return Reminder{}, errors.New("until must be in the future")
		}
		r.NextFireAt = toNullTime(until)
	case in == nil:
		if err := checkMutation(q.DeleteReminder(ctx, todosqlc.DeleteReminderParams{UserID: user, ID: id, Revision: rev})); err != nil {
			return Reminder{}, err
		}
		return Reminder{}, tx.Commit()
	default:
		if id != "" {
			if in.TaskID != "" && in.TaskID != r.TaskID.String {
				return Reminder{}, errors.New("taskId is immutable")
			}
			in.TaskID = r.TaskID.String
		}
		var task Task
		if in.TaskID != "" {
			t, err := q.GetTask(ctx, todosqlc.GetTaskParams{UserID: user, ID: in.TaskID})
			if err != nil {
				return Reminder{}, err
			}
			task = taskFromRow(t)
		}
		if id == "" {
			out, err := insertReminder(ctx, q, user, *in, task)
			if err != nil {
				return Reminder{}, err
			}
			return out, tx.Commit()
		}
		r, err = in.row(user, id, task)
		if err != nil {
			return Reminder{}, err
		}
		r.Revision = rev
	}
	if err := saveReminder(ctx, q, r); err != nil {
		return Reminder{}, err
	}
	r.Revision++
	return reminderFromRow(r, row.TaskTitle.String), tx.Commit()
}

type reminderSnapshot struct {
	ID         string
	Revision   int64
	Next, Last *time.Time
}

func resetRelative(ctx context.Context, q *todosqlc.Queries, user string, t Task) ([]reminderSnapshot, error) {
	rows, err := q.RelativeReminders(ctx, todosqlc.RelativeRemindersParams{UserID: user, TaskID: toNullString(t.ID)})
	if err != nil {
		return nil, err
	}
	before := make([]reminderSnapshot, 0, len(rows))
	for _, r := range rows {
		before = append(before, reminderSnapshot{r.ID, r.Revision, nullableTime(r.NextFireAt), nullableTime(r.LastFiredAt)})
		r.NextFireAt, err = relativeFire(t.DueAt, r.OffsetMinutes.Int64)
		if err != nil {
			return nil, err
		}
		r.LastFiredAt = sql.NullInt64{}
		if err := saveReminder(ctx, q, r); err != nil {
			return nil, err
		}
	}
	return before, nil
}

type Page[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
}

func (m *Module) reminders(ctx context.Context, taskID, scope, cursor string, limit int64) (Page[Reminder], error) {
	out := Page[Reminder]{Items: []Reminder{}}
	user, err := contracts.RequireUserID(ctx)
	if err != nil {
		return out, err
	}
	if limit < 1 || limit > 100 || (scope != "" && scope != "all" && scope != "standalone" && scope != "pending") {
		return out, errors.New("invalid reminder filter")
	}
	p := todosqlc.ListRemindersParams{UserID: user, TaskFilter: taskID, Scope: scope, CursorMs: math.MinInt64, PageLimit: limit + 1}
	if cursor != "" {
		data, err := base64.RawURLEncoding.DecodeString(cursor)
		ms, id, ok := strings.Cut(string(data), ":")
		if err != nil || !ok || id == "" {
			return out, errors.New("invalid cursor")
		}
		p.CursorID = id
		p.CursorMs, err = strconv.ParseInt(ms, 10, 64)
		if err != nil {
			return out, errors.New("invalid cursor")
		}
	}
	rows, err := m.queries.ListReminders(ctx, p)
	if err != nil {
		return out, err
	}
	for i, row := range rows {
		r := row.TodoReminder
		out.Items = append(out.Items, reminderFromRow(r, row.TaskTitle.String))
		if int64(i+1) == limit && len(rows) > i+1 {
			ms := int64(math.MaxInt64)
			if r.NextFireAt.Valid {
				ms = r.NextFireAt.Int64
			}
			out.NextCursor = base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(ms, 10) + ":" + r.ID))
			break
		}
	}
	return out, nil
}
