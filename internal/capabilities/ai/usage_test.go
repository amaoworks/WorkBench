package ai

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"workbench/internal/contracts"
)

func seedUsers(t testing.TB, db *sql.DB) {
	t.Helper()
	for _, id := range []string{"owner", "other"} {
		if _, err := db.Exec("INSERT INTO auth_users VALUES (?,?,?,'','user','active',1,0,0,0)", id, id, id); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDailyUsageScopeAndPrice(t *testing.T) {
	db := openAIDatabase(t)
	seedUsers(t, db.SQL())
	r := NewRuntime("", db.SQL(), 0)
	req := request{Endpoint: Endpoint{API: "openai-responses"}, Model: "custom"}
	price := .000123
	for _, id := range []string{"owner", "owner", "other"} {
		u := contracts.AIUsage{InputTokens: 7, CacheWriteTokens: 3}
		if id == "other" {
			u.Cost = &price
		}
		if err := r.record(t.Context(), id, req, "chat", u, false); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"owner", "other"} {
		w := httptest.NewRecorder()
		r.Usage(w, httptest.NewRequest("GET", "/api/ai/usage", nil).WithContext(aiUserContext(id)))
		var v struct {
			Days               int
			Totals             totals
			ByModel, ByFeature []totals
		}
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || v.Days != 30 || len(v.ByModel) != 1 || len(v.ByFeature) != 1 || v.ByModel[0].Input != v.Totals.Input || v.ByFeature[0].Write != v.Totals.Write {
			t.Fatal(w.Body.String())
		}
		if id == "owner" && (v.Totals.Requests != 2 || v.Totals.Input != 14 || v.Totals.Cost != nil) || id == "other" && (v.Totals.Cost == nil || *v.Totals.Cost != price) {
			t.Fatal(w.Body.String())
		}
	}
}
