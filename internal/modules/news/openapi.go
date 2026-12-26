package news

import (
	"workbench/internal/contracts"
)

func (m *Module) OpenRoutes() []contracts.OpenRoute {
	return []contracts.OpenRoute{
		{Method: "GET", Pattern: "/topics", Scope: "news:read", Handler: m.operationHandler(m.listTopicsHTTP)},
		{Method: "GET", Pattern: "/articles", Scope: "news:read", Handler: m.operationHandler(m.listArticlesHTTP)},
		{Method: "GET", Pattern: "/articles/{id}", Scope: "news:read", Handler: m.operationHandler(m.articleHTTP)},
		{Method: "GET", Pattern: "/digests", Scope: "news:read", Handler: m.operationHandler(m.listDigestsHTTP)},
	}
}
