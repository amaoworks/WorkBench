package news

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"workbench/internal/contracts"
	"workbench/internal/foundation/httpapi"
	"workbench/internal/modules/news/sqlc"
)

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusBadRequest
	if errors.Is(err, contracts.ErrUnauthenticated) {
		status = http.StatusUnauthorized
	}
	if errors.Is(err, sql.ErrNoRows) {
		status = http.StatusNotFound
		err = errors.New("资讯记录不存在")
	}
	if errors.Is(err, contracts.ErrAIUnavailable) {
		status = http.StatusServiceUnavailable
		err = errors.New("AI 未启用")
	}
	if errors.Is(err, ErrAILimit) {
		status = http.StatusTooManyRequests
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		status = http.StatusRequestTimeout
		err = errors.New("资讯操作已取消或超时")
	}
	httpapi.Error(w, status, "news_operation_failed", err.Error())
}
func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	if httpapi.Decode(w, r, target, 64*1024) != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "资讯请求格式无效")
		return false
	}
	return true
}
func (m *Module) listSourcesHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Sources(r.Context())
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, map[string]any{"items": v})
}
func (m *Module) saveSourceHTTP(w http.ResponseWriter, r *http.Request) {
	var in SourceInput
	if !decode(w, r, &in) {
		return
	}
	v, e := m.SaveSource(r.Context(), r.PathValue("id"), in)
	if e != nil {
		writeError(w, e)
		return
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	httpapi.Write(w, status, v)
}
func (m *Module) deleteSourceHTTP(w http.ResponseWriter, r *http.Request) {
	if e := m.DeleteSource(r.Context(), r.PathValue("id")); e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 204, nil)
}
func (m *Module) refreshSourceHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.RefreshSource(r.Context(), r.PathValue("id"))
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) refreshHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Refresh(r.Context(), false)
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) listRulesHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Rules(r.Context())
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, map[string]any{"items": v})
}
func (m *Module) saveRuleHTTP(w http.ResponseWriter, r *http.Request) {
	var in RuleInput
	if !decode(w, r, &in) {
		return
	}
	v, e := m.SaveRule(r.Context(), r.PathValue("id"), in)
	if e != nil {
		writeError(w, e)
		return
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	httpapi.Write(w, status, v)
}
func (m *Module) deleteRuleHTTP(w http.ResponseWriter, r *http.Request) {
	if e := m.DeleteRule(r.Context(), r.PathValue("id")); e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 204, nil)
}
func (m *Module) settingsHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Settings(r.Context())
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) saveSettingsHTTP(w http.ResponseWriter, r *http.Request) {
	var in Settings
	if !decode(w, r, &in) {
		return
	}
	v, e := m.SaveSettings(r.Context(), in)
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) statsHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Stats(r.Context())
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) articleHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Article(r.Context(), r.PathValue("id"))
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) analyzeHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.Analyze(r.Context(), r.PathValue("id"))
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
func (m *Module) updateArticleHTTP(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Read    *bool `json:"read"`
		Starred *bool `json:"starred"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Read == nil && in.Starred == nil {
		writeError(w, errors.New("请选择已读或收藏状态"))
		return
	}
	id := r.PathValue("id")
	err := m.mutate(r.Context(), "news.article.changed", id, func(q *newssqlc.Queries) error {
		if _, err := q.GetArticle(r.Context(), newssqlc.GetArticleParams{UserID: contracts.UserID(r.Context()), ID: id}); err != nil {
			return err
		}
		if in.Read != nil {
			if err := q.SetArticleRead(r.Context(), newssqlc.SetArticleReadParams{UserID: contracts.UserID(r.Context()), ID: id, IsRead: bit(*in.Read)}); err != nil {
				return err
			}
		}
		if in.Starred != nil {
			if err := q.SetArticleStarred(r.Context(), newssqlc.SetArticleStarredParams{UserID: contracts.UserID(r.Context()), ID: id, Starred: bit(*in.Starred)}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		writeError(w, err)
		return
	}
	m.articleHTTP(w, r)
}
func pageParams(r *http.Request, def int) (pageCursor, int, error) {
	c, err := decodeCursor(r.URL.Query().Get("cursor"))
	if err != nil {
		return c, 0, err
	}
	n := def
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err = strconv.Atoi(raw)
		if err != nil || n < 1 || n > 100 {
			return c, 0, errors.New("分页条数应为 1 至 100")
		}
	}
	return c, n, nil
}

type articleListParams struct {
	Compact                  bool
	Search, SourceID, Topic  string
	Unread, Starred, Matched bool
	Cursor                   string
	Limit                    int
}

type articleListPage struct {
	Items      []Article `json:"items"`
	NextCursor string    `json:"nextCursor,omitempty"`
}

func (m *Module) articles(ctx context.Context, params articleListParams) (articleListPage, error) {
	if _, err := contracts.RequireUserID(ctx); err != nil {
		return articleListPage{}, err
	}

	cursor, err := decodeCursor(params.Cursor)
	if err != nil {
		return articleListPage{}, err
	}
	if params.Limit < 1 || params.Limit > 100 {
		return articleListPage{}, errors.New("分页条数应为 1 至 100")
	}
	search := strings.TrimSpace(params.Search)
	if len(search) > 500 {
		return articleListPage{}, errors.New("搜索词过长")
	}
	rows, err := m.q.ListArticlesPage(ctx, newssqlc.ListArticlesPageParams{Compact: bit(params.Compact), UserID: contracts.UserID(ctx), Search: search, Pattern: escapedPattern(search), SourceID: params.SourceID, Topic: params.Topic,
		Unread: bit(params.Unread), Starred: bit(params.Starred), Matched: bit(params.Matched),
		CursorTime: cursor.Time, CursorID: cursor.ID, PageLimit: int64(params.Limit + 1),
	})
	if err != nil {
		return articleListPage{}, err
	}
	out := articleListPage{Items: []Article{}}
	if len(rows) > params.Limit {
		rows = rows[:params.Limit]
		last := rows[params.Limit-1]
		out.NextCursor = encodeCursor(last.PublishedAt, last.ID)
	}
	for _, row := range rows {
		out.Items = append(out.Items, articleFields(newssqlc.NewsArticle(row)))
	}
	if !params.Compact && len(rows) > 0 {
		ids := make([]string, len(rows))
		index := make(map[string]int, len(rows))
		for i, row := range rows {
			ids[i], index[row.ID] = row.ID, i
		}
		origins, err := m.q.ListArticleOrigins(ctx, newssqlc.ListArticleOriginsParams{UserID: contracts.UserID(ctx), Ids: ids})
		if err != nil {
			return articleListPage{}, err
		}
		for _, o := range origins {
			item := &out.Items[index[o.ArticleID]]
			item.Origins = append(item.Origins, Origin{SourceID: o.SourceID, SourceName: o.SourceName, URL: o.Url})
		}
	}
	return out, nil
}

type articleSummary struct {
	ID              string    `json:"id"`
	Title           string    `json:"title"`
	SourceName      string    `json:"sourceName"`
	Topic           string    `json:"topic"`
	PublishedAt     time.Time `json:"publishedAt"`
	Read            bool      `json:"read"`
	Starred         bool      `json:"starred"`
	Matched         bool      `json:"matched"`
	TranslatedTitle string    `json:"translatedTitle"`
}

func (m *Module) listArticlesHTTP(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit := 30
	if raw := query.Get("limit"); raw != "" {
		var err error
		limit, err = strconv.Atoi(raw)
		if err != nil {
			writeError(w, errors.New("分页条数应为 1 至 100"))
			return
		}
	}
	compact := query.Get("view") == "compact"
	out, e := m.articles(r.Context(), articleListParams{
		Compact: compact,
		Search:  query.Get("q"), SourceID: query.Get("sourceId"), Topic: query.Get("topic"),
		Unread: query.Get("unread") == "true", Starred: query.Get("starred") == "true", Matched: query.Get("matched") == "true",
		Cursor: query.Get("cursor"), Limit: limit,
	})
	if e != nil {
		writeError(w, e)
		return
	}
	if compact {
		items := make([]articleSummary, 0, len(out.Items))
		for _, a := range out.Items {
			items = append(items, articleSummary{
				ID: a.ID, Title: a.Title, TranslatedTitle: a.TranslatedTitle,
				SourceName: a.SourceName, Topic: a.Topic, PublishedAt: a.PublishedAt,
				Read: a.Read, Starred: a.Starred, Matched: a.Matched,
			})
		}
		httpapi.Write(w, 200, struct {
			Items      []articleSummary `json:"items"`
			NextCursor string           `json:"nextCursor,omitempty"`
		}{items, out.NextCursor})
		return
	}
	httpapi.Write(w, 200, out)
}

func (m *Module) listTopicsHTTP(w http.ResponseWriter, r *http.Request) {
	userID, err := contracts.RequireUserID(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	topics, err := m.q.ListTopics(r.Context(), userID)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.Write(w, 200, map[string][]string{"items": topics})
}

func (m *Module) listDigestsHTTP(w http.ResponseWriter, r *http.Request) {
	c, n, e := pageParams(r, 20)
	if e != nil {
		writeError(w, e)
		return
	}
	rows, e := m.q.ListDigestsPage(r.Context(), newssqlc.ListDigestsPageParams{UserID: contracts.UserID(r.Context()), CursorTime: c.Time, CursorID: c.ID, PageLimit: int64(n + 1)})
	if e != nil {
		writeError(w, e)
		return
	}
	out := struct {
		Items      []Digest `json:"items"`
		NextCursor string   `json:"nextCursor,omitempty"`
	}{Items: []Digest{}}
	if len(rows) > n {
		rows = rows[:n]
		last := rows[n-1]
		out.NextCursor = encodeCursor(last.CreatedAt, last.ID)
	}
	for _, v := range rows {
		d, e := digestDTO(v)
		if e != nil {
			writeError(w, e)
			return
		}
		out.Items = append(out.Items, d)
	}
	httpapi.Write(w, 200, out)
}
func (m *Module) createDigestHTTP(w http.ResponseWriter, r *http.Request) {
	var in DigestInput
	if !decode(w, r, &in) {
		return
	}
	v, e := m.CreateDigest(r.Context(), in, "")
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 201, v)
}
func (m *Module) pushDigestHTTP(w http.ResponseWriter, r *http.Request) {
	v, e := m.PushDigest(r.Context(), r.PathValue("id"))
	if e != nil {
		writeError(w, e)
		return
	}
	httpapi.Write(w, 200, v)
}
