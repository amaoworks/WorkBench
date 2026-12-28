package todo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
	todosqlc "workbench/internal/modules/todo/sqlc"
)

func (m *Module) createTask(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	keys := r.Header.Values("Idempotency-Key")
	if len(keys) > 1 || (len(keys) == 1 && !validIdempotencyKey(keys[0])) {
		httpapi.Error(w, http.StatusBadRequest, "invalid_idempotency_key", "invalid Idempotency-Key")
		return
	}
	var input CreateTask
	if err := httpapi.Decode(w, r, &input, 16*1024); err != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "invalid task")
		return
	}
	if len(keys) == 1 {
		input.IdempotencyKey = keys[0]
	}
	task, err := m.Create(r.Context(), input)
	if errors.Is(err, ErrIdempotencyConflict) {
		httpapi.Error(w, http.StatusConflict, "idempotency_conflict", err.Error())
		return
	}
	if err != nil {
		httpapi.Error(w, http.StatusBadRequest, "todo_create_failed", err.Error())
		return
	}
	httpapi.Write(w, http.StatusCreated, task)
}

func requireHTTPUser(w http.ResponseWriter, r *http.Request) (string, bool) {
	id, err := contracts.RequireUserID(r.Context())
	if err != nil {
		httpapi.Error(w, http.StatusUnauthorized, "unauthenticated", "请先登录")
		return "", false
	}
	return id, true
}

func validIdempotencyKey(value string) bool {
	if len(value) < 1 || len(value) > 128 {
		return false
	}
	for index := range len(value) {
		if value[index] < 0x20 || value[index] > 0x7e {
			return false
		}
	}
	return true
}

func (m *Module) getTask(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireHTTPUser(w, r)
	if !ok {
		return
	}
	row, err := m.queries.GetTask(r.Context(), todosqlc.GetTaskParams{ID: r.PathValue("id"), UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		httpapi.Error(w, http.StatusNotFound, "todo_not_found", "待办已不存在")
		return
	}
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "todo_read_failed", "读取待办失败")
		return
	}
	httpapi.Write(w, http.StatusOK, taskFromRow(row))
}

func (m *Module) updateTask(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	var input UpdateTask
	if id == "" || httpapi.Decode(w, r, &input, 16*1024) != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "invalid task update")
		return
	}
	task, err := m.update(r.Context(), id, input)
	writeResult(w, 200, task, err)
}

func writeResult(w http.ResponseWriter, status int, result any, err error) {
	switch {
	case err == nil:
		httpapi.Write(w, status, result)
	case errors.Is(err, errPaused):
		httpapi.Error(w, 409, "task_paused", err.Error())
	case errors.Is(err, ErrTaskConflict):
		httpapi.Error(w, 409, "todo_conflict", "数据已被修改")
	case errors.Is(err, sql.ErrNoRows):
		httpapi.Error(w, 404, "todo_not_found", "记录已不存在")
	default:
		httpapi.Error(w, 400, "invalid_request", err.Error())
	}
}

func (m *Module) deleteTask(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	revision, err := strconv.ParseInt(r.URL.Query().Get("revision"), 10, 64)
	if err != nil || revision < 1 {
		httpapi.Error(w, http.StatusBadRequest, "invalid_revision", "请刷新后重新核对待办版本")
		return
	}
	err = m.delete(r.Context(), r.PathValue("id"), revision)
	if errors.Is(err, ErrTaskConflict) {
		httpapi.Error(w, http.StatusConflict, "todo_conflict", "待办已在其他设备更新，请重新核对后删除")
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		httpapi.Error(w, http.StatusNotFound, "todo_not_found", "待办已不存在")
		return
	}
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "todo_delete_failed", "删除待办失败")
		return
	}
	httpapi.Write(w, http.StatusNoContent, nil)
}

func (m *Module) delete(ctx context.Context, id string, revision int64) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := m.queries.WithTx(tx)
	rows, err := q.DeleteTask(ctx, todosqlc.DeleteTaskParams{ID: id, UserID: userID, Revision: revision})
	if err != nil {
		return err
	}
	if rows == 0 {
		if _, err := q.GetTask(ctx, todosqlc.GetTaskParams{ID: id, UserID: userID}); err != nil {
			return err
		}
		return ErrTaskConflict
	}
	payload, _ := json.Marshal(map[string]string{"taskId": id})
	if _, err := m.events.PublishTx(ctx, tx, contracts.NewEvent{
		UserID: userID, Topic: "todo.task.deleted", SchemaVersion: 1, SourceModule: "todo", AggregateID: id, Payload: payload,
	}); err != nil {
		return err
	}
	return m.events.CommitEvents(tx)
}

func (m *Module) summary(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireHTTPUser(w, r)
	if !ok {
		return
	}
	result, err := m.queries.TodoSummary(r.Context(), todosqlc.TodoSummaryParams{DueAt: sql.NullInt64{Int64: m.now().UTC().UnixMilli(), Valid: true}, UserID: userID})
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "todo_summary_failed", "could not load summary")
		return
	}
	httpapi.Write(w, http.StatusOK, map[string]int64{"open": result.Open, "overdue": result.Overdue, "completed": result.Completed})
}

func decodeInput(w http.ResponseWriter, r *http.Request, in any) bool {
	if _, ok := requireHTTPUser(w, r); !ok {
		return false
	}
	if httpapi.Decode(w, r, in, 16<<10) != nil {
		httpapi.Error(w, 400, "invalid_request", "请求格式无效")
		return false
	}
	return true
}

func (m *Module) completeHTTP(w http.ResponseWriter, r *http.Request) {
	var in completeInput
	if !decodeInput(w, r, &in) {
		return
	}
	out, err := m.complete(r.Context(), r.PathValue("id"), in)
	writeResult(w, 200, out, err)
}

func (m *Module) undoHTTP(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision           int64 `json:"revision"`
		CompletionRevision int64 `json:"completionRevision"`
	}
	if !decodeInput(w, r, &in) {
		return
	}
	if in.Revision < 1 || in.CompletionRevision < 1 {
		httpapi.Error(w, 400, "invalid_revision", "缺少版本号")
		return
	}
	out, err := m.update(r.Context(), r.PathValue("id"), UpdateTask{Revision: &in.Revision, undo: &in.CompletionRevision})
	writeResult(w, 200, out, err)
}

func (m *Module) pauseHTTP(paused bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Revision int64 `json:"revision"`
		}
		if !decodeInput(w, r, &in) {
			return
		}
		if in.Revision < 1 {
			httpapi.Error(w, 400, "invalid_revision", "缺少版本号")
			return
		}
		out, err := m.update(r.Context(), r.PathValue("id"), UpdateTask{Revision: &in.Revision, pause: &paused})
		writeResult(w, 200, out, err)
	}
}

func pageLimit(r *http.Request) int64 {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 50
	}
	limit, _ := strconv.ParseInt(raw, 10, 64)
	return limit
}

func (m *Module) completionsHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	out, err := m.completions(r.Context(), r.PathValue("id"), r.URL.Query().Get("cursor"), pageLimit(r))
	writeResult(w, 200, out, err)
}

func (m *Module) remindersHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	q := r.URL.Query()
	out, err := m.reminders(r.Context(), q.Get("taskId"), q.Get("scope"), q.Get("cursor"), pageLimit(r))
	writeResult(w, 200, out, err)
}

func (m *Module) reminderHTTP(w http.ResponseWriter, r *http.Request) {
	user, ok := requireHTTPUser(w, r)
	if !ok {
		return
	}
	row, err := m.queries.GetReminder(r.Context(), todosqlc.GetReminderParams{UserID: user, ID: r.PathValue("id")})
	writeResult(w, 200, reminderFromRow(row.TodoReminder, row.TaskTitle.String), err)
}

func (m *Module) createReminderHTTP(w http.ResponseWriter, r *http.Request) {
	var in CreateReminderInput
	if !decodeInput(w, r, &in) {
		return
	}
	out, err := m.changeReminder(r.Context(), "", 0, &in, nil)
	writeResult(w, 201, out, err)
}

func (m *Module) updateReminderHTTP(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CreateReminderInput
		Revision int64 `json:"revision"`
	}
	if !decodeInput(w, r, &in) {
		return
	}
	out, err := m.changeReminder(r.Context(), r.PathValue("id"), in.Revision, &in.CreateReminderInput, nil)
	writeResult(w, 200, out, err)
}

func (m *Module) snoozeHTTP(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision int64     `json:"revision"`
		Until    time.Time `json:"until"`
	}
	if !decodeInput(w, r, &in) {
		return
	}
	out, err := m.changeReminder(r.Context(), r.PathValue("id"), in.Revision, nil, &in.Until)
	writeResult(w, 200, out, err)
}

func (m *Module) deleteReminderHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	rev, _ := strconv.ParseInt(r.URL.Query().Get("revision"), 10, 64)
	_, err := m.changeReminder(r.Context(), r.PathValue("id"), rev, nil, nil)
	writeResult(w, 204, nil, err)
}
