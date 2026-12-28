package todo

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
	"workbench/internal/foundation/identity"
	"workbench/internal/modules/todo/sqlc"
)

type wallosImport struct {
	BaseURL       string            `json:"baseUrl"`
	TimeZone      string            `json:"timeZone"`
	DueHour       *int              `json:"dueHour"`
	OffsetMinutes *int64            `json:"offsetMinutes"`
	Subscriptions []json.RawMessage `json:"subscriptions"`
}

type wallosSubscription struct {
	ID           json.RawMessage `json:"id"`
	Name         string          `json:"name"`
	NextPayment  string          `json:"next_payment"`
	Inactive     json.RawMessage `json:"inactive"`
	Amount       string          `json:"amount"`
	Price        json.Number     `json:"price"`
	CurrencyCode string          `json:"currency_code"`
	Currency     string          `json:"currency"`
	Cycle        json.Number     `json:"cycle"`
	Frequency    json.Number     `json:"frequency"`
	Category     string          `json:"category_name"`
	Method       string          `json:"payment_method_name"`
	Notes        string          `json:"notes"`
	Recurrence   *Recurrence     `json:"recurrence"`
}

type importResult struct {
	Created int `json:"created"`
	Skipped int `json:"skipped"`
}

func (m *Module) importHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireHTTPUser(w, r); !ok {
		return
	}
	var in wallosImport
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
		httpapi.Error(w, 400, "invalid_request", "导入文件无效")
		return
	}
	out, err := m.importWallos(r.Context(), in)
	writeResult(w, 200, out, err)
}

func (m *Module) importWallos(ctx context.Context, in wallosImport) (importResult, error) {
	var out importResult
	user, err := contracts.RequireUserID(ctx)
	if err != nil {
		return out, err
	}
	loc, err := time.LoadLocation(in.TimeZone)
	if err != nil || in.TimeZone == "" || in.TimeZone == "Local" || in.DueHour == nil || *in.DueHour < 0 || *in.DueHour > 23 || in.Subscriptions == nil || len(in.Subscriptions) > 2000 || (in.OffsetMinutes != nil && *in.OffsetMinutes > 0) {
		return out, errors.New("invalid import parameters")
	}
	source := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.TrimRight(strings.TrimSpace(in.BaseURL), "/"))))
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	q := m.queries.WithTx(tx)
	now := m.now().UTC()
	for _, rawSub := range in.Subscriptions {
		var sub wallosSubscription
		if err := json.Unmarshal(rawSub, &sub); err != nil {
			return out, errors.New("invalid subscription entry")
		}
		switch strings.Trim(string(sub.Inactive), "\"") {
		case "true", "1":
			out.Skipped++
			continue
		case "", "null", "false", "0":
		default:
			return out, errors.New("invalid inactive flag")
		}
		var sid string
		if json.Unmarshal(sub.ID, &sid) != nil {
			var n json.Number
			if json.Unmarshal(sub.ID, &n) != nil {
				return out, errors.New("invalid subscription id")
			}
			sid = n.String()
		}
		sid = strings.TrimSpace(sid)
		date, err := time.Parse(time.DateOnly, sub.NextPayment)
		if err != nil || sid == "" {
			return out, errors.New("invalid subscription id or payment date")
		}
		id, err := identity.New()
		if err != nil {
			return out, err
		}
		n, err := q.ClaimWallosOccurrence(ctx, todosqlc.ClaimWallosOccurrenceParams{UserID: user, TaskID: id, Source: source, SubscriptionID: sid, PaymentDate: sub.NextPayment})
		if err != nil {
			return out, err
		}
		if n == 0 {
			out.Skipped++
			continue
		}
		due := wallTime(date.Add(time.Duration(*in.DueHour)*time.Hour), loc)
		task := CreateTask{
			Title: sub.Name, Description: strings.TrimSpace(sub.Notes), Category: "renewal",
			Amount: strings.TrimSpace(sub.Amount), DueAt: &due, Recurrence: sub.Recurrence,
		}
		if task.Recurrence != nil {
			rule := *task.Recurrence
			if rule.TimeZone == "" {
				rule.TimeZone = in.TimeZone
			}
			task.Recurrence = &rule
		}
		if task.Recurrence == nil && sub.Cycle != "" {
			cycle, err := sub.Cycle.Int64()
			if err != nil || cycle < 1 || cycle > 4 {
				return out, errors.New("invalid cycle")
			}
			every := int64(1)
			if sub.Frequency != "" {
				every, err = sub.Frequency.Int64()
				if err != nil || every < 1 || every > 10000 {
					return out, errors.New("invalid frequency")
				}
			}
			task.Recurrence = &Recurrence{Mode: "fixed", Unit: []string{"day", "week", "month", "year"}[cycle-1], Every: int(every), TimeZone: in.TimeZone}
		}
		if task.Amount == "" && sub.Price != "" {
			currency := strings.TrimSpace(sub.CurrencyCode)
			if currency == "" {
				currency = strings.TrimSpace(sub.Currency)
			}
			task.Amount = strings.TrimSpace(sub.Price.String() + " " + currency)
		}
		if sub.Category != "" {
			task.Description += "\n分类: " + sub.Category
		}
		if sub.Method != "" {
			task.Description += "\n支付方式: " + sub.Method
		}
		task.Description = strings.TrimSpace(task.Description)
		if in.OffsetMinutes != nil {
			task.Reminders = []CreateReminderInput{{Kind: "relative", OffsetMinutes: in.OffsetMinutes}}
		}
		if _, err := m.createTaskTx(ctx, tx, id, task, now); err != nil {
			return out, err
		}
		out.Created++
	}
	return out, m.events.CommitEvents(tx)
}
