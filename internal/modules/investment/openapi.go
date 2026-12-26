package investment

import (
	"workbench/internal/contracts"
)

func (m *Module) OpenRoutes() []contracts.OpenRoute {
	return []contracts.OpenRoute{
		{Method: "GET", Pattern: "/positions", Scope: "investment:read", Handler: m.personalHTTP((*Module).getPositions)},
		{Method: "GET", Pattern: "/orders", Scope: "investment:read", Handler: m.personalHTTP((*Module).getOrders)},
		{Method: "GET", Pattern: "/monitor", Scope: "investment:read", Handler: m.personalHTTP((*Module).getPriceMonitor)},
	}
}
