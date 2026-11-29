package investment

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
	investmentsqlc "workbench/internal/modules/investment/sqlc"
)

const (
	maxPreferenceRequest = 8 << 20
	maxPreferenceInteger = 1<<53 - 1
)

type preferenceView struct {
	Revision int64           `json:"revision"`
	Value    json.RawMessage `json:"value"`
}

type preferencesView struct {
	Entries map[string]preferenceView `json:"entries"`
}

type preferenceInput struct {
	Name     string          `json:"name"`
	Revision *int64          `json:"revision"`
	Writer   string          `json:"writer"`
	Sequence int64           `json:"sequence"`
	Value    json.RawMessage `json:"value"`
}

func (m *Module) getPreferences(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if name := r.URL.Query().Get("name"); name != "" {
		if name != "account" && name != "layout" && name != previewLayoutName {
			httpapi.Error(w, http.StatusBadRequest, "invalid_preference", "投资偏好名称无效")
			return
		}
		entries := make(map[string]preferenceView, 1)
		row, err := m.queries.GetPreference(r.Context(), investmentsqlc.GetPreferenceParams{
			UserID: contracts.UserID(r.Context()), Name: name,
		})
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil || !json.Valid([]byte(row.Content)):
			httpapi.Error(w, http.StatusInternalServerError, "preferences_read_failed", "无法读取投资偏好")
			return
		default:
			entries[name] = preferenceView{Revision: row.Revision, Value: json.RawMessage(row.Content)}
		}
		httpapi.Write(w, http.StatusOK, preferencesView{Entries: entries})
		return
	}
	rows, err := m.queries.ListPreferences(r.Context(), contracts.UserID(r.Context()))
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "preferences_read_failed", "无法读取投资偏好")
		return
	}
	entries := make(map[string]preferenceView, len(rows))
	for _, row := range rows {
		if row.Name == previewLayoutName || (row.Name == "layout" && r.URL.Query().Get("includeLayout") == "false") {
			continue
		}
		value := json.RawMessage(row.Content)
		if !json.Valid(value) {
			httpapi.Error(w, http.StatusInternalServerError, "preferences_read_failed", "无法读取投资偏好")
			return
		}
		entries[row.Name] = preferenceView{Revision: row.Revision, Value: value}
	}
	httpapi.Write(w, http.StatusOK, preferencesView{Entries: entries})
}

func (m *Module) savePreference(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var input preferenceInput
	if httpapi.Decode(w, r, &input, maxPreferenceRequest) != nil || !validPreferenceEnvelope(input) {
		httpapi.Error(w, http.StatusBadRequest, "invalid_preference", "投资偏好格式无效或超过保存限制")
		return
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, input.Value); err != nil || !validPreferenceValue(input.Name, compact.Bytes()) {
		httpapi.Error(w, http.StatusBadRequest, "invalid_preference", "投资偏好格式无效或超过保存限制")
		return
	}
	content := compact.String()
	saved, err := m.queries.SavePreference(r.Context(), investmentsqlc.SavePreferenceParams{UserID: contracts.UserID(r.Context()),
		Name: input.Name, Content: content, Writer: input.Writer, BaseRevision: *input.Revision, Sequence: input.Sequence,
	})
	if errors.Is(err, sql.ErrNoRows) {
		current, readErr := m.queries.GetPreference(r.Context(), investmentsqlc.GetPreferenceParams{UserID: contracts.UserID(r.Context()), Name: input.Name})
		if readErr == nil && current.Writer == input.Writer && current.BaseRevision == *input.Revision &&
			(current.Sequence > input.Sequence || (current.Sequence == input.Sequence && current.Content == content)) {
			httpapi.Write(w, http.StatusOK, map[string]int64{"revision": current.Revision, "sequence": current.Sequence})
			return
		}
		if readErr != nil && !errors.Is(readErr, sql.ErrNoRows) {
			httpapi.Error(w, http.StatusInternalServerError, "preferences_save_failed", "无法保存投资偏好")
			return
		}
		httpapi.Error(w, http.StatusConflict, "preferences_conflict", "投资偏好已在其他窗口更新，本页改动尚未保存")
		return
	}
	if err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "preferences_save_failed", "无法保存投资偏好")
		return
	}
	httpapi.Write(w, http.StatusOK, map[string]int64{"revision": saved.Revision, "sequence": saved.Sequence})
}

func validPreferenceEnvelope(input preferenceInput) bool {
	return validPreferenceName(input.Name) && input.Revision != nil && *input.Revision >= 0 && *input.Revision <= maxPreferenceInteger &&
		input.Writer != "" && len(input.Writer) <= 128 && input.Sequence >= 1 && input.Sequence <= maxPreferenceInteger && input.Value != nil
}

func validPreferenceName(name string) bool {
	if name == "chart" || name == "layout" || name == "account" || name == "view" || name == previewLayoutName {
		return true
	}
	if !strings.HasPrefix(name, "tv:") {
		return false
	}
	key := strings.TrimPrefix(name, "tv:")
	if key == "" || !utf8.ValidString(key) || utf8.RuneCountInString(key) > 500 {
		return false
	}
	return strings.IndexFunc(key, unicode.IsControl) < 0
}

func validPreferenceValue(name string, value json.RawMessage) bool {
	if bytes.Equal(value, []byte("null")) {
		return true
	}
	switch name {
	case "chart":
		var state struct {
			Symbol     string `json:"symbol"`
			Resolution string `json:"resolution"`
			Session    string `json:"session"`
		}
		if decodePreferenceValue(value, &state, true) != nil || strings.TrimSpace(state.Symbol) == "" || utf8.RuneCountInString(state.Symbol) > 200 {
			return false
		}
		ok, intraday := previewResolution(state.Resolution)
		session := state.Session == "regular" || state.Session == "extended" || state.Session == "night" || state.Session == "equity24h"
		overnight := state.Session == "night" || state.Session == "equity24h"
		return ok && session && !(overnight && !intraday)
	case "account":
		var account string
		return json.Unmarshal(value, &account) == nil && strings.TrimSpace(account) != "" && utf8.RuneCountInString(account) <= 200
	case "view":
		var state struct {
			Tab      string `json:"tab"`
			Expanded *bool  `json:"expanded"`
		}
		return decodePreferenceValue(value, &state, true) == nil && (state.Tab == "terminal" || state.Tab == "monitor") && state.Expanded != nil
	case previewLayoutName:
		return validPreviewLayout(value)
	case "layout":
		var object map[string]json.RawMessage
		if json.Unmarshal(value, &object) != nil || object == nil {
			return false
		}
		var charts []json.RawMessage
		return json.Unmarshal(object["charts"], &charts) == nil && len(charts) > 0
	default:
		var text string
		return json.Unmarshal(value, &text) == nil && len(text) <= 256<<10
	}
}

func decodePreferenceValue(value json.RawMessage, destination any, strict bool) error {
	decoder := json.NewDecoder(bytes.NewReader(value))
	if strict {
		decoder.DisallowUnknownFields()
	}
	if err := decoder.Decode(destination); err != nil {
		return err
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("multiple JSON values")
	}
	return nil
}

// Preview drawings and studies have their own schema and revision. TradingView
// continues to read and write the original layout preference.
const previewLayoutName = "lwc:layout"

var (
	previewLayoutColor  = regexp.MustCompile("^#[0-9a-fA-F]{6}$")
	previewLayoutID     = regexp.MustCompile("^[0-9a-zA-Z_-]{1,128}$")
	previewLayoutSymbol = regexp.MustCompile("^[A-Z0-9$/.][A-Z0-9$./ _-]{0,199}$")
)

func previewResolution(value string) (ok bool, intraday bool) {
	switch value {
	case "1", "5", "15", "30", "60", "120", "240":
		return true, true
	case "1D", "1W", "1M":
		return true, false
	default:
		return false, false
	}
}

func validPreviewChartSettings(raw json.RawMessage) bool {
	if raw == nil {
		return true
	}
	var settings map[string]any
	if json.Unmarshal(raw, &settings) != nil || settings == nil {
		return false
	}
	for key, value := range settings {
		switch key {
		case "grid", "lastPriceLine", "autoScale":
			if _, ok := value.(bool); !ok {
				return false
			}
		case "scaleMode":
			if value != "normal" && value != "percent" && value != "log" {
				return false
			}
		case "gridContrast":
			if value != "default" && value != "strong" {
				return false
			}
		case "precision":
			n, ok := value.(float64)
			if !ok || n != math.Trunc(n) || n < 0 || n > 8 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func previewPeriod(raw json.RawMessage) int {
	var value int
	if json.Unmarshal(raw, &value) != nil || value < 1 || value > 500 {
		return 0
	}
	return value
}

func validPreviewLayout(value json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(value, &fields) != nil {
		return false
	}
	for key := range fields {
		switch key {
		case "version", "sourceRevision", "indicators", "drawings", "chartType", "chartSettings":
		default:
			return false
		}
	}
	var version int
	if json.Unmarshal(fields["version"], &version) != nil || version != 1 {
		return false
	}
	var indicators []struct {
		ID      string          `json:"id"`
		Kind    string          `json:"kind"`
		Length  json.RawMessage `json:"length,omitempty"`
		Fast    json.RawMessage `json:"fast,omitempty"`
		Slow    json.RawMessage `json:"slow,omitempty"`
		Signal  json.RawMessage `json:"signal,omitempty"`
		Mult    json.RawMessage `json:"mult,omitempty"`
		Visible json.RawMessage `json:"visible,omitempty"`
		Color   string          `json:"color"`
	}
	var drawings []struct {
		ID         string          `json:"id"`
		Kind       string          `json:"kind"`
		Symbol     string          `json:"symbol"`
		Resolution string          `json:"resolution"`
		Color      string          `json:"color"`
		Width      int             `json:"width"`
		Style      string          `json:"style"`
		Reverse    json.RawMessage `json:"reverse,omitempty"`
		Points     []struct {
			Time  json.RawMessage `json:"time,omitempty"`
			Price *float64        `json:"price"`
		} `json:"points"`
	}
	if decodePreferenceValue(fields["indicators"], &indicators, true) != nil || indicators == nil || len(indicators) > 12 ||
		decodePreferenceValue(fields["drawings"], &drawings, true) != nil || drawings == nil || len(drawings) > 250 {
		return false
	}
	if raw := fields["sourceRevision"]; raw != nil {
		var revision int64
		if json.Unmarshal(raw, &revision) != nil || revision <= 0 || revision > maxPreferenceInteger {
			return false
		}
	}
	if raw := fields["chartType"]; raw != nil {
		var chartType string
		if json.Unmarshal(raw, &chartType) != nil {
			return false
		}
		switch chartType {
		case "candles", "hollow", "bars", "line", "area", "heikin":
		default:
			return false
		}
	}
	if !validPreviewChartSettings(fields["chartSettings"]) {
		return false
	}
	ids := make(map[string]bool)
	for _, item := range indicators {
		if !previewLayoutID.MatchString(item.ID) || ids[item.ID] || !previewLayoutColor.MatchString(item.Color) {
			return false
		}
		ids[item.ID] = true
		if item.Visible != nil && string(item.Visible) != "true" && string(item.Visible) != "false" {
			return false
		}
		if item.Kind == "boll" {
			var mult float64
			if json.Unmarshal(item.Mult, &mult) != nil || mult < 0.1 || mult > 10 {
				return false
			}
		} else if item.Mult != nil {
			return false
		}
		switch item.Kind {
		case "ma", "ema", "rsi", "boll":
			if previewPeriod(item.Length) == 0 || item.Fast != nil || item.Slow != nil || item.Signal != nil {
				return false
			}
		case "vwap":
			if item.Length != nil || item.Fast != nil || item.Slow != nil || item.Signal != nil {
				return false
			}
		case "macd":
			fast, slow := previewPeriod(item.Fast), previewPeriod(item.Slow)
			if item.Length != nil || fast == 0 || fast >= slow || previewPeriod(item.Signal) == 0 {
				return false
			}
		default:
			return false
		}
	}
	for _, item := range drawings {
		if !previewLayoutID.MatchString(item.ID) || ids[item.ID] || !previewLayoutSymbol.MatchString(item.Symbol) ||
			!previewLayoutColor.MatchString(item.Color) || item.Width < 1 || item.Width > 4 {
			return false
		}
		ids[item.ID] = true
		if ok, _ := previewResolution(item.Resolution); !ok {
			return false
		}
		switch item.Style {
		case "solid", "dashed", "dotted":
		default:
			return false
		}
		switch item.Kind {
		case "horizontal":
			if len(item.Points) != 1 || item.Points[0].Price == nil || item.Points[0].Time != nil || item.Reverse != nil {
				return false
			}
		case "trend", "ray", "rect", "fib":
			if len(item.Points) != 2 || (item.Reverse != nil &&
				(item.Kind != "fib" || (string(item.Reverse) != "true" && string(item.Reverse) != "false"))) {
				return false
			}
			var times [2]int64
			for i, point := range item.Points {
				if point.Price == nil || json.Unmarshal(point.Time, &times[i]) != nil || times[i] <= 0 || times[i] > 253402300799 {
					return false
				}
			}
			if times[0] == times[1] {
				return false
			}
		default:
			return false
		}
	}
	return true
}
