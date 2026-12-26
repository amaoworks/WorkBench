package todo

import (
	"database/sql"
	"errors"
	"time"
	_ "time/tzdata"
	"unicode/utf8"

	"workbench/internal/modules/todo/sqlc"
)

type Recurrence struct {
	Mode      string `json:"mode"`
	Unit      string `json:"unit"`
	Every     int    `json:"every"`
	TimeZone  string `json:"timeZone"`
	AnchorDay *int   `json:"anchorDay,omitempty"`
}

func (t *Task) schedule(rule *Recurrence) error {
	t.anchorAt = nil
	if rule == nil {
		t.Recurrence = nil
		t.PausedAt = nil
		return nil
	}
	r := *rule
	loc, err := time.LoadLocation(r.TimeZone)
	if err != nil || r.TimeZone == "" || r.TimeZone == "Local" || r.Every < 1 || r.Every > 10000 || t.DueAt == nil || t.CompletedAt != nil {
		return errors.New("invalid recurrence, time zone or deadline")
	}
	switch r.Unit {
	case "day", "week", "month", "year":
	default:
		return errors.New("invalid repeat unit")
	}
	switch r.Mode {
	case "fixed":
		t.anchorAt = t.DueAt
		if r.AnchorDay == nil {
			r.AnchorDay = new(t.DueAt.In(loc).Day())
		}
		if *r.AnchorDay < 1 || *r.AnchorDay > 31 {
			return errors.New("invalid anchorDay")
		}
	case "after_completion":
		if r.AnchorDay != nil {
			return errors.New("anchorDay requires fixed recurrence")
		}
	default:
		return errors.New("invalid repeat mode")
	}
	t.Recurrence = &r
	return nil
}

func (t Task) scheduleColumns() (todosqlc.TodoTask, error) {
	if utf8.RuneCountInString(t.Amount) > 40 {
		return todosqlc.TodoTask{}, errors.New("金额不能超过 40 个字符")
	}
	row := todosqlc.TodoTask{Amount: toNullString(t.Amount), PausedAt: toNullTime(t.PausedAt), AnchorAt: toNullTime(t.anchorAt)}
	if r := t.Recurrence; r != nil {
		row.RepeatMode = toNullString(r.Mode)
		row.RepeatUnit = toNullString(r.Unit)
		row.RepeatEvery = sql.NullInt64{Int64: int64(r.Every), Valid: true}
		row.TimeZone = toNullString(r.TimeZone)
		if r.AnchorDay != nil {
			row.AnchorDay = sql.NullInt64{Int64: int64(*r.AnchorDay), Valid: true}
		}
	}
	return row, nil
}

// Resolve both offsets around a transition. The earlier offset selects the
// first occurrence in a fold and carries a missing time forward across a gap.
func wallTime(wall time.Time, loc *time.Location) time.Time {
	_, before := wall.Add(-36 * time.Hour).In(loc).Zone()
	_, after := wall.Add(36 * time.Hour).In(loc).Zone()
	first := wall.Add(-time.Duration(before) * time.Second)
	if before == after {
		return first
	}
	_, actual := first.In(loc).Zone()
	if actual == before {
		return first
	}
	second := wall.Add(-time.Duration(after) * time.Second)
	if _, actual = second.In(loc).Zone(); actual == after {
		return second
	}
	return first
}

func calendarAdd(base time.Time, unit string, n, day int) time.Time {
	y, m, d := base.Date()
	switch unit {
	case "day":
		d += n
	case "week":
		d += 7 * n
	case "month", "year":
		if unit == "year" {
			y += n
		} else {
			m += time.Month(n)
		}
		d = min(day, time.Date(y, m+1, 0, 0, 0, 0, 0, time.UTC).Day())
	}
	return wallTime(time.Date(y, m, d, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), time.UTC), base.Location())
}

func (t Task) nextDue(now time.Time) (time.Time, error) {
	r := t.Recurrence
	loc, err := time.LoadLocation(r.TimeZone)
	if err != nil {
		return time.Time{}, err
	}
	base := now.In(loc)
	var next time.Time
	if r.Mode == "after_completion" {
		next = calendarAdd(base, r.Unit, r.Every, base.Day())
	} else {
		base = t.anchorAt.In(loc)
		if t.DueAt.After(now) {
			now = *t.DueAt
		}
		occurrence := func(i int) time.Time { return calendarAdd(base, r.Unit, i*r.Every, *r.AnchorDay) }
		lo, hi := 0, 1
		for !occurrence(hi).After(now) {
			lo, hi = hi, hi*2
		}
		for hi-lo > 1 {
			mid := (lo + hi) / 2
			if occurrence(mid).After(now) {
				hi = mid
			} else {
				lo = mid
			}
		}
		next = occurrence(hi)
	}
	if next.Year() > 9999 {
		return time.Time{}, errors.New("next deadline exceeds RFC3339 range")
	}
	return next, nil
}
