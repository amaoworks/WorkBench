package notifications

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

func insertActions(ctx context.Context, q *db.Queries, in contracts.NewNotification, id string, now time.Time) error {
	if len(in.Actions) > 3 {
		return errors.New("too many notification actions")
	}
	expiry := now.Add(time.Hour).UnixMilli()
	if in.ExpiresAt != nil {
		expiry = min(expiry, in.ExpiresAt.UnixMilli())
	}
	for i, a := range in.Actions {
		valid := a.ToolName == "todo.complete_task" && a.SnoozeMinutes == 0 || a.ToolName == "todo.snooze_reminder" && (a.SnoozeMinutes == 15 || a.SnoozeMinutes == 60)
		var args map[string]json.RawMessage
		if !valid || in.SourceModule != "todo" || strings.TrimSpace(a.Label) == "" || json.Unmarshal(a.Arguments, &args) != nil || len(args) == 0 {
			return errors.New("invalid notification action")
		}
		var key [16]byte
		rand.Read(key[:])
		if err := q.InsertAction(ctx, db.InsertActionParams{UserID: in.RecipientID, NotificationID: id, Position: int64(i + 1), Token: base64.RawURLEncoding.EncodeToString(key[:]), Label: a.Label, ToolName: a.ToolName, ArgumentsJson: string(a.Arguments), SnoozeMinutes: a.SnoozeMinutes, ExpiresAt: expiry}); err != nil {
			return err
		}
	}
	return nil
}

const denied = "无法执行此操作"
const uncertain = "操作结果未确认，请查看最新状态"

func (c *Channels) execute(ctx context.Context, p db.ResolvePeerParams, token string) string {
	clicked := c.now().UTC()
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return denied
	}
	defer tx.Rollback()
	q := db.New(tx)
	b, err := c.resolve(ctx, tx, p)
	if err != nil {
		return denied
	}
	a, err := q.DeliveredAction(ctx, db.DeliveredActionParams{UserID: b.UserID, Token: token, Channel: b.Channel, Activation: b.ActivatedAt})
	if errors.Is(err, sql.ErrNoRows) {
		return "操作已过期"
	}
	if err != nil {
		return denied
	}
	if a.UsedAt.Valid {
		return "该提醒已处理"
	}
	if a.ExpiresAt <= clicked.UnixMilli() {
		return "操作已过期"
	}
	if !c.allowed("todo") {
		return "业务已停用"
	}
	enabled := false
	for _, t := range c.runtime.AvailableTools() {
		if t.Module == "todo" && t.Name == a.ToolName {
			enabled = true
			break
		}
	}
	if !enabled {
		return denied
	}
	args := json.RawMessage(a.ArgumentsJson)
	success := "待办已完成"
	if a.SnoozeMinutes > 0 {
		var fields map[string]json.RawMessage
		if json.Unmarshal(args, &fields) != nil || fields == nil {
			return denied
		}
		until := clicked.Add(time.Duration(a.SnoozeMinutes) * time.Minute)
		fields["until"], _ = json.Marshal(until)
		args, _ = json.Marshal(fields)
		success = "已推迟至 " + until.Local().Format("15:04")
	}
	n, err := q.ClaimActionSet(ctx, db.ClaimActionSetParams{UserID: b.UserID, NotificationID: a.NotificationID, UsedAt: sql.NullInt64{Int64: clicked.UnixMilli(), Valid: true}, ExpiresAt: clicked.UnixMilli()})
	if err != nil {
		return denied
	}
	if n == 0 {
		return "该提醒已处理"
	}
	if tx.Commit() != nil {
		return uncertain
	}
	ctx = contracts.WithPrincipal(ctx, contracts.Principal{UserID: b.UserID, Role: contracts.RoleUser})
	_, err = c.runtime.Execute(ctx, contracts.ToolCall{ID: a.NotificationID, Name: a.ToolName, Arguments: args, IdempotencyKey: fmt.Sprintf("notification:%s:%d", a.NotificationID, a.Position)})
	switch {
	case err == nil:
		return success
	case errors.Is(err, contracts.ErrRevisionConflict):
		return "内容已更新，请查看最新状态"
	case errors.Is(err, sql.ErrNoRows):
		return denied
	default:
		return uncertain
	}
}
