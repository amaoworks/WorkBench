package investment

import (
	"context"
	"errors"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	investmentsqlc "workbench/internal/modules/investment/sqlc"
)

type futuRESTBar struct {
	Time   int64   `json:"time_key"`
	Date   int     `json:"date"`
	Open   float64 `json:"open"`
	High   float64 `json:"high"`
	Low    float64 `json:"low"`
	Close  float64 `json:"close"`
	Volume float64 `json:"volume"`
}

func normalizeFutuBar(resolution string, stamp int64, date int, open, high, low, close, volume float64) (futuBar, bool) {
	if stamp <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0 ||
		math.IsInf(open+high+low+close+volume, 0) || math.IsNaN(open+high+low+close+volume) {
		return futuBar{}, false
	}
	if minutes := futuPeriods[resolution].minutes; minutes != 0 {
		stamp -= int64(minutes) * time.Minute.Milliseconds()
	} else {
		if date > 0 {
			stamp = time.Date(date/10000, time.Month(date/100%100), date%100, 0, 0, 0, 0, time.UTC).UnixMilli()
		} else if stamp%(24*time.Hour).Milliseconds() != 0 {
			year, month, day := time.UnixMilli(stamp).In(nyZone).Date()
			stamp = time.Date(year, month, day, 0, 0, 0, 0, time.UTC).UnixMilli()
		}
	}
	return futuBar{Time: stamp, Open: open, High: high, Low: low, Close: close, Volume: volume}, true
}

type futuKlineRow struct {
	futuRESTBar
	CurrentOpen  float64 `json:"open_price"`
	CurrentHigh  float64 `json:"high_price"`
	CurrentLow   float64 `json:"low_price"`
	CurrentClose float64 `json:"close_price"`
}

type futuKlinePage struct {
	List      []futuKlineRow `json:"kline_list"`
	Next      int64          `json:"next_time"`
	Precision int            `json:"volume_precision"`
}

func (c *futuMarket) sessionBars(ctx context.Context, symbol, resolution string, from, to int64, extended int) ([]futuBar, error) {
	const pageSize = 370
	path := "/quote/" + url.PathEscape(futuCode(symbol))
	query := url.Values{
		"ktype": {strconv.Itoa(futuPeriods[resolution].kind)}, "autype": {"0"},
		"extended_time": {strconv.Itoa(extended)}, "num": {"370"},
	}
	historical := from != 0 || to != 0
	if historical {
		path += "/history-kline"
		boundary := time.Now()
		if to != 0 {
			boundary = time.UnixMilli(to - 1)
		}
		zone := nyZone
		if !intradayFutuResolution(resolution) {
			zone = time.UTC
		}
		boundary = boundary.In(zone)
		if intradayFutuResolution(resolution) {
			boundary = boundary.AddDate(0, 0, 1)
		}
		query.Set("end", boundary.Format("2006-01-02"))
	} else {
		path += "/cur-kline"
	}
	var out []futuBar
	var previousOldest int64
	seen := make(map[string]bool)
	for page := 0; page < 160; page++ {
		var data futuKlinePage
		result, err := c.rest.call(ctx, c.creds, http.MethodGet, path, query, nil, &data)
		if err != nil {
			return nil, err
		}
		if data.List == nil || data.Precision < 0 || data.Precision > 18 {
			return nil, errors.New("富途 K 线响应格式无效")
		}
		oldest, rawOldest := int64(0), int64(0)
		for _, row := range data.List {
			if !historical {
				row.Open, row.High, row.Low, row.Close = row.CurrentOpen, row.CurrentHigh, row.CurrentLow, row.CurrentClose
			}
			bar, ok := normalizeFutuBar(resolution, row.Time, row.Date, row.Open, row.High, row.Low, row.Close, row.Volume/math.Pow10(data.Precision))
			if !ok {
				return nil, errors.New("富途 K 线数据无效")
			}
			if oldest == 0 || bar.Time < oldest {
				oldest = bar.Time
			}
			if rawOldest == 0 || row.Time < rawOldest {
				rawOldest = row.Time
			}
			if (from == 0 || bar.Time >= from) && (to == 0 || bar.Time < to) {
				out = append(out, bar)
			}
		}
		if !historical || from == 0 || (oldest > 0 && oldest <= from) {
			return out, nil
		}
		if oldest == 0 {
			if result.Pagination.HasMore {
				return nil, errors.New("富途 K 线续页未返回数据")
			}
			return out, nil
		}
		if previousOldest > 0 && rawOldest >= previousOldest {
			return nil, errors.New("富途 K 线分页未推进")
		}
		previousOldest = rawOldest
		query.Del("end")
		query.Del("next_time")
		query.Del("page_token")
		if result.Pagination.HasMore && result.Pagination.Token != "" {
			token := result.Pagination.Token
			if seen[token] {
				return nil, errors.New("富途 K 线分页令牌重复")
			}
			seen[token] = true
			query.Set("page_token", token)
		} else if data.Next > 0 {
			query.Set("next_time", strconv.FormatInt(data.Next, 10))
		} else if len(data.List) >= pageSize {
			query.Set("next_time", strconv.FormatInt(rawOldest-1000, 10))
		} else if !result.Pagination.HasMore {
			return out, nil
		} else {
			return nil, errors.New("富途 K 线分页缺少游标")
		}
	}
	return nil, errors.New("富途 K 线分页超过查询上限")
}

type futuHistoryKey struct {
	symbol, series string
	from, to       int64
}

func (g *futuGateway) kline(ctx context.Context, symbol, resolution, session string, from, to int64, requireHistory bool) ([]futuBar, error) {
	if from < 0 || to < 0 || (to > 0 && to <= from) || (requireHistory && (from == 0 || to == 0)) {
		return nil, errors.New("历史行情范围无效")
	}
	c, err := g.market(ctx, session == "night" || session == "equity24h")
	if err != nil {
		return nil, err
	}
	key := futuHistoryKey{symbol, "webapi:none:" + session + ":" + resolution, from, to}
	if from > 0 && to > 0 {
		c.historyMu.Lock()
		cached := time.Now().Before(c.history[key])
		c.historyMu.Unlock()
		if cached {
			return g.cachedBars(ctx, c, key)
		}
	}
	if _, err := c.requireEquities(ctx, []string{symbol}); err != nil {
		return nil, err
	}
	extended := 0
	switch session {
	case "extended", "premarket", "postmarket", "equity24h":
		extended = 1
	case "night":
		extended = 2
	}
	querySession := session
	if session == "equity24h" {
		querySession = "extended"
	}
	bars, err := c.sessionBars(ctx, symbol, resolution, from, to, extended)
	if err != nil {
		return nil, err
	}
	bars = filterFutuBars(bars, querySession, resolution)
	if session == "equity24h" {
		night, err := c.sessionBars(ctx, symbol, resolution, from, to, 2)
		if err != nil {
			return nil, err
		}
		bars = append(bars, filterFutuBars(night, "night", resolution)...)
	}
	byTime := make(map[int64]futuBar, len(bars))
	for _, bar := range bars {
		byTime[bar.Time] = bar
	}
	bars = make([]futuBar, 0, len(byTime))
	for _, bar := range byTime {
		bars = append(bars, bar)
	}
	slices.SortFunc(bars, func(a, b futuBar) int {
		if a.Time < b.Time {
			return -1
		}
		if a.Time > b.Time {
			return 1
		}
		return 0
	})
	if from > 0 && to > 0 {
		if err := g.cacheBars(ctx, c, key, bars); err != nil {
			return nil, err
		}
	} else if !g.marketCurrent(c) {
		return nil, errors.New("富途配置已变更，请重试")
	}
	return bars, nil
}

func (g *futuGateway) marketCurrent(c *futuMarket) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.config == c
}

func (g *futuGateway) cachedBars(ctx context.Context, c *futuMarket, key futuHistoryKey) ([]futuBar, error) {
	rows, err := g.deps.queries.ListFutuBars(ctx, investmentsqlc.ListFutuBarsParams{
		Symbol: key.symbol, Resolution: key.series, TimeMs: key.from, TimeMs_2: key.to,
	})
	if err != nil {
		return nil, err
	}
	if !g.marketCurrent(c) {
		return nil, errors.New("富途配置已变更，请重试")
	}
	bars := make([]futuBar, 0, len(rows))
	for _, row := range rows {
		bars = append(bars, futuBar{row.TimeMs, row.Open, row.High, row.Low, row.Close, row.Volume})
	}
	return bars, nil
}

func (g *futuGateway) cacheBars(ctx context.Context, c *futuMarket, key futuHistoryKey, bars []futuBar) error {
	g.connectMu.Lock()
	defer g.connectMu.Unlock()
	if !g.marketCurrent(c) {
		return errors.New("富途配置已变更，请重试")
	}
	tx, err := g.deps.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := g.deps.queries.WithTx(tx)
	if err := q.DeleteFutuBarRange(ctx, investmentsqlc.DeleteFutuBarRangeParams{
		Symbol: key.symbol, Resolution: key.series, TimeMs: key.from, TimeMs_2: key.to,
	}); err != nil {
		return err
	}
	for _, bar := range bars {
		if err := q.UpsertFutuBar(ctx, investmentsqlc.UpsertFutuBarParams{
			Symbol: key.symbol, Resolution: key.series, TimeMs: bar.Time, Open: bar.Open, High: bar.High, Low: bar.Low, Close: bar.Close, Volume: bar.Volume,
		}); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	c.historyMu.Lock()
	defer c.historyMu.Unlock()
	if len(c.history) >= 128 {
		clear(c.history)
	}
	c.history[key] = time.Now().Add(5 * time.Second)
	return nil
}
