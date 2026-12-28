package todo

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"workbench/internal/contracts"
	"workbench/internal/foundation/identity"
	"workbench/internal/modules/todo/sqlc"
)

type Task struct {
	ID          string      `json:"id"`
	Title       string      `json:"title"`
	Description string      `json:"description"`
	DueAt       *time.Time  `json:"dueAt,omitempty"`
	CompletedAt *time.Time  `json:"completedAt,omitempty"`
	Priority    string      `json:"priority"`
	Category    string      `json:"category,omitempty"`
	CreatedAt   time.Time   `json:"createdAt"`
	UpdatedAt   time.Time   `json:"updatedAt"`
	Revision    int64       `json:"revision"`
	Amount      string      `json:"amount,omitempty"`
	Recurrence  *Recurrence `json:"recurrence,omitempty"`
	PausedAt    *time.Time  `json:"pausedAt,omitempty"`
	anchorAt    *time.Time
}

type CreateTask struct {
	Title          string                `json:"title"`
	Description    string                `json:"description"`
	DueAt          *time.Time            `json:"dueAt"`
	Priority       string                `json:"priority"`
	Category       string                `json:"category"`
	IdempotencyKey string                `json:"-"`
	Amount         string                `json:"amount,omitempty"`
	Recurrence     *Recurrence           `json:"recurrence,omitempty"`
	Reminders      []CreateReminderInput `json:"reminders,omitempty"`
}

type UpdateTask struct {
	Title           *string     `json:"title"`
	Description     *string     `json:"description"`
	DueAt           *time.Time  `json:"dueAt"`
	ClearDueAt      bool        `json:"clearDueAt"`
	Completed       *bool       `json:"completed"`
	Priority        *string     `json:"priority"`
	Category        *string     `json:"category"`
	ClearCategory   bool        `json:"clearCategory"`
	Revision        *int64      `json:"revision"`
	Amount          *string     `json:"amount"`
	ClearAmount     bool        `json:"clearAmount"`
	Recurrence      *Recurrence `json:"recurrence"`
	ClearRecurrence bool        `json:"clearRecurrence"`
	pause           *bool
	undo            *int64
	completion      *Completion
}

var (
	ErrIdempotencyConflict = errors.New("idempotency key was already used for a different request")
	ErrTaskConflict        = contracts.ErrRevisionConflict
)

func (m *Module) Create(ctx context.Context, input CreateTask) (Task, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Task{}, err
	}
	requestHash, err := createRequestHash(input)
	if err != nil {
		return Task{}, err
	}
	now := m.now().UTC()
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	queries := m.queries.WithTx(tx)
	if input.IdempotencyKey != "" {
		stored, lookupErr := queries.GetCreateRequest(ctx, todosqlc.GetCreateRequestParams{RequestKey: input.IdempotencyKey, UserID: userID})
		if lookupErr == nil {
			if stored.RequestHash != requestHash {
				return Task{}, ErrIdempotencyConflict
			}
			var task Task
			if err := json.Unmarshal([]byte(stored.ResponseJson), &task); err != nil {
				return Task{}, fmt.Errorf("decode idempotent task response: %w", err)
			}
			return task, nil
		}
		if !errors.Is(lookupErr, sql.ErrNoRows) {
			return Task{}, lookupErr
		}
	}
	id, err := identity.New()
	if err != nil {
		return Task{}, err
	}
	task, err := m.createTaskTx(ctx, tx, id, input, now)
	if err != nil {
		return Task{}, err
	}
	if input.IdempotencyKey != "" {
		response, _ := json.Marshal(task)
		if err := queries.InsertCreateRequest(ctx, todosqlc.InsertCreateRequestParams{
			RequestKey: input.IdempotencyKey, RequestHash: requestHash, ResponseJson: string(response), UserID: userID,
		}); err != nil {
			return Task{}, fmt.Errorf("save idempotent task response: %w", err)
		}
	}
	if err := m.events.CommitEvents(tx); err != nil {
		return Task{}, err
	}
	return task, nil
}

func createRequestHash(input CreateTask) (string, error) {
	input.IdempotencyKey = ""
	payload, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:]), nil
}

func validateTaskContent(title, description string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" || len(title) > 300 {
		return "", errors.New("标题须为 1 至 300 字节")
	}
	if len(description) > 10_000 {
		return "", errors.New("备注不能超过 10000 字节")
	}
	return title, nil
}

func normalizeTaskMetadata(priority, category string) (string, string, error) {
	priority = strings.TrimSpace(priority)
	if priority == "" {
		priority = "none"
	}
	switch priority {
	case "none", "low", "medium", "high":
	default:
		return "", "", errors.New("priority must be none, low, medium, or high")
	}
	category = strings.TrimSpace(category)
	if utf8.RuneCountInString(category) > 40 {
		return "", "", errors.New("分类不能超过 40 个字符")
	}
	return priority, category, nil
}

func (m *Module) createTaskTx(ctx context.Context, tx *sql.Tx, id string, input CreateTask, now time.Time) (Task, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Task{}, err
	}
	title, err := validateTaskContent(input.Title, input.Description)
	if err != nil {
		return Task{}, err
	}
	priority, category, err := normalizeTaskMetadata(input.Priority, input.Category)
	if err != nil {
		return Task{}, err
	}
	var dueAt *time.Time
	if input.DueAt != nil {
		due := input.DueAt.UTC()
		dueAt = &due
	}
	task := Task{
		ID: id, Title: title, Description: input.Description, DueAt: dueAt, Priority: priority, Category: category,
		CreatedAt: now, UpdatedAt: now, Revision: 1, Amount: strings.TrimSpace(input.Amount),
	}
	if err := task.schedule(input.Recurrence); err != nil {
		return Task{}, err
	}
	cols, err := task.scheduleColumns()
	if err != nil {
		return Task{}, err
	}
	q := m.queries.WithTx(tx)
	err = q.CreateTask(ctx, todosqlc.CreateTaskParams{
		RepeatMode: cols.RepeatMode, RepeatUnit: cols.RepeatUnit, RepeatEvery: cols.RepeatEvery,
		TimeZone: cols.TimeZone, AnchorAt: cols.AnchorAt, AnchorDay: cols.AnchorDay,
		PausedAt: cols.PausedAt, Amount: cols.Amount,
		ID: id, Title: title, Description: input.Description,
		DueAt: toNullTime(input.DueAt), Priority: priority, Category: toNullString(category),
		CreatedAt: now.UnixMilli(), UpdatedAt: now.UnixMilli(), UserID: userID,
	})
	if err != nil {
		return Task{}, fmt.Errorf("insert task: %w", err)
	}

	for _, r := range input.Reminders {
		if r.TaskID != "" && r.TaskID != id {
			return Task{}, errors.New("invalid embedded taskId")
		}
		r.TaskID = id
		if _, err := insertReminder(ctx, q, userID, r, task); err != nil {
			return Task{}, err
		}
	}
	if err := m.publishTaskTx(ctx, tx, task, "todo.task.created"); err != nil {
		return Task{}, err
	}
	return task, nil
}

func (m *Module) update(ctx context.Context, id string, input UpdateTask) (Task, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Task{}, err
	}
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	q := m.queries.WithTx(tx)
	row, err := q.GetTask(ctx, todosqlc.GetTaskParams{ID: id, UserID: userID})
	if err != nil {
		return Task{}, err
	}
	task := taskFromRow(row)
	if input.Revision != nil && *input.Revision != task.Revision {
		return Task{}, ErrTaskConflict
	}
	if input.completion != nil && task.CompletedAt != nil {
		latest, err := latestCompletion(ctx, q, userID, id)
		if err != nil {
			return Task{}, err
		}
		*input.completion = completionFromRow(latest)
		return task, nil
	}
	if err := task.applyUpdate(input); err != nil {
		return Task{}, err
	}
	task.UpdatedAt = m.now().UTC().Truncate(time.Millisecond)
	topic := "todo.task.updated"
	if input.pause != nil {
		if task.Recurrence == nil {
			return Task{}, errors.New("task does not recur")
		}
		task.PausedAt = nil
		if *input.pause {
			task.PausedAt = &task.UpdatedAt
		}
	}
	if row.DueAt != toNullTime(task.DueAt) {
		if _, err := resetRelative(ctx, q, userID, task); err != nil {
			return Task{}, err
		}
	}
	if input.undo != nil {
		if task.Recurrence == nil || *input.undo != task.Revision {
			return Task{}, ErrTaskConflict
		}
		if err := removeLatest(ctx, q, userID, &task, true); err != nil {
			return Task{}, err
		}
	}
	switch {
	case input.Completed != nil && *input.Completed && task.CompletedAt == nil:
		if row.PausedAt.Valid {
			return Task{}, errPaused
		}
		if (row.RepeatMode.Valid || task.Recurrence != nil) && input.Revision == nil {
			return Task{}, errors.New("revision required")
		}
		if err := recordCompletion(ctx, q, userID, &task, input.completion); err != nil {
			return Task{}, err
		}
		topic = "todo.task.completed"
	case input.Completed != nil && !*input.Completed && task.CompletedAt != nil:
		if err := removeLatest(ctx, q, userID, &task, false); err != nil {
			return Task{}, err
		}
		task.CompletedAt = nil
	}
	task, err = m.updateTaskTx(ctx, tx, task, topic)
	if err != nil {
		return Task{}, err
	}
	if err := m.events.CommitEvents(tx); err != nil {
		return Task{}, err
	}
	return task, nil
}

func (task *Task) applyUpdate(input UpdateTask) error {
	originalDue := toNullTime(task.DueAt)
	if input.Title != nil {
		task.Title = *input.Title
	}
	if input.Description != nil {
		task.Description = *input.Description
	}
	if input.ClearDueAt {
		task.DueAt = nil
	} else if input.DueAt != nil {
		due := input.DueAt.UTC()
		task.DueAt = &due
	}
	if input.Priority != nil {
		task.Priority = *input.Priority
	}
	if input.ClearCategory {
		task.Category = ""
	} else if input.Category != nil {
		task.Category = *input.Category
	}
	if input.ClearDueAt && input.DueAt != nil || input.ClearRecurrence && input.Recurrence != nil || input.ClearAmount && input.Amount != nil {
		return errors.New("conflicting update fields")
	}
	if input.ClearAmount {
		task.Amount = ""
	} else if input.Amount != nil {
		task.Amount = strings.TrimSpace(*input.Amount)
	}
	changed := originalDue != toNullTime(task.DueAt)
	if input.ClearRecurrence || input.Recurrence != nil {
		if err := task.schedule(input.Recurrence); err != nil {
			return err
		}
	} else if changed && task.Recurrence != nil {
		rule := *task.Recurrence
		rule.AnchorDay = nil
		if err := task.schedule(&rule); err != nil {
			return err
		}
	}
	return nil
}

func (m *Module) updateTaskTx(ctx context.Context, tx *sql.Tx, task Task, topic string) (Task, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return Task{}, err
	}
	title, err := validateTaskContent(task.Title, task.Description)
	if err != nil {
		return Task{}, err
	}
	task.Title = title
	task.Priority, task.Category, err = normalizeTaskMetadata(task.Priority, task.Category)
	if err != nil {
		return Task{}, err
	}
	cols, err := task.scheduleColumns()
	if err != nil {
		return Task{}, err
	}
	expectedRevision := task.Revision
	rows, err := m.queries.WithTx(tx).UpdateTask(ctx, todosqlc.UpdateTaskParams{
		RepeatMode: cols.RepeatMode, RepeatUnit: cols.RepeatUnit, RepeatEvery: cols.RepeatEvery,
		TimeZone: cols.TimeZone, AnchorAt: cols.AnchorAt, AnchorDay: cols.AnchorDay,
		PausedAt: cols.PausedAt, Amount: cols.Amount,
		Title: task.Title, Description: task.Description, DueAt: toNullTime(task.DueAt),
		CompletedAt: toNullTime(task.CompletedAt), Priority: task.Priority, Category: toNullString(task.Category),
		UpdatedAt: task.UpdatedAt.UnixMilli(), ID: task.ID, Revision: expectedRevision, UserID: userID,
	})
	if err != nil {
		return Task{}, err
	}
	if rows != 1 {
		return Task{}, ErrTaskConflict
	}
	task.Revision = expectedRevision + 1
	if err := m.publishTaskTx(ctx, tx, task, topic); err != nil {
		return Task{}, err
	}
	return task, nil
}

func (m *Module) publishTaskTx(ctx context.Context, tx *sql.Tx, task Task, topic string) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	data := map[string]string{"taskId": task.ID}
	if topic == "todo.task.created" {
		data["title"] = task.Title
	}
	payload, _ := json.Marshal(data)
	_, err = m.events.PublishTx(ctx, tx, contracts.NewEvent{
		UserID: userID, Topic: topic, SchemaVersion: 1, SourceModule: "todo", AggregateID: task.ID, Payload: payload,
	})
	return err
}

func taskFromRow(row todosqlc.TodoTask) Task {
	var rule *Recurrence
	if row.RepeatMode.Valid {
		rule = &Recurrence{Mode: row.RepeatMode.String, Unit: row.RepeatUnit.String, Every: int(row.RepeatEvery.Int64), TimeZone: row.TimeZone.String}
		if row.AnchorDay.Valid {
			rule.AnchorDay = new(int(row.AnchorDay.Int64))
		}
	}
	return Task{
		Recurrence: rule, anchorAt: nullableTime(row.AnchorAt), PausedAt: nullableTime(row.PausedAt), Amount: row.Amount.String,
		ID: row.ID, Title: row.Title, Description: row.Description,
		DueAt: nullableTime(row.DueAt), CompletedAt: nullableTime(row.CompletedAt),
		Priority: row.Priority, Category: nullableString(row.Category),
		CreatedAt: time.UnixMilli(row.CreatedAt).UTC(), UpdatedAt: time.UnixMilli(row.UpdatedAt).UTC(),
		Revision: row.Revision,
	}
}

func nullableString(value sql.NullString) string {
	if !value.Valid {
		return ""
	}
	return value.String
}

func toNullString(value string) sql.NullString {
	return sql.NullString{String: value, Valid: value != ""}
}

func nullableTime(value sql.NullInt64) *time.Time {
	if !value.Valid {
		return nil
	}
	result := time.UnixMilli(value.Int64).UTC()
	return &result
}

func toNullTime(value *time.Time) sql.NullInt64 {
	if value == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: value.UTC().UnixMilli(), Valid: true}
}
