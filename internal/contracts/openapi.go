package contracts

import "net/http"

type OpenRoute struct {
	Method, Pattern, Scope string
	Handler                http.Handler
}
type ModuleOpenAPIProvider interface{ OpenRoutes() []OpenRoute }
