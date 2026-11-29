package investment

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"workbench/internal/contracts"
)

func putPreference(t *testing.T, m *Module, name string, revision, sequence int64, writer, value string, want int) map[string]int64 {
	t.Helper()
	body := fmt.Sprintf(`{"name":%q,"revision":%d,"writer":%q,"sequence":%d,"value":%s}`, name, revision, writer, sequence, value)
	response := httptest.NewRecorder()
	m.savePreference(response, testRequest(http.MethodPut, "/", strings.NewReader(body)))
	if response.Code != want || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("save %s: %d %s", name, response.Code, response.Body.String())
	}
	result := map[string]int64{}
	if want == http.StatusOK && json.Unmarshal(response.Body.Bytes(), &result) != nil {
		t.Fatalf("decode save %s: %s", name, response.Body.String())
	}
	return result
}

func readPreferences(t *testing.T, m *Module) preferencesView {
	t.Helper()
	response := httptest.NewRecorder()
	m.getPreferences(response, testRequest(http.MethodGet, "/", nil))
	var view preferencesView
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(response.Body.Bytes(), &view) != nil {
		t.Fatalf("read: %d %s", response.Code, response.Body.String())
	}
	return view
}

func TestPreferencesRoundTripAcrossModuleInstances(t *testing.T) {
	first := openInvestmentModule(t)
	second, err := New(testInvestmentDependencies(t, first.deps.DB))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(second.Close)
	if got := readPreferences(t, second); len(got.Entries) != 0 {
		t.Fatalf("new preferences: %+v", got)
	}
	values := map[string]string{
		"chart":        `{"symbol":"NASDAQ:AAPL","resolution":"1D","session":"regular"}`,
		"layout":       `{"charts":[{"symbol":"AAPL"}],"tvInternal":{"opaque":true}}`,
		"account":      `"account-hash"`,
		"view":         `{"tab":"terminal","expanded":true}`,
		"tv:favorites": `"indicators"`,
	}
	for name, value := range values {
		putPreference(t, first, name, 0, 1, "tab-a", value, http.StatusOK)
	}
	view := readPreferences(t, second)
	if len(view.Entries) != len(values) {
		t.Fatalf("entries: %+v", view)
	}
	for name, value := range values {
		entry, ok := view.Entries[name]
		if !ok || entry.Revision != 1 || !reflect.DeepEqual(compactJSON(t, entry.Value), compactJSON(t, json.RawMessage(value))) {
			t.Fatalf("round trip %s: %+v", name, entry)
		}
	}
}

func TestPreferencesReadCanExcludeLegacyLayout(t *testing.T) {
	m := openInvestmentModule(t)
	layout := fmt.Sprintf(`{"charts":[{}],"opaque":%q}`, strings.Repeat("x", 100000))
	putPreference(t, m, "layout", 0, 1, "legacy", layout, http.StatusOK)
	putPreference(t, m, "account", 0, 1, "tab", `"account-hash"`, http.StatusOK)
	response := httptest.NewRecorder()
	m.getPreferences(response, testRequest(http.MethodGet, "/?includeLayout=false", nil))
	var view preferencesView
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &view) != nil {
		t.Fatalf("filtered read: %d %s", response.Code, response.Body.String())
	}
	if _, ok := view.Entries["layout"]; ok {
		t.Fatal("filtered read returned a legacy layout")
	}
	if view.Entries["account"].Revision != 1 || response.Body.Len() >= 1000 {
		t.Fatalf("filtered settings: %s", response.Body.String())
	}
	legacy := readPreferences(t, m).Entries["layout"]
	if legacy.Revision != 1 || !reflect.DeepEqual(compactJSON(t, legacy.Value), compactJSON(t, json.RawMessage(layout))) {
		t.Fatal("filtered read changed the retained layout")
	}
}

func TestPreviewLayoutPreference(t *testing.T) {
	m := openInvestmentModule(t)
	const old = `{"charts":[{}]}`
	const current = `{"version":1,"sourceRevision":1,"indicators":[` +
		`{"id":"ma","kind":"ma","length":13,"color":"#123abc"},` +
		`{"id":"ema","kind":"ema","length":20,"color":"#123abc","visible":false},` +
		`{"id":"boll","kind":"boll","length":20,"mult":2,"color":"#123abc"},` +
		`{"id":"vwap","kind":"vwap","color":"#123abc"}],"drawings":[` +
		`{"id":"ray","kind":"ray","symbol":"AAPL","resolution":"1D","color":"#123abc","width":1,"style":"solid","points":[{"time":1,"price":10},{"time":2,"price":11}]},` +
		`{"id":"rect","kind":"rect","symbol":"AAPL","resolution":"1D","color":"#123abc","width":1,"style":"solid","points":[{"time":1,"price":10},{"time":2,"price":11}]}]}`
	putPreference(t, m, "layout", 0, 1, "legacy", old, http.StatusOK)
	putPreference(t, m, previewLayoutName, 0, 1, "preview", current, http.StatusOK)
	putPreference(t, m, previewLayoutName, 0, 1, "other-tab", current, http.StatusConflict)

	read := func(name, user string) preferencesView {
		t.Helper()
		response := httptest.NewRecorder()
		request := testRequest(http.MethodGet, "/?name="+name, nil)
		m.getPreferences(response, request.WithContext(contracts.WithPrincipal(request.Context(), contracts.Principal{
			UserID: user, Role: contracts.RoleAdmin,
		})))
		var view preferencesView
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &view) != nil {
			t.Fatalf("read %s: %d %s", name, response.Code, response.Body.String())
		}
		return view
	}

	for name, value := range map[string]string{"layout": old, previewLayoutName: current} {
		entries := read(name, "owner").Entries
		if len(entries) != 1 || entries[name].Revision != 1 || string(entries[name].Value) != value {
			t.Fatalf("read %s: %+v", name, entries)
		}
		if entries := read(name, "other-user").Entries; len(entries) != 0 {
			t.Fatalf("read %s for another user: %+v", name, entries)
		}
	}
	if entries := readPreferences(t, m).Entries; len(entries) != 1 || string(entries["layout"].Value) != old {
		t.Fatalf("legacy settings: %+v", entries)
	}

	for _, invalid := range []string{
		strings.Replace(current, `"version":1`, `"version":2`, 1),
		strings.Replace(current, `"sourceRevision":1`, `"sourceRevision":null`, 1),
		strings.Replace(current, `"length":13`, `"length":13,"fast":null`, 1),
		strings.Replace(current, `"visible":false`, `"visible":null`, 1),
		strings.Replace(current, `"mult":2`, `"mult":11`, 1),
		strings.Replace(current, `"time":2`, `"time":1`, 1),
	} {
		putPreference(t, m, previewLayoutName, 1, 1, "other-tab", invalid, http.StatusBadRequest)
	}
}

func TestPreferencesCASLateReplayAndTombstone(t *testing.T) {
	m := openInvestmentModule(t)
	newer := `{"symbol":"AAPL","resolution":"1D","session":"regular"}`
	older := `{"symbol":"MSFT","resolution":"1D","session":"regular"}`
	putPreference(t, m, "chart", 1, 1, "stale-before-create", newer, http.StatusConflict)
	if got := putPreference(t, m, "chart", 0, 2, "tab-a", newer, http.StatusOK); got["revision"] != 1 || got["sequence"] != 2 {
		t.Fatalf("initial save: %v", got)
	}
	putPreference(t, m, "chart", 0, 1, "tab-a", older, http.StatusOK)
	putPreference(t, m, "chart", 0, 2, "tab-a", newer, http.StatusOK)
	putPreference(t, m, "chart", 0, 2, "tab-a", older, http.StatusConflict)
	putPreference(t, m, "chart", 0, 3, "tab-b", older, http.StatusConflict)
	if got := putPreference(t, m, "chart", 1, 1, "tab-b", older, http.StatusOK); got["revision"] != 2 {
		t.Fatalf("nonzero revision update: %v", got)
	}
	putPreference(t, m, "chart", 1, 2, "tab-b", "null", http.StatusOK)
	putPreference(t, m, "chart", 0, 99, "tab-a", newer, http.StatusConflict)
	putPreference(t, m, "chart", 0, 1, "tab-c", newer, http.StatusConflict)
	entry := readPreferences(t, m).Entries["chart"]
	if entry.Revision != 3 || string(entry.Value) != "null" {
		t.Fatalf("tombstone: %+v", entry)
	}
	putPreference(t, m, "chart", 3, 1, "tab-c", newer, http.StatusOK)
}

func TestPreferencesRejectInvalidInput(t *testing.T) {
	m := openInvestmentModule(t)
	tooLargeTV := `"` + strings.Repeat("x", (256<<10)+1) + `"`
	cases := []string{
		`{}`,
		`{"name":"chart","revision":0,"writer":"w","sequence":1}`,
		`{"name":"unknown","revision":0,"writer":"w","sequence":1,"value":null}`,
		`{"name":"tv:","revision":0,"writer":"w","sequence":1,"value":"x"}`,
		`{"name":"tv:bad\nkey","revision":0,"writer":"w","sequence":1,"value":"x"}`,
		fmt.Sprintf(`{"name":%q,"revision":0,"writer":"w","sequence":1,"value":"x"}`, "tv:"+strings.Repeat("x", 501)),
		`{"name":"chart","revision":-1,"writer":"w","sequence":1,"value":null}`,
		`{"name":"chart","revision":9007199254740992,"writer":"w","sequence":1,"value":null}`,
		`{"name":"chart","revision":0,"writer":"","sequence":1,"value":null}`,
		fmt.Sprintf(`{"name":"chart","revision":0,"writer":%q,"sequence":1,"value":null}`, strings.Repeat("w", 129)),
		`{"name":"chart","revision":0,"writer":"w","sequence":0,"value":null}`,
		`{"name":"chart","revision":0,"writer":"w","sequence":9007199254740992,"value":null}`,
		`{"name":"chart","revision":0,"writer":"w","sequence":1,"value":{"symbol":"AAPL","resolution":"1D","session":"night"}}`,
		`{"name":"chart","revision":0,"writer":"w","sequence":1,"value":{"symbol":"","resolution":"1","session":"regular"}}`,
		fmt.Sprintf(`{"name":"chart","revision":0,"writer":"w","sequence":1,"value":{"symbol":%q,"resolution":"1","session":"regular"}}`, strings.Repeat("x", 201)),
		`{"name":"chart","revision":0,"writer":"w","sequence":1,"value":{"symbol":"AAPL","resolution":"2","session":"regular"}}`,
		`{"name":"chart","revision":0,"writer":"w","sequence":1,"value":{"symbol":"AAPL","resolution":"1","session":"regular","extra":true}}`,
		`{"name":"account","revision":0,"writer":"w","sequence":1,"value":""}`,
		fmt.Sprintf(`{"name":"account","revision":0,"writer":"w","sequence":1,"value":%q}`, strings.Repeat("x", 201)),
		`{"name":"view","revision":0,"writer":"w","sequence":1,"value":{"tab":"terminal"}}`,
		`{"name":"view","revision":0,"writer":"w","sequence":1,"value":{"tab":"other","expanded":false}}`,
		`{"name":"layout","revision":0,"writer":"w","sequence":1,"value":{"charts":[]}}`,
		`{"name":"layout","revision":0,"writer":"w","sequence":1,"value":[]}`,
		fmt.Sprintf(`{"name":"tv:large","revision":0,"writer":"w","sequence":1,"value":%s}`, tooLargeTV),
		`{"name":"tv:key","revision":0,"writer":"w","sequence":1,"value":{"not":"a string"}}`,
		`{"name":"view","revision":0,"writer":"w","sequence":1,"value":null,"unexpected":true}`,
	}
	for i, body := range cases {
		response := httptest.NewRecorder()
		m.savePreference(response, testRequest(http.MethodPut, "/", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("case %d: %d %s", i, response.Code, response.Body.String())
		}
	}
	oversized := fmt.Sprintf(`{"name":"layout","revision":0,"writer":"w","sequence":1,"value":{"charts":[{}],"opaque":%q}}`, strings.Repeat("x", maxPreferenceRequest))
	response := httptest.NewRecorder()
	m.savePreference(response, testRequest(http.MethodPut, "/", strings.NewReader(oversized)))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("oversized request: %d %s", response.Code, response.Body.String())
	}
	if got := readPreferences(t, m); len(got.Entries) != 0 {
		t.Fatalf("invalid writes changed state: %+v", got)
	}
}

func compactJSON(t *testing.T, value json.RawMessage) any {
	t.Helper()
	var decoded any
	if err := json.Unmarshal(value, &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded
}

func TestPreviewLayoutChartAppearanceAndHourResolution(t *testing.T) {
	m := openInvestmentModule(t)
	layout := `{"version":1,"indicators":[],"drawings":[],"chartType":"bars","chartSettings":{"grid":true,"lastPriceLine":true,"scaleMode":"log","autoScale":true,"precision":2,"gridContrast":"strong"}}`
	if got := putPreference(t, m, previewLayoutName, 0, 1, "tab", layout, http.StatusOK); got["revision"] != 1 {
		t.Fatalf("save layout: %v", got)
	}
	hour := `{"symbol":"SOXL","resolution":"60","session":"equity24h"}`
	if got := putPreference(t, m, "chart", 0, 1, "tab", hour, http.StatusOK); got["revision"] != 1 {
		t.Fatalf("save hour chart: %v", got)
	}
	extendedDaily := `{"symbol":"SOXL","resolution":"1D","session":"extended"}`
	if got := putPreference(t, m, "chart", 1, 2, "tab", extendedDaily, http.StatusOK); got["revision"] != 2 {
		t.Fatalf("save extended daily chart: %v", got)
	}
	drawing := `{"version":1,"indicators":[],"drawings":[{"id":"h1","kind":"horizontal","symbol":"SOXL","resolution":"120","color":"#2962ff","width":1,"style":"solid","points":[{"price":35.5}]}]}`
	if got := putPreference(t, m, previewLayoutName, 1, 2, "tab", drawing, http.StatusOK); got["revision"] != 2 {
		t.Fatalf("save hour drawing: %v", got)
	}

	for i, invalid := range []string{
		`{"version":1,"indicators":[],"drawings":[],"chartType":"renko"}`,
		`{"version":1,"indicators":[],"drawings":[],"chartType":null}`,
		`{"version":1,"indicators":[],"drawings":[],"chartType":""}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":null}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"grid":null}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"precision":null}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"scaleMode":""}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"gridContrast":null}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"Grid":false}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"scaleMode":"linear"}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"precision":9}}`,
		`{"version":1,"indicators":[],"drawings":[],"chartSettings":{"unknown":true}}`,
		`{"version":1,"indicators":[],"drawings":[{"id":"h1","kind":"horizontal","symbol":"SOXL","resolution":"3","color":"#2962ff","width":1,"style":"solid","points":[{"price":35.5}]}]}`,
	} {
		putPreference(t, m, previewLayoutName, 2, 3+int64(i), "tab", invalid, http.StatusBadRequest)
	}
	putPreference(t, m, "chart", 2, 3, "tab", `{"symbol":"SOXL","resolution":"90","session":"regular"}`, http.StatusBadRequest)
	putPreference(t, m, "chart", 2, 4, "tab", `{"symbol":"SOXL","resolution":"1W","session":"equity24h"}`, http.StatusBadRequest)
	putPreference(t, m, "chart", 2, 5, "tab", `{"symbol":"SOXL","resolution":"1M","session":"night"}`, http.StatusBadRequest)
}
