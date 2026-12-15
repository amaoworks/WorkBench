package investment

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"workbench/internal/foundation/httpapi"
)

type futuQuote struct {
	Symbol      string   `json:"symbol"`
	Description string   `json:"description"`
	Price       float64  `json:"price"`
	Change      *float64 `json:"change"`
	ChangePct   *float64 `json:"changePct"`
	Volume      *float64 `json:"volume,omitempty"`
	High        *float64 `json:"high,omitempty"`
	Low         *float64 `json:"low,omitempty"`
	Time        *int64   `json:"time,omitempty"`
	Session     string   `json:"session"`
}

type futuSymbol struct {
	Symbol      string `json:"symbol"`
	Description string `json:"description"`
	Exchange    string `json:"exchange"`
	Type        string `json:"type"`
}

var futuUSSymbol = regexp.MustCompile(`^[A-Z][A-Z0-9.\-]{0,14}$`)
var errFutuDisabled = errors.New("富途行情未启用")
var errFutuSymbol = errors.New("仅支持美股和 ETF 代码")

func normalizeFutuSymbol(symbol string) (string, error) {
	symbol = strings.ToUpper(strings.TrimSpace(symbol))
	if !futuUSSymbol.MatchString(symbol) {
		return "", errFutuSymbol
	}
	return symbol, nil
}

func futuSession(session string) (string, error) {
	if session == "" {
		return "night", nil
	}
	switch session {
	case "regular", "extended", "premarket", "postmarket", "night", "equity24h":
		return session, nil
	default:
		return "", errors.New("无效的交易时段")
	}
}

func intradayFutuResolution(resolution string) bool {
	return resolution != "1D" && resolution != "1W" && resolution != "1M"
}

func filterFutuBars(bars []futuBar, session, resolution string) []futuBar {
	out := make([]futuBar, 0, len(bars))
	for _, bar := range bars {
		if !intradayFutuResolution(resolution) {
			if session == "regular" || session == "extended" || session == "equity24h" {
				out = append(out, bar)
			}
			continue
		}
		t := time.UnixMilli(bar.Time).In(nyZone)
		minutes := t.Hour()*60 + t.Minute()
		accept := false
		switch session {
		case "regular":
			accept = minutes >= 570 && minutes < 960
		case "extended":
			accept = minutes >= 240 && minutes < 1200
		case "premarket":
			accept = minutes >= 240 && minutes < 570
		case "postmarket":
			accept = minutes >= 960 && minutes < 1200
		case "night":
			accept = isOvernightET(t)
		case "equity24h":
			accept = true
		}
		if accept {
			out = append(out, bar)
		}
	}
	return out
}

type futuMetadataEntry struct {
	item  futuSymbol
	until time.Time
}

type futuMarket struct {
	creds     futuCredentials
	config    futuRecord
	rest      *futuREST
	probeMu   sync.Mutex
	health    futuHealth
	metaMu    sync.Mutex
	metadata  map[string]futuMetadataEntry
	historyMu sync.Mutex
	history   map[futuHistoryKey]time.Time
}

func (c *futuMarket) staticSymbols(ctx context.Context, codes []string) ([]futuSymbol, error) {
	now := time.Now()
	c.metaMu.Lock()
	found := make(map[string]futuSymbol, len(codes))
	var missing []string
	for _, code := range codes {
		if entry := c.metadata[code]; now.Before(entry.until) {
			found[code] = entry.item
		} else {
			missing = append(missing, code)
		}
	}
	c.metaMu.Unlock()
	if len(missing) > 0 {
		var data struct {
			List []struct {
				Code      string `json:"code"`
				Name      string `json:"name"`
				LocalName string `json:"sc_name"`
				Exchange  string `json:"exchange"`
				Type      string `json:"stock_type"`
				State     string `json:"state"`
			} `json:"basic_list"`
		}
		if _, err := c.rest.call(ctx, c.creds, http.MethodPost, "/quote/stock-basicinfo", nil, futuSymbolsBody(missing), &data); err != nil {
			if errors.Is(err, errFutuSymbol) {
				return []futuSymbol{}, nil
			}
			return nil, err
		}
		wanted := make(map[string]bool, len(missing))
		for _, code := range missing {
			wanted[code] = true
		}
		c.metaMu.Lock()
		if len(c.metadata) >= 4096 {
			for code, entry := range c.metadata {
				if !now.Before(entry.until) {
					delete(c.metadata, code)
				}
			}
			if len(c.metadata) >= 4096 {
				clear(c.metadata)
			}
		}
		for _, row := range data.List {
			code, ok := futuSymbolFromCode(row.Code)
			if !ok || !wanted[code] || row.State == "DELISTED" || (row.Type != "STOCK" && row.Type != "ETF") {
				continue
			}
			name := row.Name
			if name == "" {
				name = row.LocalName
			}
			if name == "" {
				name = code
			}
			item := futuSymbol{Symbol: code, Description: name, Exchange: row.Exchange, Type: "stock"}
			if row.Type == "ETF" {
				item.Type = "fund"
			}
			found[code] = item
			c.metadata[code] = futuMetadataEntry{item, now.Add(5 * time.Minute)}
		}
		for _, code := range missing {
			if _, ok := found[code]; !ok {
				c.metadata[code] = futuMetadataEntry{until: now.Add(time.Minute)}
			}
		}
		c.metaMu.Unlock()
	}
	out := make([]futuSymbol, 0, len(codes))
	for _, code := range codes {
		if item := found[code]; item.Symbol != "" {
			out = append(out, item)
		}
	}
	return out, nil
}

func (c *futuMarket) requireEquities(ctx context.Context, codes []string) ([]futuSymbol, error) {
	symbols, err := c.staticSymbols(ctx, codes)
	if err != nil {
		return nil, err
	}
	found := make(map[string]bool, len(symbols))
	for _, symbol := range symbols {
		found[symbol.Symbol] = true
	}
	for _, code := range codes {
		if !found[code] {
			return nil, fmt.Errorf("%s: %w", code, errFutuSymbol)
		}
	}
	return symbols, nil
}

func (m *Module) futuQuotes(ctx context.Context, symbols []string) ([]futuQuote, error) {
	if _, err := m.requireUser(ctx); err != nil {
		return nil, err
	}
	if len(symbols) == 0 || len(symbols) > 50 {
		return nil, errors.New("请提供 1 至 50 个标的")
	}
	codes := make([]string, 0, len(symbols))
	for _, symbol := range symbols {
		code, err := normalizeFutuSymbol(symbol)
		if err != nil {
			return nil, err
		}
		codes = append(codes, code)
	}
	client, err := m.futu.market(ctx, false)
	if err != nil {
		return nil, err
	}
	metadata, err := client.requireEquities(ctx, codes)
	if err != nil {
		return nil, err
	}
	quotes, skipped, err := client.stockQuotes(ctx, codes)
	if err != nil {
		return nil, err
	}
	if !m.futu.marketCurrent(client) {
		return nil, errors.New("富途配置已变更，请重试")
	}
	out := make([]futuQuote, 0, len(codes))
	for _, item := range metadata {
		row, ok := quotes[item.Symbol]
		if !ok {
			return nil, futuUnavailableSymbol(item.Symbol, skipped[item.Symbol])
		}
		q, ok := row.quote(item.Symbol, item.Description, m.now(), client.config.OvernightEnabled, false)
		if !ok {
			return nil, futuUnavailableSymbol(item.Symbol, skipped[item.Symbol])
		}
		out = append(out, futuQuote{Symbol: q.Symbol, Description: q.Description, Price: q.Price, Change: q.Ch, ChangePct: q.Chp,
			Volume: q.Volume, High: q.High, Low: q.Low, Time: q.Time, Session: q.Session})
	}
	return out, nil
}

func (m *Module) getFutuQuotes(w http.ResponseWriter, r *http.Request) {
	if _, err := m.requireUser(r.Context()); err != nil {
		httpapi.Error(w, 401, "authentication_required", "请登录")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	quotes, err := m.futuQuotes(ctx, strings.Split(r.URL.Query().Get("symbols"), ","))
	if err != nil {
		writeFutuError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, http.StatusOK, map[string]any{"items": quotes})
}

func (m *Module) getFutuSymbols(w http.ResponseWriter, r *http.Request) {
	if _, err := m.requireUser(r.Context()); err != nil {
		httpapi.Error(w, 401, "authentication_required", "请登录")
		return
	}
	code, err := normalizeFutuSymbol(r.URL.Query().Get("query"))
	if err != nil {
		httpapi.Error(w, 400, "invalid_request", err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	client, err := m.futu.market(ctx, false)
	if err != nil {
		writeFutuError(w, err)
		return
	}
	symbols, err := client.staticSymbols(ctx, []string{code})
	if err != nil {
		writeFutuError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, http.StatusOK, map[string]any{"items": symbols})
}

func writeFutuError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errFutuDisabled), errors.Is(err, errOverlayOff):
		httpapi.Error(w, http.StatusConflict, "futu_disabled", err.Error())
	case errors.Is(err, errFutuSymbol):
		httpapi.Error(w, http.StatusBadRequest, "unsupported_symbol", err.Error())
	default:
		httpapi.Error(w, http.StatusServiceUnavailable, "futu_unavailable", err.Error())
	}
}
