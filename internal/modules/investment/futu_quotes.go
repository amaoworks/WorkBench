package investment

import (
	"context"
	"net/http"
	"time"
	_ "time/tzdata"
)

var nyZone = mustNY()

func mustNY() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}

func isOvernightET(t time.Time) bool {
	h := t.In(nyZone).Hour()
	return h >= 20 || h < 4
}

var futuPeriods = map[string]struct {
	kind    int
	stream  string
	minutes int
}{
	"1": {1, "1m", 1}, "5": {6, "5m", 5}, "15": {7, "15m", 15}, "30": {8, "30m", 30},
	"1D": {2, "1D", 0}, "1W": {3, "1W", 0}, "1M": {4, "1M", 0},
}

type futuBar struct {
	Time   int64   `json:"time"`
	Open   float64 `json:"open"`
	High   float64 `json:"high"`
	Low    float64 `json:"low"`
	Close  float64 `json:"close"`
	Volume float64 `json:"volume"`
}

type futuOvernightQuote struct {
	Symbol      string   `json:"symbol"`
	Description string   `json:"description,omitempty"`
	Price       float64  `json:"lp"`
	High        *float64 `json:"high,omitempty"`
	Low         *float64 `json:"low,omitempty"`
	Volume      *float64 `json:"volume,omitempty"`
	Ch          *float64 `json:"ch,omitempty"`
	Chp         *float64 `json:"chp,omitempty"`
	Time        *int64   `json:"time,omitempty"`
	Session     string   `json:"session"`
}

type futuExtendedQuote struct {
	Price     float64  `json:"price"`
	High      *float64 `json:"high_price"`
	Low       *float64 `json:"low_price"`
	Volume    *float64 `json:"volume"`
	Change    *float64 `json:"change_val"`
	ChangePct *float64 `json:"change_rate"`
	Time      int64    `json:"data_time_ms"`
}

type futuQuoteRow struct {
	Code     string            `json:"code"`
	Name     string            `json:"name"`
	Price    float64           `json:"last_price"`
	Previous float64           `json:"prev_close_price"`
	High     *float64          `json:"high_price"`
	Low      *float64          `json:"low_price"`
	Volume   *float64          `json:"volume"`
	Time     int64             `json:"data_time"`
	PushTime int64             `json:"data_time_ms"`
	Pre      futuExtendedQuote `json:"pre_market"`
	After    futuExtendedQuote `json:"after_market"`
	Night    futuExtendedQuote `json:"overnight"`
}

func (r futuQuoteRow) quote(symbol, description string, now time.Time, overnightEnabled, nightOnly bool) (futuOvernightQuote, bool) {
	if r.Name != "" {
		description = r.Name
	}
	session := "regular"
	var ext futuExtendedQuote
	et := now.In(nyZone)
	minute := et.Hour()*60 + et.Minute()
	switch {
	case nightOnly || (overnightEnabled && isOvernightET(now)):
		session, ext = "night", r.Night
	case minute >= 240 && minute < 570:
		session, ext = "premarket", r.Pre
	case minute >= 960 && minute < 1200:
		session, ext = "postmarket", r.After
	}
	if ext.Price > 0 {
		q := futuOvernightQuote{Symbol: symbol, Description: description, Price: ext.Price, High: ext.High, Low: ext.Low,
			Volume: ext.Volume, Ch: ext.Change, Chp: ext.ChangePct, Session: session}
		if ext.Time > 0 {
			q.Time = &ext.Time
		}
		return q, true
	}
	if nightOnly || r.Price <= 0 {
		return futuOvernightQuote{}, false
	}
	q := futuOvernightQuote{Symbol: symbol, Description: description, Price: r.Price, High: r.High, Low: r.Low, Volume: r.Volume, Session: "regular"}
	if r.Previous > 0 {
		ch := r.Price - r.Previous
		pct := ch / r.Previous * 100
		q.Ch, q.Chp = &ch, &pct
	}
	if r.PushTime > 0 {
		q.Time = &r.PushTime
	} else if r.Time > 0 {
		q.Time = &r.Time
	}
	return q, true
}

func (c *futuMarket) stockQuotes(ctx context.Context, codes []string) (map[string]futuQuoteRow, map[string]string, error) {
	var data struct {
		List []futuQuoteRow `json:"quote_list"`
	}
	result, err := c.rest.call(ctx, c.creds, http.MethodPost, "/quote/stock-quote", nil, futuSymbolsBody(codes), &data)
	if err != nil {
		return nil, nil, err
	}
	found := make(map[string]futuQuoteRow, len(data.List))
	for _, row := range data.List {
		if symbol, ok := futuSymbolFromCode(row.Code); ok {
			found[symbol] = row
		}
	}
	skipped := make(map[string]string, len(result.Skipped))
	for _, row := range result.Skipped {
		if symbol, ok := futuSymbolFromCode(row.Code); ok {
			skipped[symbol] = row.Reason
		}
	}
	return found, skipped, nil
}
