package news

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"workbench/internal/contracts"
	"workbench/internal/foundation/identity"
	"workbench/internal/modules/news/sqlc"
)

func (m *Module) Rules(ctx context.Context) ([]Rule, error) {
	if _, err := contracts.RequireUserID(ctx); err != nil {
		return nil, err
	}

	rows, err := m.q.ListRules(ctx, contracts.UserID(ctx))
	if err != nil {
		return nil, err
	}
	return rulesDTO(rows)
}
func cleanList(items []string, max int) ([]string, error) {
	if len(items) > max {
		return nil, errors.New("规则项目过多")
	}
	out := []string{}
	for _, s := range items {
		s = strings.TrimSpace(s)
		if len(s) > 200 {
			return nil, errors.New("规则关键词过长")
		}
		if s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out, nil
}
func (m *Module) SaveRule(ctx context.Context, id string, in RuleInput) (Rule, error) {
	if _, err := contracts.RequireUserID(ctx); err != nil {
		return Rule{}, err
	}

	in.Name = strings.TrimSpace(in.Name)
	in.Topic = strings.TrimSpace(in.Topic)
	if in.Name == "" || len(in.Name) > 200 || len(in.Topic) > 120 {
		return Rule{}, errors.New("规则名称或主题无效")
	}
	var err error
	in.IncludeKeywords, err = cleanList(in.IncludeKeywords, 100)
	if err != nil {
		return Rule{}, err
	}
	in.ExcludeKeywords, err = cleanList(in.ExcludeKeywords, 100)
	if err != nil {
		return Rule{}, err
	}
	in.SourceIDs, err = cleanList(in.SourceIDs, 100)
	if err != nil {
		return Rule{}, err
	}
	if id == "" {
		id, err = identity.New()
		if err != nil {
			return Rule{}, err
		}
	} else if _, err = m.q.GetRule(ctx, newssqlc.GetRuleParams{UserID: contracts.UserID(ctx), ID: id}); err != nil {
		return Rule{}, err
	}
	a, _ := json.Marshal(in.IncludeKeywords)
	b, _ := json.Marshal(in.ExcludeKeywords)
	c, _ := json.Marshal(in.SourceIDs)
	err = m.mutate(ctx, "news.rule.changed", id, func(q *newssqlc.Queries) error {
		for _, src := range in.SourceIDs {
			if _, e := q.GetSource(ctx, newssqlc.GetSourceParams{UserID: contracts.UserID(ctx), ID: src}); e != nil {
				return errors.New("规则包含不存在的来源")
			}
		}
		rows, e := q.ListRules(ctx, contracts.UserID(ctx))
		if e != nil {
			return e
		}
		if len(rows) >= 100 {
			if _, e = q.GetRule(ctx, newssqlc.GetRuleParams{UserID: contracts.UserID(ctx), ID: id}); errors.Is(e, sql.ErrNoRows) {
				return errors.New("最多添加 100 条关注规则")
			}
		}
		if e = q.SaveRule(ctx, newssqlc.SaveRuleParams{UserID: contracts.UserID(ctx), ID: id, Name: in.Name, IncludeJson: string(a), ExcludeJson: string(b), SourcesJson: string(c), Topic: in.Topic, Enabled: bit(in.Enabled)}); e != nil {
			return e
		}
		return m.rematch(ctx, q)
	})
	return Rule{ID: id, RuleInput: in}, err
}
func (m *Module) DeleteRule(ctx context.Context, id string) error {
	if _, err := contracts.RequireUserID(ctx); err != nil {
		return err
	}

	return m.mutate(ctx, "news.rule.deleted", id, func(q *newssqlc.Queries) error {
		n, err := q.DeleteRule(ctx, newssqlc.DeleteRuleParams{UserID: contracts.UserID(ctx), ID: id})
		if err != nil {
			return err
		}
		if n == 0 {
			return sql.ErrNoRows
		}
		return m.rematch(ctx, q)
	})
}
func matchArticle(title, content string, sourceIDs []string, baseTopic string, rules []Rule) (bool, string) {
	text := strings.ToLower(title + " " + content)
	active := 0
	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		active++
		if len(r.SourceIDs) > 0 && !slices.ContainsFunc(r.SourceIDs, func(id string) bool { return slices.Contains(sourceIDs, id) }) {
			continue
		}
		if slices.ContainsFunc(r.ExcludeKeywords, func(word string) bool { return strings.Contains(text, strings.ToLower(word)) }) {
			continue
		}
		if len(r.IncludeKeywords) > 0 && !slices.ContainsFunc(r.IncludeKeywords, func(word string) bool { return strings.Contains(text, strings.ToLower(word)) }) {
			continue
		}
		topic := baseTopic
		if r.Topic != "" {
			topic = r.Topic
		}
		return true, topic
	}
	return active == 0, baseTopic
}
func (m *Module) rematch(ctx context.Context, q *newssqlc.Queries) error {
	userID, err := contracts.RequireUserID(ctx)
	if err != nil {
		return err
	}
	rows, err := q.ListRules(ctx, userID)
	if err != nil {
		return err
	}
	rules, err := rulesDTO(rows)
	if err != nil {
		return err
	}
	after := ""
	for {
		articles, err := q.ListRematchArticles(ctx, newssqlc.ListRematchArticlesParams{UserID: userID, AfterID: after})
		if err != nil || len(articles) == 0 {
			return err
		}
		last := articles[len(articles)-1].ID
		origins, err := q.ListRematchOrigins(ctx, newssqlc.ListRematchOriginsParams{UserID: userID, AfterID: after, LastID: last})
		if err != nil {
			return err
		}
		for _, a := range articles {
			var ids []string
			topic := ""
			for len(origins) > 0 && origins[0].ArticleID == a.ID {
				o := origins[0]
				origins = origins[1:]
				ids = append(ids, o.SourceID)
				if topic == "" {
					topic = o.Topic
				}
			}
			matched, topic := matchArticle(a.Title, a.Content, ids, topic, rules)
			if a.Topic == topic && a.Matched == bit(matched) {
				continue
			}
			if err := q.SetArticleMatch(ctx, newssqlc.SetArticleMatchParams{UserID: userID, ID: a.ID, Topic: topic, Matched: bit(matched)}); err != nil {
				return err
			}
		}
		after = last
	}
}
