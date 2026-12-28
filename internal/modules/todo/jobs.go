package todo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"workbench/internal/contracts"
	"workbench/internal/modules/todo/sqlc"
)

func (m *Module) forActiveUsers(ctx context.Context, run func(context.Context) error) error {
	if m.users == nil {
		return errors.New("todo background jobs require a user directory")
	}
	ids, err := m.users.ActiveUserIDs(ctx)
	if err != nil {
		return err
	}
	var failures []error
	for _, id := range ids {
		if id == "" {
			failures = append(failures, contracts.ErrUnauthenticated)
			continue
		}
		active, err := m.users.IsUserActive(ctx, id)
		if err != nil {
			failures = append(failures, err)
			continue
		}
		if !active {
			continue
		}
		userCtx := contracts.WithPrincipal(ctx, contracts.Principal{UserID: id, Role: contracts.RoleUser})
		if err := run(userCtx); err != nil {
			failures = append(failures, fmt.Errorf("todo user %s: %w", id, err))
		}
	}
	return errors.Join(failures...)
}

func (m *Module) scanDue(ctx context.Context, _ contracts.JobRun) error {
	return m.forActiveUsers(ctx, m.scanDueUser)
}

func (m *Module) scanDueUser(ctx context.Context) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	page := todosqlc.ListDueRemindersParams{
		UserID: userID,
		Cutoff: m.now().UnixMilli(), CursorMs: math.MinInt64,
	}
	for {
		rows, err := m.queries.ListDueReminders(ctx, page)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		for _, candidate := range rows {
			if err := m.notifyDue(ctx, userID, candidate, page.Cutoff); err != nil {
				return err
			}
		}
		last := rows[len(rows)-1]
		page.CursorMs, page.CursorID = last.NextFireAt.Int64, last.ID
	}
}

func (m *Module) notifyDue(ctx context.Context, userID string, candidate todosqlc.ListDueRemindersRow, now int64) error {
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	active, err := m.users.IsUserActiveTx(ctx, tx, userID)
	if err != nil || !active {
		return err
	}
	q := m.queries.WithTx(tx)
	row, err := q.GetReminder(ctx, todosqlc.GetReminderParams{UserID: userID, ID: candidate.ID})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	r := row.TodoReminder
	if row.CompletedAt.Valid || row.PausedAt.Valid || r.Revision != candidate.Revision || r.NextFireAt != candidate.NextFireAt {
		return nil
	}
	firedAt := r.NextFireAt.Int64
	var next sql.NullInt64
	if r.RepeatMinutes.Valid {
		minutes := r.RepeatMinutes.Int64
		if minutes <= 0 || minutes > math.MaxInt64/60000 {
			return errors.New("invalid reminder period")
		}
		cadenceBase := firedAt
		if r.AbsoluteAt.Valid {
			cadenceBase = r.AbsoluteAt.Int64
		} else if r.OffsetMinutes.Valid && row.TaskDueAt.Valid {
			rel, err := relativeFire(nullableTime(row.TaskDueAt), r.OffsetMinutes.Int64)
			if err != nil {
				return err
			}
			if rel.Valid {
				cadenceBase = rel.Int64
			}
		}
		if now < cadenceBase {
			next = sql.NullInt64{Int64: cadenceBase, Valid: true}
		} else {
			period := minutes * 60000
			// Use the remainder to avoid multiplying the number of missed periods.
			delta := period - int64((uint64(now)-uint64(cadenceBase))%uint64(period))
			if now > math.MaxInt64-delta {
				return errors.New("reminder time overflow")
			}
			next = sql.NullInt64{Int64: now + delta, Valid: true}
		}
	}
	n, err := q.FireReminder(ctx, todosqlc.FireReminderParams{UserID: userID, ID: r.ID, Revision: r.Revision, NextFireAt_2: r.NextFireAt, NextFireAt: next, LastFiredAt: sql.NullInt64{Int64: now, Valid: true}})
	if err != nil || n != 1 {
		return err
	}
	content := r.Title.String
	if content == "" {
		content = row.TaskTitle.String
	}
	var actions []contracts.NotificationAction
	if r.TaskID.Valid && r.TaskID.String != "" {
		args, _ := json.Marshal(map[string]any{"taskId": r.TaskID.String, "revision": row.TaskRevision.Int64, "note": nil, "amount": nil})
		actions = append(actions, contracts.NotificationAction{Label: "完成待办", ToolName: "todo.complete_task", Arguments: args})
	}
	args, _ := json.Marshal(map[string]any{"reminderId": r.ID, "revision": r.Revision + 1})
	actions = append(actions, contracts.NotificationAction{Label: "推迟 15 分钟", ToolName: "todo.snooze_reminder", Arguments: args, SnoozeMinutes: 15},
		contracts.NotificationAction{Label: "推迟 1 小时", ToolName: "todo.snooze_reminder", Arguments: args, SnoozeMinutes: 60})
	_, err = m.notifications.CreateTx(ctx, tx, contracts.NewNotification{
		Actions:     actions,
		RecipientID: userID, SourceModule: "todo", Severity: contracts.NotificationWarning,
		Title: "待办提醒", Content: content, ActionLabel: "查看待办", ActionRoute: "/todo",
		External: true, IdempotencyKey: fmt.Sprintf("todo:reminder:%s:%d:%d", r.ID, r.Revision, firedAt),
	})
	if err != nil {
		return err
	}
	return m.events.CommitEvents(tx)
}
