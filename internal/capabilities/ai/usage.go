package ai

import (
	"context"
	"math"
	"net/http"
	"strconv"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func addUsage(dst *contracts.AIUsage, u contracts.AIUsage) {
	dst.InputTokens += u.InputTokens
	dst.OutputTokens += u.OutputTokens
	dst.CacheReadTokens += u.CacheReadTokens
	dst.CacheWriteTokens += u.CacheWriteTokens
	if u.Cost != nil {
		if dst.Cost == nil {
			dst.Cost = new(float64)
		}
		*dst.Cost += *u.Cost
	}
}

func (r *Runtime) record(ctx context.Context, uid string, req request, feature string, u contracts.AIUsage, failed bool) error {
	if r.queries == nil {
		return nil
	}
	row := dbsqlc.RecordAIUsageDailyParams{
		UserID: uid, Day: time.Now().UTC().Format(time.DateOnly),
		Api: req.API, Model: req.Model, Feature: feature, Requests: 1,
		InputTokens: u.InputTokens, OutputTokens: u.OutputTokens,
		CacheReadTokens: u.CacheReadTokens, CacheWriteTokens: u.CacheWriteTokens,
	}
	if failed {
		row.Failures = 1
	}
	if u.Cost != nil {
		row.PricedRequests = 1
		row.CostMicrousd = int64(math.Round(*u.Cost * 1e6))
	}
	return r.queries.RecordAIUsageDaily(context.WithoutCancel(ctx), row)
}

type totals struct {
	Requests int64    `json:"requests"`
	Failures int64    `json:"failures"`
	Input    int64    `json:"inputTokens"`
	Output   int64    `json:"outputTokens"`
	Read     int64    `json:"cacheReadTokens"`
	Write    int64    `json:"cacheWriteTokens"`
	Cost     *float64 `json:"costUsd,omitempty"`
	micros   int64
}

func (t *totals) add(v dbsqlc.AiUsageDaily) {
	t.Requests += v.Requests
	t.Failures += v.Failures
	t.Input += v.InputTokens
	t.Output += v.OutputTokens
	t.Read += v.CacheReadTokens
	t.Write += v.CacheWriteTokens
	if v.PricedRequests > 0 {
		t.micros += v.CostMicrousd
		cost := float64(t.micros) / 1e6
		t.Cost = &cost
	}
}

func (r *Runtime) Usage(w http.ResponseWriter, req *http.Request) {
	uid, err := contracts.RequireUserID(req.Context())
	if err != nil {
		httpapi.Error(w, 401, "unauthorized", "请登录")
		return
	}
	days := 30
	if req.URL.Query().Has("days") {
		days, err = strconv.Atoi(req.URL.Query().Get("days"))
		if err != nil || days < 1 || days > 90 {
			httpapi.Error(w, 400, "invalid_days", "请选择 1 至 90 天")
			return
		}
	}
	rows, err := r.queries.ListAIUsageDaily(req.Context(), dbsqlc.ListAIUsageDailyParams{UserID: uid, Day: time.Now().UTC().AddDate(0, 0, 1-days).Format(time.DateOnly)})
	if err != nil {
		httpapi.Error(w, 500, "usage_failed", "无法读取 AI 用量")
		return
	}
	type model struct {
		API   string `json:"api"`
		Model string `json:"model"`
		totals
	}
	type feature struct {
		Feature string `json:"feature"`
		totals
	}
	var total totals
	models := []model{}
	features := []*feature{}
	byFeature := map[string]*feature{}
	for _, v := range rows {
		total.add(v)
		if len(models) == 0 || models[len(models)-1].API != v.Api || models[len(models)-1].Model != v.Model {
			models = append(models, model{API: v.Api, Model: v.Model})
		}
		models[len(models)-1].add(v)
		if byFeature[v.Feature] == nil {
			f := &feature{Feature: v.Feature}
			features = append(features, f)
			byFeature[v.Feature] = f
		}
		byFeature[v.Feature].add(v)
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, 200, map[string]any{"days": days, "totals": total, "byModel": models, "byFeature": features})
}
