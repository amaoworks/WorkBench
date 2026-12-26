package auth

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"

	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

var scopes = []string{"investment:read", "news:read", "notifications:read", "notifications:write", "todo:read", "todo:write"}

func KnownScope(value string) bool { return slices.Contains(scopes, value) }
func canonical(values, allowed []string) string {
	slices.Sort(values)
	for _, v := range values {
		if !slices.Contains(allowed, v) {
			return ""
		}
	}
	return strings.Join(slices.Compact(values), " ")
}

const (
	browserRoute = iota
	machineRoute
	resourceRoute
)
const metadata = "/.well-known/oauth-protected-resource"
const serverMetadata = "/.well-known/oauth-authorization-server"

func classify(r *http.Request) int {
	p := r.URL.Path
	if p == "/mcp" || p == "/api/v1" || strings.HasPrefix(p, "/api/v1/") {
		return resourceRoute
	}
	if r.Method == "GET" && (p == metadata || p == metadata+"/mcp" || p == metadata+"/api/v1" || p == serverMetadata) {
		return machineRoute
	}
	if r.Method == "POST" && (p == "/oauth/register" || p == "/oauth/token" || p == "/oauth/revoke") {
		return machineRoute
	}
	return browserRoute
}

func (s *Service) origin(r *http.Request) string {
	if s.publicURL != "" {
		return s.publicURL
	}
	return "http://" + r.Host
}

func (s *Service) authContext() string {
	if s.oidc != nil {
		return "oidc:" + s.oidc.issuer + ":" + s.oidc.oauth.ClientID
	}
	return string(s.mode)
}

type externalKey struct{}
type credential struct{ kind, id, client, user, scope, required string }

func CredentialID(ctx context.Context) string {
	c, _ := ctx.Value(externalKey{}).(*credential)
	if c == nil {
		return ""
	}
	return c.id
}

func HasScope(ctx context.Context, scope string) bool {
	c, _ := ctx.Value(externalKey{}).(*credential)
	return c != nil && slices.Contains(strings.Fields(c.scope), scope)
}

func RequireScope(w http.ResponseWriter, r *http.Request, scope string) bool {
	if c, ok := r.Context().Value(externalKey{}).(*credential); ok {
		c.required = scope
	}
	if HasScope(r.Context(), scope) {
		return true
	}
	w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer error="insufficient_scope", scope="%s"`, scope))
	httpapi.Error(w, 403, "insufficient_scope", "insufficient scope")
	return false
}

func (s *Service) external(w http.ResponseWriter, r *http.Request, next http.Handler) {
	w.Header().Set("Cache-Control", "no-store")
	out := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
	c, err := s.authenticateExternal(r)
	if err != nil {
		c = credential{kind: "anonymous"}
	}
	defer func() {
		pattern := "unmatched"
		if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
			pattern = rc.RoutePattern()
		}
		status := out.Status()
		if status == 0 {
			status = 200
		}
		if err := s.queries.LogAccess(context.WithoutCancel(r.Context()), db.LogAccessParams{
			ID: uuid.NewString(), UserID: sql.NullString{String: c.user, Valid: c.user != ""}, Method: r.Method,
			RoutePattern: pattern, Scope: c.required, PrincipalKind: c.kind, TokenID: c.id, ClientID: c.client,
			Status: int64(status), CreatedAt: s.now().UnixMilli(),
		}); err != nil {
			s.logger.Error("could not record external API access")
		}
	}()
	if err != nil {
		suffix := ""
		if r.URL.Path != "/mcp" {
			suffix = "/api/v1"
		}
		challenge := `Bearer resource_metadata="` + s.origin(r) + metadata + suffix + `"`
		if len(r.Header.Values("Authorization")) > 0 {
			challenge += `, error="invalid_token"`
		}
		w.Header().Set("WWW-Authenticate", challenge)
		httpapi.Error(out, 401, "invalid_token", "bearer token required")
		return
	}
	ctx := contracts.WithPrincipal(r.Context(), contracts.Principal{UserID: c.user, Role: contracts.RoleUser})
	next.ServeHTTP(out, r.WithContext(context.WithValue(ctx, externalKey{}, &c)))
}

func timestamp(ms int64) sql.NullInt64 { return sql.NullInt64{Int64: ms, Valid: true} }
func (s *Service) authenticateExternal(r *http.Request) (credential, error) {
	var c credential
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(r.Header.Values("Cookie")) != 0 || len(r.Header.Values("Authorization")) != 1 || len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return c, errInvalidToken
	}
	ctx := r.Context()
	now := s.now().UnixMilli()
	hash := tokenHash(parts[1])
	var version int64
	var mode string
	var last sql.NullInt64
	switch {
	case strings.HasPrefix(parts[1], "wb_pat_"):
		p, err := s.queries.GetPAT(ctx, hash)
		if err != nil || p.ExpiresAt.Valid && p.ExpiresAt.Int64 <= now {
			return c, errInvalidToken
		}
		c = credential{kind: "pat", id: p.ID, user: p.UserID, scope: p.Scope}
		version, mode, last = p.CredentialVersion, p.AuthContext, p.LastUsedAt
	case strings.HasPrefix(parts[1], "wb_at_"):
		g, err := s.queries.GrantByAccess(ctx, sql.NullString{String: hash, Valid: true})
		audience := s.origin(r) + "/api/v1"
		if r.URL.Path == "/mcp" {
			audience = s.origin(r) + "/mcp"
		}
		if err != nil || g.Resource != audience || g.RevokedAt.Valid || g.ExpiresAt <= now || g.AccessExpiresAt.Int64 <= now {
			return c, errInvalidToken
		}
		c = credential{kind: "oauth", id: g.ID, user: g.UserID, client: g.ClientID, scope: g.Scope}
		version, mode, last = g.CredentialVersion, g.AuthContext, g.LastUsedAt
	default:
		return c, errInvalidToken
	}
	u, err := s.queries.GetAuthUser(ctx, c.user)
	if err != nil || u.Status != "active" || u.MustChangePassword != 0 || u.CredentialVersion != version || mode != s.authContext() {
		return c, errInvalidToken
	}
	if !last.Valid || last.Int64 <= now-60000 {
		if c.kind == "pat" {
			err = s.queries.TouchPAT(ctx, db.TouchPATParams{ID: c.id, LastUsedAt: timestamp(now), Cutoff: timestamp(now - 60000)})
		} else {
			err = s.queries.TouchGrant(ctx, db.TouchGrantParams{ID: c.id, LastUsedAt: timestamp(now), Cutoff: timestamp(now - 60000)})
		}
	}
	return c, err
}

func (s *Service) BrowserOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if DeviceSessionID(r) != "" || s.sessions.GetString(r.Context(), "deviceSessionID") != "" {
			httpapi.Error(w, 403, "browser_required", "browser session required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Service) Management(r chi.Router) {
	r.Get("/api/settings/tokens", s.tokens)
	r.Post("/api/settings/tokens", s.createPAT)
	r.Get("/api/settings/tokens/access-log", s.accessLog)
	r.Delete("/api/settings/tokens/{id}", s.revokeExternal)
	r.Get("/api/oauth/authorize", s.authorize)
	r.Post("/api/oauth/authorize", s.authorize)
	r.Get("/api/oauth/grants", s.grants)
	r.Delete("/api/oauth/grants/{id}", s.revokeExternal)
	r.Delete("/api/oauth/clients/{id}", s.revokeExternal)
	r.With(s.RequireAdmin).Get("/api/admin/oauth/clients", s.clients)
	r.With(s.RequireAdmin).Delete("/api/admin/oauth/clients/{id}", s.revokeExternal)
}

func (s *Service) revokeExternal(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := r.PathValue("id")
	uid := contracts.UserID(ctx)
	now := timestamp(s.now().UnixMilli())
	var err error
	switch {
	case strings.HasPrefix(r.URL.Path, "/api/admin/"):
		err = s.queries.RevokeClient(ctx, db.RevokeClientParams{ID: id, RevokedAt: now})
	case strings.HasPrefix(r.URL.Path, "/api/oauth/clients/"):
		err = s.queries.RevokeClientGrants(ctx, db.RevokeClientGrantsParams{UserID: uid, ClientID: id, RevokedAt: now})
	case strings.HasPrefix(r.URL.Path, "/api/oauth/grants/"):
		err = s.queries.RevokeGrant(ctx, db.RevokeGrantParams{UserID: uid, ID: id, RevokedAt: now})
	default:
		err = s.queries.RevokePAT(ctx, db.RevokePATParams{UserID: uid, ID: id, RevokedAt: now})
	}
	if err != nil {
		tokenFailed(w)
		return
	}
	w.WriteHeader(204)
}

func optionalDate(v sql.NullInt64) *time.Time {
	if !v.Valid {
		return nil
	}
	t := time.UnixMilli(v.Int64).UTC()
	return &t
}

func (s *Service) tokens(w http.ResponseWriter, r *http.Request) {
	rows, err := s.queries.ListPATs(r.Context(), contracts.UserID(r.Context()))
	if err != nil {
		tokenFailed(w)
		return
	}
	items := []any{}
	for _, p := range rows {
		items = append(items, map[string]any{
			"id":         p.ID,
			"name":       p.Name,
			"scopes":     strings.Fields(p.Scope),
			"createdAt":  time.UnixMilli(p.CreatedAt).UTC(),
			"expiresAt":  optionalDate(p.ExpiresAt),
			"lastUsedAt": optionalDate(p.LastUsedAt),
		})
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

func (s *Service) createPAT(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name      string
		Scopes    []string
		ExpiresAt *time.Time
	}
	if httpapi.Decode(w, r, &input, 8192) != nil {
		httpapi.Error(w, 400, "invalid_request", "invalid token settings")
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	scope := canonical(input.Scopes, scopes)
	if input.Name == "" || len(input.Name) > 120 || scope == "" || input.ExpiresAt != nil && !input.ExpiresAt.After(s.now()) {
		httpapi.Error(w, 400, "invalid_request", "invalid token settings")
		return
	}
	ctx := r.Context()
	u, err := s.requestUser(r)
	if err != nil || u.MustChangePassword != 0 {
		invalidToken(w)
		return
	}
	token, err := randomToken()
	if err != nil {
		tokenFailed(w)
		return
	}
	token = "wb_pat_" + token
	p := db.CreatePATParams{
		ID: uuid.NewString(), Name: input.Name, UserID: u.ID, TokenHash: tokenHash(token), Scope: scope,
		CreatedAt: s.now().UnixMilli(), AuthContext: s.authContext(), CredentialVersion: u.CredentialVersion,
	}
	if input.ExpiresAt != nil {
		p.ExpiresAt = timestamp(input.ExpiresAt.UnixMilli())
	}
	if s.queries.CreatePAT(ctx, p) != nil {
		tokenFailed(w)
		return
	}
	writeJSON(w, 201, map[string]string{"id": p.ID, "token": token})
}

func (s *Service) accessLog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	p := db.ListAccessParams{UserID: sql.NullString{String: contracts.UserID(r.Context()), Valid: true}, Stamp: math.MaxInt64, PageSize: int64(limit + 1)}
	if raw := q.Get("cursor"); raw != "" {
		stamp, id, _ := strings.Cut(raw, ".")
		var err error
		p.Stamp, err = strconv.ParseInt(stamp, 10, 64)
		if err != nil || id == "" {
			httpapi.Error(w, 400, "invalid_cursor", "invalid cursor")
			return
		}
		p.CursorID = id
	}
	rows, err := s.queries.ListAccess(r.Context(), p)
	if err != nil {
		tokenFailed(w)
		return
	}
	items := []any{}
	page := map[string]any{}
	for i, a := range rows {
		if i == limit {
			last := rows[i-1]
			page["nextCursor"] = fmt.Sprintf("%d.%s", last.CreatedAt, last.ID)
			break
		}
		items = append(items, map[string]any{
			"id":            a.ID,
			"method":        a.Method,
			"routePattern":  a.RoutePattern,
			"scope":         a.Scope,
			"principalKind": a.PrincipalKind,
			"tokenId":       a.TokenID,
			"clientId":      a.ClientID,
			"status":        a.Status,
			"createdAt":     time.UnixMilli(a.CreatedAt).UTC(),
		})
	}
	page["items"] = items
	writeJSON(w, 200, page)
}
