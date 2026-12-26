package todo

import (
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/modules/todo/sqlc"
)

//go:embed migrations/*.sql migrations-postgres/*.sql
var migrations embed.FS

type Module struct {
	db            *sql.DB
	events        contracts.EventPublisher
	notifications contracts.NotificationService
	queries       *todosqlc.Queries
	now           func() time.Time
	users         contracts.UserDirectory
}

func New(db *sql.DB, events contracts.EventPublisher, notifications contracts.NotificationService, dirs ...contracts.UserDirectory) (*Module, error) {
	if db == nil || events == nil || notifications == nil {
		return nil, errors.New("database, events, and notifications are required")
	}
	var users contracts.UserDirectory
	if len(dirs) > 0 {
		users = dirs[0]
	}
	return &Module{db: db, events: events, notifications: notifications, queries: todosqlc.New(db), now: time.Now, users: users}, nil
}

func (m *Module) Manifest() contracts.ModuleManifest {
	return contracts.ModuleManifest{
		ID: "todo", Name: "待办", Version: "0.1.0", ContractVersion: 1, Icon: "check-square",
		Navigation: []contracts.NavigationItem{{Label: "待办", Route: "/todo", PageKey: "todo.list", Order: 10}},
	}
}

func (m *Module) Migrations() contracts.MigrationSet {
	return contracts.MigrationSet{FS: migrations, Dir: "migrations", PostgresDir: "migrations-postgres"}
}

func (m *Module) Register(r contracts.ModuleRegistrar) error {
	registrations := []error{
		r.Handle(http.MethodGet, "/api/modules/todo/tasks", http.HandlerFunc(m.listTasks)),
		r.Handle(http.MethodGet, "/api/modules/todo/tasks/counts", http.HandlerFunc(m.taskCounts)),
		r.Handle(http.MethodPost, "/api/modules/todo/tasks", http.HandlerFunc(m.createTask)),
		r.Handle(http.MethodGet, "/api/modules/todo/tasks/{id}", http.HandlerFunc(m.getTask)),
		r.Handle(http.MethodPatch, "/api/modules/todo/tasks/{id}", http.HandlerFunc(m.updateTask)),
		r.Handle(http.MethodDelete, "/api/modules/todo/tasks/{id}", http.HandlerFunc(m.deleteTask)),
		r.Handle(http.MethodGet, "/api/modules/todo/widget/summary", http.HandlerFunc(m.summary)),
		r.Handle(http.MethodGet, "/api/modules/todo/widget/today", http.HandlerFunc(m.agendaHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/wallos/import", http.HandlerFunc(m.importHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/tasks/{id}/complete", http.HandlerFunc(m.completeHTTP)),
		r.Handle(http.MethodGet, "/api/modules/todo/tasks/{id}/completions", http.HandlerFunc(m.completionsHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/tasks/{id}/undo", http.HandlerFunc(m.undoHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/tasks/{id}/pause", http.HandlerFunc(m.pauseHTTP(true))),
		r.Handle(http.MethodPost, "/api/modules/todo/tasks/{id}/resume", http.HandlerFunc(m.pauseHTTP(false))),
		r.Handle(http.MethodGet, "/api/modules/todo/reminders", http.HandlerFunc(m.remindersHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/reminders", http.HandlerFunc(m.createReminderHTTP)),
		r.Handle(http.MethodGet, "/api/modules/todo/reminders/{id}", http.HandlerFunc(m.reminderHTTP)),
		r.Handle(http.MethodPut, "/api/modules/todo/reminders/{id}", http.HandlerFunc(m.updateReminderHTTP)),
		r.Handle(http.MethodDelete, "/api/modules/todo/reminders/{id}", http.HandlerFunc(m.deleteReminderHTTP)),
		r.Handle(http.MethodPost, "/api/modules/todo/reminders/{id}/snooze", http.HandlerFunc(m.snoozeHTTP)),
		r.Widget(contracts.WidgetDefinition{
			ID: "todo.today", Module: "todo", SchemaVersion: 1, Title: "今天要处理", WidgetKind: "todo.today",
			DataRoute: "/api/modules/todo/widget/today", Size: contracts.WidgetMedium, Order: 20,
		}),
		r.Job(contracts.JobDefinition{
			ID: "todo.scan_due", Module: "todo",
			Schedule: contracts.ScheduleSpec{Kind: contracts.ScheduleInterval, Interval: time.Minute},
			TimeZone: "UTC", Timeout: 30 * time.Second,
			OverlapPolicy: contracts.OverlapSkip, MisfirePolicy: contracts.MisfireRunOnce,
			Retry:   contracts.RetryPolicy{MaxAttempts: 3, InitialWait: time.Second, MaxWait: 30 * time.Second},
			Handler: m.scanDue,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.create_task", Module: "todo", SchemaVersion: 1, Description: "创建待办，可设置重复规则和提醒",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"title":{"type":"string"},"description":{"type":["string","null"]},"dueAt":{"type":["string","null"],"format":"date-time"},"priority":{"type":["string","null"],"enum":["none","low","medium","high",null]},"category":{"type":["string","null"],"maxLength":40},"amount":{"type":["string","null"],"maxLength":40},"recurrence":` + recurrenceSchema + `,"reminders":{"type":["array","null"],"items":` + embeddedReminderSchema + `}},"required":["title","description","dueAt","priority","category","amount","recurrence","reminders"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.createTaskTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.list_tasks", Module: "todo", SchemaVersion: 1, Description: "查询待办任务",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"view":{"type":"string","enum":["all","today","week","later","done","overdue","recurring","paused"]},"timeZone":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["view","timeZone","limit"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskReadOnly, Handler: m.listTasksTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.update_task", Module: "todo", SchemaVersion: 1, Description: "按任务 ID 修改待办",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":"string","pattern":"^[a-f0-9]{32}$"},"title":{"type":["string","null"]},"description":{"type":["string","null"]},"dueAt":{"type":["string","null"],"format":"date-time"},"priority":{"type":["string","null"],"enum":["none","low","medium","high",null]},"category":{"type":["string","null"],"maxLength":40},"amount":{"type":["string","null"],"maxLength":40},"recurrence":` + recurrenceSchema + `,"revision":{"type":["integer","null"]},"clearDueAt":{"type":"boolean"},"clearRecurrence":{"type":"boolean"},"clearAmount":{"type":"boolean"},"clearCategory":{"type":"boolean"}},"required":["taskId","title","description","dueAt","priority","category","amount","recurrence","revision","clearDueAt","clearRecurrence","clearAmount","clearCategory"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.updateTaskTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.complete_task", Module: "todo", SchemaVersion: 1, Description: "完成待办，重复任务需提供当前版本号",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":"string","pattern":"^[a-f0-9]{32}$"},"revision":{"type":["integer","null"]},"note":{"type":["string","null"]},"amount":{"type":["string","null"],"maxLength":40}},"required":["taskId","revision","note","amount"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.completeTaskTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.create_reminder", Module: "todo", SchemaVersion: 1, Description: "创建独立提醒或待办提醒",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":["string","null"]},"title":{"type":["string","null"]},"kind":{"type":"string","enum":["absolute","relative"]},"at":{"type":["string","null"],"format":"date-time"},"offsetMinutes":{"type":["integer","null"],"maximum":0},"repeatMinutes":{"type":["integer","null"],"minimum":1,"maximum":5256000}},"required":["taskId","title","kind","at","offsetMinutes","repeatMinutes"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.createReminderTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.list_reminders", Module: "todo", SchemaVersion: 1, Description: "查询提醒",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":["string","null"]},"scope":{"type":"string","enum":["all","standalone","pending"]},"cursor":{"type":["string","null"]},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["taskId","scope","cursor","limit"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskReadOnly, Handler: m.listRemindersTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.snooze_reminder", Module: "todo", SchemaVersion: 1, Description: "推迟提醒",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"reminderId":{"type":"string","pattern":"^[a-f0-9]{32}$"},"revision":{"type":"integer","minimum":1},"until":{"type":"string","format":"date-time"}},"required":["reminderId","revision","until"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.snoozeReminderTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.set_task_paused", Module: "todo", SchemaVersion: 1, Description: "暂停或恢复重复待办",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":"string","pattern":"^[a-f0-9]{32}$"},"revision":{"type":"integer","minimum":1},"paused":{"type":"boolean"}},"required":["taskId","revision","paused"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskLowWrite, Handler: m.setTaskPausedTool,
		}),
		r.Tool(contracts.AITool{
			Name: "todo.list_completions", Module: "todo", SchemaVersion: 1, Description: "查询待办完成记录",
			ParametersSchema: json.RawMessage(`{"type":"object","properties":{"taskId":{"type":"string","pattern":"^[a-f0-9]{32}$"},"cursor":{"type":["string","null"]},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["taskId","cursor","limit"],"additionalProperties":false}`),
			Risk:             contracts.ToolRiskReadOnly, Handler: m.listCompletionsTool,
		}),
	}
	return errors.Join(registrations...)
}

const recurrenceSchema = `{"type":["object","null"],"properties":{"mode":{"type":"string","enum":["fixed","after_completion"]},"unit":{"type":"string","enum":["day","week","month","year"]},"every":{"type":"integer","minimum":1,"maximum":10000},"timeZone":{"type":"string"},"anchorDay":{"type":["integer","null"],"minimum":1,"maximum":31}},"required":["mode","unit","every","timeZone","anchorDay"],"additionalProperties":false}`
const embeddedReminderSchema = `{"type":"object","properties":{"title":{"type":["string","null"]},"kind":{"type":"string","enum":["absolute","relative"]},"at":{"type":["string","null"],"format":"date-time"},"offsetMinutes":{"type":["integer","null"],"maximum":0},"repeatMinutes":{"type":["integer","null"],"minimum":1,"maximum":5256000}},"required":["title","kind","at","offsetMinutes","repeatMinutes"],"additionalProperties":false}`
