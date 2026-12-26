package todo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"workbench/internal/contracts"
	"workbench/internal/modules/todo/sqlc"
)

var errPaused = errors.New("待办已暂停")

type Completion struct {
	TaskID         string     `json:"taskId"`
	TaskRevision   int64      `json:"taskRevision"`
	CompletedAt    time.Time  `json:"completedAt"`
	ScheduledDueAt *time.Time `json:"scheduledDueAt,omitempty"`
	Note           string     `json:"note,omitempty"`
	Amount         string     `json:"amount,omitempty"`
}

type completeInput struct {
	Revision *int64 `json:"revision"`
	Note     string `json:"note"`
	Amount   string `json:"amount"`
}

type completeResult struct {
	Task       Task       `json:"task"`
	Completion Completion `json:"completion"`
}

func (m *Module) complete(ctx context.Context, id string, in completeInput) (completeResult, error) {
	out := completeResult{Completion: Completion{Note: in.Note, Amount: in.Amount}}
	task, err := m.update(ctx, id, UpdateTask{Revision: in.Revision, Completed: new(true), completion: &out.Completion})
	out.Task = task
	return out, err
}

func recordCompletion(ctx context.Context, q *todosqlc.Queries, user string, t *Task, c *Completion) error {
	if c == nil {
		c = &Completion{}
	}
	c.TaskID, c.TaskRevision, c.CompletedAt, c.ScheduledDueAt = t.ID, t.Revision+1, t.UpdatedAt, t.DueAt
	c.Amount = strings.TrimSpace(c.Amount)
	if c.Amount == "" {
		c.Amount = t.Amount
	}
	if utf8.RuneCountInString(c.Amount) > 40 || len(c.Note) > 10000 {
		return errors.New("invalid completion amount or note")
	}
	var snapshot sql.NullString
	if t.Recurrence == nil {
		t.CompletedAt = &c.CompletedAt
	} else {
		next, err := t.nextDue(c.CompletedAt)
		if err != nil {
			return err
		}
		t.DueAt = &next
		before, err := resetRelative(ctx, q, user, *t)
		if err != nil {
			return err
		}
		data, err := json.Marshal(before)
		if err != nil {
			return err
		}
		snapshot = toNullString(string(data))
	}
	return q.InsertCompletion(ctx, todosqlc.InsertCompletionParams{
		UserID: user, TaskID: t.ID, TaskRevision: c.TaskRevision,
		CompletedAt: c.CompletedAt.UnixMilli(), ScheduledDueAt: toNullTime(c.ScheduledDueAt), Note: toNullString(c.Note),
		Amount: toNullString(c.Amount), RelativeBefore: snapshot,
	})
}

func completionFromRow(c todosqlc.TodoTaskCompletion) Completion {
	return Completion{
		TaskID: c.TaskID, TaskRevision: c.TaskRevision, CompletedAt: time.UnixMilli(c.CompletedAt).UTC(),
		ScheduledDueAt: nullableTime(c.ScheduledDueAt), Note: c.Note.String, Amount: c.Amount.String,
	}
}

func latestCompletion(ctx context.Context, q *todosqlc.Queries, user, id string) (todosqlc.TodoTaskCompletion, error) {
	rows, err := q.ListCompletions(ctx, todosqlc.ListCompletionsParams{UserID: user, TaskID: id, TaskRevision: math.MaxInt64, Limit: 1})
	if err != nil {
		return todosqlc.TodoTaskCompletion{}, err
	}
	if len(rows) == 0 {
		return todosqlc.TodoTaskCompletion{}, ErrTaskConflict
	}
	return rows[0], nil
}

func removeLatest(ctx context.Context, q *todosqlc.Queries, user string, t *Task, undo bool) error {
	c, err := latestCompletion(ctx, q, user, t.ID)
	if err != nil {
		return err
	}
	if undo {
		if c.TaskRevision != t.Revision || !c.RelativeBefore.Valid {
			return ErrTaskConflict
		}
		var before []reminderSnapshot
		if err := json.Unmarshal([]byte(c.RelativeBefore.String), &before); err != nil {
			return err
		}
		rows, err := q.RelativeReminders(ctx, todosqlc.RelativeRemindersParams{UserID: user, TaskID: toNullString(t.ID)})
		if err != nil {
			return err
		}
		if len(rows) != len(before) {
			return ErrTaskConflict
		}
		for i, r := range rows {
			b := before[i]
			if b.ID != r.ID || b.Revision+1 != r.Revision {
				return ErrTaskConflict
			}
			r.NextFireAt, r.LastFiredAt = toNullTime(b.Next), toNullTime(b.Last)
			if err := saveReminder(ctx, q, r); err != nil {
				return err
			}
		}
		t.DueAt = nullableTime(c.ScheduledDueAt)
	}
	return checkMutation(q.DeleteCompletion(ctx, todosqlc.DeleteCompletionParams{UserID: user, TaskID: t.ID, TaskRevision: c.TaskRevision}))
}

func (m *Module) completions(ctx context.Context, id, cursor string, limit int64) (Page[Completion], error) {
	out := Page[Completion]{Items: []Completion{}}
	user, err := contracts.RequireUserID(ctx)
	if err != nil {
		return out, err
	}
	if _, err := m.queries.GetTask(ctx, todosqlc.GetTaskParams{UserID: user, ID: id}); err != nil {
		return out, err
	}
	rev := int64(math.MaxInt64)
	if cursor != "" {
		rev, err = strconv.ParseInt(cursor, 10, 64)
	}
	if err != nil || rev < 1 || limit < 1 || limit > 100 {
		return out, errors.New("invalid pagination")
	}
	rows, err := m.queries.ListCompletions(ctx, todosqlc.ListCompletionsParams{UserID: user, TaskID: id, TaskRevision: rev, Limit: limit + 1})
	if err != nil {
		return out, err
	}
	if int64(len(rows)) > limit {
		rows = rows[:limit]
		out.NextCursor = strconv.FormatInt(rows[limit-1].TaskRevision, 10)
	}
	for _, c := range rows {
		out.Items = append(out.Items, completionFromRow(c))
	}
	return out, nil
}
