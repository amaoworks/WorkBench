package investment

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestOvernightQuotePreservesZeroAndMissingValues(t *testing.T) {
	var row futuQuoteRow
	if err := json.Unmarshal([]byte(`{"last_price":100,"data_time":1768400000000,"overnight":{"price":101,"change_val":0,"change_rate":0,"volume":0}}`), &row); err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 1, 14, 21, 0, 0, 0, nyZone)
	q, ok := row.quote("AAPL", "Apple", at, true, true)
	if !ok || q.Time != nil || q.High != nil || q.Low != nil || q.Ch == nil || *q.Ch != 0 || q.Volume == nil || *q.Volume != 0 || q.Chp == nil || *q.Chp != 0 {
		t.Fatal(q)
	}
	body, _ := json.Marshal(q)
	if strings.Contains(string(body), `"time":`) {
		t.Fatal(string(body))
	}
	row.Night.Time = at.UnixMilli()
	pushed, ok := row.quote("AAPL", "Apple", at, true, true)
	if !ok || pushed.Time == nil || *pushed.Time != at.UnixMilli() {
		t.Fatal(pushed)
	}
}
