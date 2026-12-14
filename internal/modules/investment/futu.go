package investment

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"workbench/internal/foundation/httpapi"
	investmentsqlc "workbench/internal/modules/investment/sqlc"
)

type futuRecord struct {
	AppKey           string
	Enabled          bool
	OvernightEnabled bool
	UpdatedAt        time.Time
}

type futuSettingsView struct {
	Enabled           bool   `json:"enabled"`
	OvernightEnabled  bool   `json:"overnightEnabled"`
	AppKey            string `json:"appKey"`
	KeyFileConfigured bool   `json:"keyFileConfigured"`
	Connected         bool   `json:"connected"`
	Realtime          bool   `json:"realtime"`
	NightPermission   bool   `json:"nightPermission"`
	Streaming         bool   `json:"streaming"`
	LastError         string `json:"lastError"`
	SubUsed           *int   `json:"subUsed,omitempty"`
	SubRemain         *int   `json:"subRemain,omitempty"`
	HistoryRemain     *int   `json:"historyRemain,omitempty"`
}

type futuSettingsInput struct {
	Enabled bool   `json:"enabled"`
	AppKey  string `json:"appKey"`
}

type futuPermissions struct {
	Granted bool `json:"open_api_granted"`
	Markets []struct {
		Market string `json:"market"`
		Items  []struct {
			Category string `json:"category"`
			Level    string `json:"level"`
		} `json:"items"`
	} `json:"markets"`
}

type futuHealth struct {
	checked   time.Time
	connected bool
	realtime  bool
	night     bool
	message   string
}

func (c *futuMarket) probe(ctx context.Context, force bool) futuHealth {
	c.probeMu.Lock()
	defer c.probeMu.Unlock()
	if !force && time.Since(c.health.checked) < time.Minute {
		return c.health
	}
	health := futuHealth{checked: time.Now()}
	var data futuPermissions
	if _, err := c.rest.call(ctx, c.creds, http.MethodGet, "/quote/permissions", nil, nil, &data); err != nil {
		health.message = err.Error()
		health.checked = health.checked.Add(-55 * time.Second)
	} else {
		health.connected = true
		if data.Granted {
			for _, market := range data.Markets {
				if market.Market != "US" {
					continue
				}
				for _, item := range market.Items {
					if item.Level == "" || item.Level == "NONE" {
						continue
					}
					switch item.Category {
					case "stock":
						health.realtime = true
					case "overnight":
						health.night = true
					}
				}
			}
		}
		if !health.realtime {
			health.message = "缺少美股实时行情权限"
		}
	}
	c.health = health
	return health
}

func (m *Module) loadFutu(ctx context.Context) (futuRecord, error) {
	row, err := m.queries.GetFutu(ctx)
	if err != nil {
		return futuRecord{}, err
	}
	return futuRecord{AppKey: row.AppKey, Enabled: row.Enabled != 0, OvernightEnabled: row.OvernightEnabled != 0, UpdatedAt: unixMilli(row.UpdatedAt)}, nil
}

func (m *Module) storeFutu(ctx context.Context, rec futuRecord) error {
	enabled, night := int64(0), int64(0)
	if rec.Enabled {
		enabled = 1
		if rec.OvernightEnabled {
			night = 1
		}
	}
	return m.queries.UpsertFutu(ctx, investmentsqlc.UpsertFutuParams{
		AppKey: rec.AppKey, Enabled: enabled, OvernightEnabled: night, UpdatedAt: max(m.now().UnixMilli(), rec.UpdatedAt.UnixMilli()+1),
	})
}

func (m *Module) futuSettings(w http.ResponseWriter, r *http.Request, test bool) {
	rec, err := m.loadFutu(r.Context())
	if err != nil {
		httpapi.Error(w, 500, "futu_settings_failed", "无法读取富途配置")
		return
	}
	view := futuSettingsView{Enabled: rec.Enabled, OvernightEnabled: rec.Enabled && rec.OvernightEnabled,
		AppKey: rec.AppKey, KeyFileConfigured: m.deps.FutuPrivateKeyFile != ""}
	if rec.Enabled || test {
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		var c *futuMarket
		if rec.Enabled {
			c, err = m.futu.market(ctx, false)
		} else {
			var creds futuCredentials
			creds, err = m.futu.deps.credentials(rec.AppKey)
			if err == nil {
				c = &futuMarket{creds: creds, rest: m.futu.rest}
			}
		}
		if err != nil {
			view.LastError = err.Error()
		} else {
			health := c.probe(ctx, test)
			view.Connected, view.Realtime, view.NightPermission, view.LastError = health.connected, health.realtime, health.night, health.message
			m.futu.mu.Lock()
			view.Streaming = m.futu.client != nil && m.futu.client.market == c
			m.futu.mu.Unlock()
			if test && health.connected {
				var subs, hist struct {
					Used      int `json:"used"`
					Remaining int `json:"remaining"`
				}
				if _, err := c.rest.call(ctx, c.creds, http.MethodGet, "/quote/quotas/subscription", nil, nil, &subs); err == nil {
					view.SubUsed, view.SubRemain = &subs.Used, &subs.Remaining
				}
				if _, err := c.rest.call(ctx, c.creds, http.MethodGet, "/quote/quotas/history-kline", url.Values{"limit": {"1"}}, nil, &hist); err == nil {
					view.HistoryRemain = &hist.Remaining
				}
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, http.StatusOK, view)
}

func (m *Module) getFutu(w http.ResponseWriter, r *http.Request) {
	if requireAdmin(w, r) {
		m.futuSettings(w, r, false)
	}
}

func (m *Module) testFutu(w http.ResponseWriter, r *http.Request) {
	if requireAdmin(w, r) {
		m.futuSettings(w, r, true)
	}
}

func (m *Module) saveFutu(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var input futuSettingsInput
	if httpapi.Decode(w, r, &input, 4096) != nil {
		httpapi.Error(w, 400, "invalid_request", "无效的富途配置")
		return
	}
	input.AppKey = strings.TrimSpace(input.AppKey)
	if len(input.AppKey) > 256 || strings.ContainsAny(input.AppKey, "\r\n\x00") {
		httpapi.Error(w, 400, "invalid_request", "无效的富途 AppKey")
		return
	}
	if input.Enabled {
		if _, err := m.futu.deps.credentials(input.AppKey); err != nil {
			httpapi.Error(w, 400, "invalid_request", err.Error())
			return
		}
	}
	err := m.updateFutu(r.Context(), func(rec *futuRecord) {
		rec.Enabled, rec.AppKey = input.Enabled, input.AppKey
	})
	if err != nil {
		httpapi.Error(w, 500, "futu_settings_failed", "无法保存富途配置")
		return
	}
	m.futuSettings(w, r, false)
}

func (m *Module) updateFutu(ctx context.Context, update func(*futuRecord)) error {
	m.futu.connectMu.Lock()
	defer m.futu.connectMu.Unlock()
	rec, err := m.loadFutu(ctx)
	if err != nil {
		return err
	}
	old := rec
	update(&rec)
	if rec == old {
		return nil
	}
	if err := m.storeFutu(ctx, rec); err != nil {
		return err
	}
	m.futu.reset()
	return nil
}

func (m *Module) disconnectFutu(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	if err := m.updateFutu(r.Context(), func(rec *futuRecord) { rec.Enabled = false }); err != nil {
		httpapi.Error(w, 500, "futu_settings_failed", "无法保存富途配置")
		return
	}
	httpapi.Write(w, 200, map[string]bool{"ok": true})
}
