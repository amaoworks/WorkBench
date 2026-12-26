package todo

import (
	"net/http"

	"workbench/internal/contracts"
)

func (m *Module) OpenRoutes() []contracts.OpenRoute {
	return []contracts.OpenRoute{
		{Method: http.MethodGet, Pattern: "/tasks", Scope: "todo:read", Handler: http.HandlerFunc(m.listTasks)},
		{Method: http.MethodGet, Pattern: "/tasks/counts", Scope: "todo:read", Handler: http.HandlerFunc(m.taskCounts)},
		{Method: http.MethodPost, Pattern: "/tasks", Scope: "todo:write", Handler: http.HandlerFunc(m.createTask)},
		{Method: http.MethodGet, Pattern: "/tasks/{id}", Scope: "todo:read", Handler: http.HandlerFunc(m.getTask)},
		{Method: http.MethodPatch, Pattern: "/tasks/{id}", Scope: "todo:write", Handler: http.HandlerFunc(m.updateTask)},
		{Method: http.MethodDelete, Pattern: "/tasks/{id}", Scope: "todo:write", Handler: http.HandlerFunc(m.deleteTask)},
		{Method: http.MethodPost, Pattern: "/tasks/{id}/complete", Scope: "todo:write", Handler: http.HandlerFunc(m.completeHTTP)},
		{Method: http.MethodGet, Pattern: "/tasks/{id}/completions", Scope: "todo:read", Handler: http.HandlerFunc(m.completionsHTTP)},
		{Method: http.MethodPost, Pattern: "/tasks/{id}/undo", Scope: "todo:write", Handler: http.HandlerFunc(m.undoHTTP)},
		{Method: http.MethodPost, Pattern: "/tasks/{id}/pause", Scope: "todo:write", Handler: http.HandlerFunc(m.pauseHTTP(true))},
		{Method: http.MethodPost, Pattern: "/tasks/{id}/resume", Scope: "todo:write", Handler: http.HandlerFunc(m.pauseHTTP(false))},
		{Method: http.MethodGet, Pattern: "/reminders", Scope: "todo:read", Handler: http.HandlerFunc(m.remindersHTTP)},
		{Method: http.MethodPost, Pattern: "/reminders", Scope: "todo:write", Handler: http.HandlerFunc(m.createReminderHTTP)},
		{Method: http.MethodGet, Pattern: "/reminders/{id}", Scope: "todo:read", Handler: http.HandlerFunc(m.reminderHTTP)},
		{Method: http.MethodPut, Pattern: "/reminders/{id}", Scope: "todo:write", Handler: http.HandlerFunc(m.updateReminderHTTP)},
		{Method: http.MethodDelete, Pattern: "/reminders/{id}", Scope: "todo:write", Handler: http.HandlerFunc(m.deleteReminderHTTP)},
		{Method: http.MethodPost, Pattern: "/reminders/{id}/snooze", Scope: "todo:write", Handler: http.HandlerFunc(m.snoozeHTTP)},
	}
}
