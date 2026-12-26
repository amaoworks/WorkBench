package app

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"workbench/internal/capabilities/notifications"
	"workbench/internal/contracts"
	"workbench/internal/foundation/auth"
	"workbench/internal/foundation/httpapi"
	"workbench/internal/foundation/modules"
)

func openRoutes(bindings []builtinBinding, registry *modules.Registry) ([]contracts.OpenRoute, error) {
	var routes []contracts.OpenRoute
	seen := map[string]bool{}
	for _, b := range bindings {
		provider, ok := b.module.(contracts.ModuleOpenAPIProvider)
		if !ok {
			continue
		}
		for _, route := range provider.OpenRoutes() {
			want := string(b.id) + ":read"
			if route.Method != "GET" {
				want = string(b.id) + ":write"
			}
			if !auth.KnownScope(route.Scope) || route.Scope != want || !strings.HasPrefix(route.Pattern, "/") || route.Handler == nil {
				return nil, fmt.Errorf("invalid open route for %s: %s %s", b.id, route.Method, route.Pattern)
			}
			route.Pattern = "/api/v1/" + string(b.id) + route.Pattern
			key := route.Method + " " + route.Pattern
			if seen[key] {
				return nil, fmt.Errorf("duplicate open route %s", key)
			}
			seen[key] = true
			route.Handler = registry.Gate(b.id, route.Handler)
			routes = append(routes, route)
		}
	}
	return routes, nil
}

func registerOpen(router chi.Router, routes []contracts.OpenRoute, h *notifications.HTTPHandler) {
	bind := func(method, path, scope string, handler http.Handler) {
		router.MethodFunc(method, path, func(w http.ResponseWriter, r *http.Request) {
			if auth.RequireScope(w, r, scope) {
				handler.ServeHTTP(w, r)
			}
		})
	}
	for _, route := range routes {
		bind(route.Method, route.Pattern, route.Scope, route.Handler)
	}
	const root = "/api/v1/notifications"
	bind("GET", root, "notifications:read", http.HandlerFunc(h.List))
	bind("GET", root+"/unread-count", "notifications:read", http.HandlerFunc(h.UnreadCount))
	bind("PUT", root+"/read", "notifications:write", http.HandlerFunc(h.MarkRead))
	bind("PUT", root+"/read-all", "notifications:write", http.HandlerFunc(h.MarkAllRead))
	bind("PUT", root+"/archive", "notifications:write", http.HandlerFunc(h.Archive))
	bind("POST", root, "notifications:write", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.Push(w, r, auth.CredentialID(r.Context())) }))
	missing := func(w http.ResponseWriter, r *http.Request) { httpapi.Error(w, 404, "not_found", "unknown API route") }
	router.HandleFunc("/api/v1", missing)
	router.HandleFunc("/api/v1/*", missing)
}
