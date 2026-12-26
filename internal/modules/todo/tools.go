package todo

import (
	"context"

	"encoding/json"
	"errors"
	"math"
	"time"

	"workbench/internal/contracts"
	todosqlc "workbench/internal/modules/todo/sqlc"
)

func (m *Module) createTaskTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in CreateTask
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.Create(ctx, in))
}

func toolResult(value any, err error) (contracts.ToolResult, error) {
	if err != nil {
		return contracts.ToolResult{}, err
	}
	data, err := json.Marshal(value)
	return contracts.ToolResult{Content: data}, err
}

func (m *Module) listTasksTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return contracts.ToolResult{}, err
	}
	var input struct {
		View     string `json:"view"`
		TimeZone string `json:"timeZone"`
		Limit    int64  `json:"limit"`
	}
	if err := json.Unmarshal(call.Arguments, &input); err != nil {
		return contracts.ToolResult{}, err
	}
	view, ok := taskViews[input.View]
	if !ok || input.Limit < 1 || input.Limit > 100 {
		return contracts.ToolResult{}, errors.New("invalid list parameters")
	}
	now := m.now().UTC()
	endToday, endWeek, err := taskTimeBoundaries(now, input.TimeZone)
	if err != nil {
		return contracts.ToolResult{}, err
	}
	rows, err := m.queries.ListTasksPage(ctx, todosqlc.ListTasksPageParams{
		UserID: userID,
		View:   view, NowMs: now.UnixMilli(), EndToday: endToday.UnixMilli(), EndWeek: endWeek.UnixMilli(),
		Due: math.MaxInt64, PageLimit: input.Limit,
	})
	if err != nil {
		return contracts.ToolResult{}, err
	}
	items := make([]Task, 0, len(rows))
	for _, row := range rows {
		items = append(items, taskFromRow(row))
	}
	return toolResult(Page[Task]{Items: items}, nil)
}

func (m *Module) updateTaskTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		TaskID string `json:"taskId"`
		UpdateTask
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	if !cursorID.MatchString(in.TaskID) || in.Completed != nil {
		return contracts.ToolResult{}, errors.New("invalid task update")
	}
	return toolResult(m.update(ctx, in.TaskID, in.UpdateTask))
}

func (m *Module) completeTaskTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		TaskID string `json:"taskId"`
		completeInput
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.complete(ctx, in.TaskID, in.completeInput))
}

func (m *Module) createReminderTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in CreateReminderInput
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.changeReminder(ctx, "", 0, &in, nil))
}

func (m *Module) listRemindersTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		TaskID string `json:"taskId"`
		Scope  string `json:"scope"`
		Cursor string `json:"cursor"`
		Limit  int64  `json:"limit"`
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.reminders(ctx, in.TaskID, in.Scope, in.Cursor, in.Limit))
}

func (m *Module) snoozeReminderTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		ReminderID string    `json:"reminderId"`
		Revision   int64     `json:"revision"`
		Until      time.Time `json:"until"`
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.changeReminder(ctx, in.ReminderID, in.Revision, nil, &in.Until))
}

func (m *Module) setTaskPausedTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		TaskID   string `json:"taskId"`
		Revision int64  `json:"revision"`
		Paused   bool   `json:"paused"`
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.update(ctx, in.TaskID, UpdateTask{Revision: &in.Revision, pause: &in.Paused}))
}

func (m *Module) listCompletionsTool(ctx context.Context, call contracts.ToolCall) (contracts.ToolResult, error) {
	var in struct {
		TaskID string `json:"taskId"`
		Cursor string `json:"cursor"`
		Limit  int64  `json:"limit"`
	}
	if err := json.Unmarshal(call.Arguments, &in); err != nil {
		return contracts.ToolResult{}, err
	}
	return toolResult(m.completions(ctx, in.TaskID, in.Cursor, in.Limit))
}
