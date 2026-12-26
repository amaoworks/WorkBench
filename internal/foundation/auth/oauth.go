package auth

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

var methods = []string{"none", "client_secret_basic", "client_secret_post"}
var grantTypes = []string{"authorization_code", "refresh_token"}

func (s *Service) OAuthRoutes(r chi.Router) {
	for _, path := range []string{metadata, metadata + "/mcp", metadata + "/api/v1", serverMetadata} {
		r.Get(path, s.discover)
	}
	r.Post("/oauth/register", s.registerClient)
	r.Post("/oauth/token", s.exchange)
	r.Post("/oauth/revoke", s.exchange)
}

func (s *Service) discover(w http.ResponseWriter, r *http.Request) {
	o := s.origin(r)
	if r.URL.Path == serverMetadata {
		writeJSON(w, 200, map[string]any{
			"issuer":                                         o,
			"authorization_endpoint":                         o + "/oauth/authorize",
			"registration_endpoint":                          o + "/oauth/register",
			"token_endpoint":                                 o + "/oauth/token",
			"revocation_endpoint":                            o + "/oauth/revoke",
			"scopes_supported":                               scopes,
			"response_types_supported":                       []string{"code"},
			"grant_types_supported":                          grantTypes,
			"token_endpoint_auth_methods_supported":          methods,
			"revocation_endpoint_auth_methods_supported":     methods,
			"code_challenge_methods_supported":               []string{"S256"},
			"authorization_response_iss_parameter_supported": true,
		})
		return
	}
	resource := o + "/mcp"
	if r.URL.Path == metadata+"/api/v1" {
		resource = o + "/api/v1"
	}
	writeJSON(w, 200, map[string]any{
		"resource":                 resource,
		"authorization_servers":    []string{o},
		"bearer_methods_supported": []string{"header"},
		"scopes_supported":         scopes,
	})
}

func oauthError(w http.ResponseWriter, code string) {
	status := 400
	switch code {
	case "invalid_client":
		status = 401
		w.Header().Set("WWW-Authenticate", `Basic realm="oauth"`)
	case "server_error":
		status = 500
	case "slow_down":
		status = 429
	}
	writeJSON(w, status, map[string]string{"error": code})
}

type registrationLimit struct {
	mu     sync.Mutex
	until  time.Time
	total  int
	counts map[string]int
}

func (l *registrationLimit) allow(addr string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !now.Before(l.until) {
		l.counts = map[string]int{}
		l.total = 0
		l.until = now.Add(time.Minute)
	}
	ip, _, _ := net.SplitHostPort(addr)
	if l.total >= 100 || l.counts[ip] >= 10 {
		return false
	}
	l.total++
	l.counts[ip]++
	return true
}

func validRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "#\\ \t\r\n") || len(raw) > 2048 {
		return false
	}
	if strings.HasSuffix(u.Host, ":") {
		return false
	}
	if u.Port() != "" {
		port, e := strconv.ParseUint(u.Port(), 10, 16)
		if e != nil || port == 0 {
			return false
		}
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil || q.Has("code") || q.Has("state") || q.Has("error") || q.Has("iss") {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && (strings.EqualFold(u.Hostname(), "localhost") || net.ParseIP(u.Hostname()).IsLoopback())
}

func (s *Service) registerClient(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if typ != "application/json" {
		oauthError(w, "invalid_client_metadata")
		return
	}
	if !s.registrations.allow(r.RemoteAddr, s.now()) {
		oauthError(w, "slow_down")
		return
	}
	var in struct {
		Name      string   `json:"client_name"`
		Redirects []string `json:"redirect_uris"`
		Method    string   `json:"token_endpoint_auth_method"`
		Grants    []string `json:"grant_types"`
		Responses []string `json:"response_types"`
		Scope     string   `json:"scope"`
	}
	var raw json.RawMessage
	if httpapi.Decode(w, r, &raw, 16384) != nil || json.Unmarshal(raw, &in) != nil {
		oauthError(w, "invalid_client_metadata")
		return
	}
	if in.Method == "" {
		in.Method = "client_secret_basic"
	}
	if in.Name == "" {
		in.Name = "OAuth client"
	}
	if in.Grants == nil {
		in.Grants = []string{"authorization_code"}
	}
	if in.Scope == "" {
		in.Scope = strings.Join(scopes, " ")
	}
	scope := canonical(strings.Fields(in.Scope), scopes)
	if len(in.Name) > 120 || !slices.Contains(methods, in.Method) || scope == "" || !slices.Contains(in.Grants, "authorization_code") || canonical(in.Grants, grantTypes) == "" || in.Responses != nil && !slices.Equal(in.Responses, []string{"code"}) {
		oauthError(w, "invalid_client_metadata")
		return
	}
	if len(in.Redirects) == 0 || len(in.Redirects) > 16 {
		oauthError(w, "invalid_redirect_uri")
		return
	}
	for i, uri := range in.Redirects {
		if !validRedirect(uri) || slices.Contains(in.Redirects[:i], uri) {
			oauthError(w, "invalid_redirect_uri")
			return
		}
	}
	c := db.CreateClientParams{ID: uuid.NewString(), Name: in.Name, Scope: scope, AuthMethod: in.Method, CreatedAt: s.now().UnixMilli()}
	if slices.Contains(in.Grants, "refresh_token") {
		c.AllowRefresh = 1
	}
	out := map[string]any{
		"client_id":                  c.ID,
		"client_name":                c.Name,
		"client_id_issued_at":        c.CreatedAt / 1000,
		"redirect_uris":              in.Redirects,
		"scope":                      scope,
		"token_endpoint_auth_method": c.AuthMethod,
		"grant_types":                in.Grants,
		"response_types":             []string{"code"},
	}
	if c.AuthMethod != "none" {
		secret, err := randomToken()
		if err != nil {
			oauthError(w, "server_error")
			return
		}
		c.SecretHash = sql.NullString{String: tokenHash(secret), Valid: true}
		out["client_secret"] = secret
		out["client_secret_expires_at"] = 0
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		oauthError(w, "server_error")
		return
	}
	defer tx.Rollback()
	q := db.New(tx)
	if q.CreateClient(ctx, c) != nil {
		oauthError(w, "server_error")
		return
	}
	for _, uri := range in.Redirects {
		if q.CreateRedirect(ctx, db.CreateRedirectParams{ClientID: c.ID, Uri: uri}) != nil {
			oauthError(w, "server_error")
			return
		}
	}
	if tx.Commit() != nil {
		oauthError(w, "server_error")
		return
	}
	writeJSON(w, 201, out)
}

type consent struct {
	ID, User, Client, Redirect, Resource, State, Challenge, Issuer string
	Scopes                                                         []string
	Expires                                                        time.Time
	Version                                                        int64
}

var challengePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{43}$`)
var verifierPattern = regexp.MustCompile(`^[a-zA-Z0-9._~-]{43,128}$`)

func singleValues(v url.Values) bool {
	for _, vs := range v {
		if len(vs) != 1 {
			return false
		}
	}
	return true
}

func (s *Service) authorize(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
	ctx := r.Context()
	u, err := s.requestUser(r)
	if err != nil || u.MustChangePassword != 0 {
		invalidToken(w)
		return
	}
	o := s.origin(r)
	if r.Method == "GET" {
		v, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil ||
			!singleValues(v) ||
			v.Get("response_type") != "code" ||
			v.Get("code_challenge_method") != "S256" ||
			!challengePattern.MatchString(v.Get("code_challenge")) {
			oauthError(w, "invalid_request")
			return
		}
		client, err := s.queries.GetClient(ctx, v.Get("client_id"))
		if err != nil {
			oauthError(w, "invalid_client")
			return
		}
		uri, err := s.queries.GetRedirect(ctx, db.GetRedirectParams{ClientID: client.ID, Uri: v.Get("redirect_uri")})
		if err != nil {
			oauthError(w, "invalid_request")
			return
		}
		resource := strings.TrimSuffix(v.Get("resource"), "/")
		if !v.Has("resource") {
			resource = o + "/mcp"
		}
		if resource != o+"/mcp" && resource != o+"/api/v1" {
			oauthError(w, "invalid_target")
			return
		}
		scope := client.Scope
		if v.Has("scope") {
			scope = canonical(strings.Fields(v.Get("scope")), strings.Fields(client.Scope))
		}
		if scope == "" {
			oauthError(w, "invalid_scope")
			return
		}
		p := consent{
			ID: uuid.NewString(), User: u.ID, Version: u.CredentialVersion, Client: client.ID, Redirect: uri,
			Resource: resource, State: v.Get("state"), Challenge: v.Get("code_challenge"), Issuer: o,
			Scopes: strings.Fields(scope), Expires: s.now().UTC().Add(5 * time.Minute),
		}
		data, _ := json.Marshal(p)
		s.sessions.Put(ctx, "oauthConsent", string(data))
		writeJSON(w, 200, map[string]any{
			"requestId":   p.ID,
			"clientId":    client.ID,
			"clientName":  client.Name,
			"redirectUri": uri,
			"resource":    resource,
			"scopes":      p.Scopes,
			"expiresAt":   p.Expires,
		})
		return
	}
	var in struct {
		RequestID, Decision string
		Scopes              []string
	}
	var p consent
	if httpapi.Decode(w, r, &in, 8192) != nil ||
		json.Unmarshal([]byte(s.sessions.GetString(ctx, "oauthConsent")), &p) != nil ||
		p.ID != in.RequestID ||
		p.User != u.ID ||
		p.Version != u.CredentialVersion ||
		p.Issuer != o ||
		!s.now().Before(p.Expires) ||
		(in.Decision != "approve" && in.Decision != "deny") {
		oauthError(w, "invalid_request")
		return
	}
	if _, err := s.queries.GetClient(ctx, p.Client); err != nil {
		oauthError(w, "invalid_client")
		return
	}
	params := url.Values{"iss": {o}}
	if p.State != "" {
		params.Set("state", p.State)
	}
	if in.Decision == "deny" {
		params.Set("error", "access_denied")
	} else {
		if in.Scopes == nil {
			in.Scopes = slices.Clone(p.Scopes)
		}
		scope := canonical(in.Scopes, p.Scopes)
		if scope == "" {
			oauthError(w, "invalid_scope")
			return
		}
		code, err := randomToken()
		if err != nil {
			oauthError(w, "server_error")
			return
		}
		code = "wb_code_" + code
		now := s.now()
		err = s.queries.CreateGrant(ctx, db.CreateGrantParams{
			ID: p.ID, UserID: u.ID, ClientID: p.Client, RedirectUri: p.Redirect, Resource: p.Resource, Scope: scope,
			AuthContext: s.authContext(), CredentialVersion: u.CredentialVersion, CodeHash: tokenHash(code),
			Challenge: p.Challenge, CodeExpiresAt: now.Add(time.Minute).UnixMilli(), CreatedAt: now.UnixMilli(),
			ExpiresAt: now.Add(30 * 24 * time.Hour).UnixMilli(),
		})
		if err != nil {
			oauthError(w, "server_error")
			return
		}
		params.Set("code", code)
	}
	s.sessions.Remove(ctx, "oauthConsent")
	sep := "?"
	if strings.Contains(p.Redirect, "?") {
		sep = "&"
	}
	writeJSON(w, 200, map[string]string{"redirectUrl": p.Redirect + sep + params.Encode()})
}

func (s *Service) clientAuth(r *http.Request) (db.OauthClient, bool) {
	id, secret := r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
	method := "none"
	if r.PostForm.Has("client_secret") {
		method = "client_secret_post"
	}
	if len(r.Header.Values("Authorization")) != 0 {
		user, password, ok := r.BasicAuth()
		if !ok || len(r.Header.Values("Authorization")) != 1 || method != "none" || id != "" && id != user {
			return db.OauthClient{}, false
		}
		id, secret, method = user, password, "client_secret_basic"
	}
	c, err := s.queries.GetClient(r.Context(), id)
	return c, err == nil && c.AuthMethod == method && (method == "none" || subtle.ConstantTimeCompare([]byte(c.SecretHash.String), []byte(tokenHash(secret))) == 1)
}

func (s *Service) exchange(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	if typ != "application/x-www-form-urlencoded" || r.ParseForm() != nil || !singleValues(r.PostForm) {
		oauthError(w, "invalid_request")
		return
	}
	f := r.PostForm
	ctx := r.Context()
	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()
	client, ok := s.clientAuth(r)
	if !ok {
		oauthError(w, "invalid_client")
		return
	}
	now := s.now()
	stamp := timestamp(now.UnixMilli())
	if r.URL.Path == "/oauth/revoke" {
		if f.Get("token") == "" {
			oauthError(w, "invalid_request")
			return
		}
		if s.queries.RevokeByHash(ctx, db.RevokeByHashParams{
			ClientID: client.ID, RevokedAt: stamp,
			Hash: sql.NullString{String: tokenHash(f.Get("token")), Valid: true},
		}) != nil {
			oauthError(w, "server_error")
			return
		}
		w.WriteHeader(200)
		return
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		oauthError(w, "server_error")
		return
	}
	defer tx.Rollback()
	q := db.New(tx)
	var g db.OauthGrant
	switch f.Get("grant_type") {
	case "authorization_code":
		g, err = q.GrantByCode(ctx, tokenHash(f.Get("code")))
		verifier := f.Get("code_verifier")
		if err != nil ||
			g.CodeUsedAt.Valid ||
			g.CodeExpiresAt <= stamp.Int64 ||
			g.RedirectUri != f.Get("redirect_uri") ||
			!verifierPattern.MatchString(verifier) ||
			tokenHash(verifier) != g.Challenge {
			oauthError(w, "invalid_grant")
			return
		}
	case "refresh_token":
		rt, e := q.GetRefresh(ctx, tokenHash(f.Get("refresh_token")))
		if e != nil || client.AllowRefresh == 0 {
			oauthError(w, "invalid_grant")
			return
		}
		g, err = q.GrantByID(ctx, rt.GrantID)
		if err != nil || g.ClientID != client.ID {
			oauthError(w, "invalid_grant")
			return
		}
		if rt.UsedAt.Valid {
			if q.RevokeGrant(ctx, db.RevokeGrantParams{UserID: g.UserID, ID: g.ID, RevokedAt: stamp}) != nil || tx.Commit() != nil {
				oauthError(w, "server_error")
				return
			}
			oauthError(w, "invalid_grant")
			return
		}
		if q.UseRefresh(ctx, db.UseRefreshParams{TokenHash: rt.TokenHash, UsedAt: stamp}) != nil {
			oauthError(w, "server_error")
			return
		}
	default:
		oauthError(w, "unsupported_grant_type")
		return
	}
	user, err := q.GetAuthUser(ctx, g.UserID)
	if err != nil ||
		g.ClientID != client.ID ||
		g.RevokedAt.Valid ||
		g.ExpiresAt <= stamp.Int64 ||
		user.Status != "active" ||
		user.MustChangePassword != 0 ||
		user.CredentialVersion != g.CredentialVersion ||
		s.authContext() != g.AuthContext {
		oauthError(w, "invalid_grant")
		return
	}
	if f.Has("resource") && strings.TrimSuffix(f.Get("resource"), "/") != g.Resource {
		oauthError(w, "invalid_target")
		return
	}
	if f.Has("scope") {
		g.Scope = canonical(strings.Fields(f.Get("scope")), strings.Fields(g.Scope))
		if g.Scope == "" {
			oauthError(w, "invalid_scope")
			return
		}
	}
	access, err := randomToken()
	if err != nil {
		oauthError(w, "server_error")
		return
	}
	access = "wb_at_" + access
	expiry := min(now.Add(15*time.Minute).UnixMilli(), g.ExpiresAt)
	if q.IssueAccess(ctx, db.IssueAccessParams{
		ID: g.ID, Issued: stamp, AccessHash: sql.NullString{String: tokenHash(access), Valid: true},
		AccessExpiresAt: timestamp(expiry), Scope: g.Scope,
	}) != nil {
		oauthError(w, "server_error")
		return
	}
	out := map[string]any{"access_token": access, "token_type": "Bearer", "expires_in": (expiry - stamp.Int64) / 1000, "scope": g.Scope}
	if client.AllowRefresh != 0 {
		refresh, e := randomToken()
		refresh = "wb_rt_" + refresh
		if e != nil || q.CreateRefresh(ctx, db.CreateRefreshParams{TokenHash: tokenHash(refresh), GrantID: g.ID, CreatedAt: stamp.Int64}) != nil {
			oauthError(w, "server_error")
			return
		}
		out["refresh_token"] = refresh
	}
	if tx.Commit() != nil {
		oauthError(w, "server_error")
		return
	}
	writeJSON(w, 200, out)
}

func (s *Service) grants(w http.ResponseWriter, r *http.Request) {
	now := s.now().UnixMilli()
	rows, err := s.queries.ListGrants(r.Context(), db.ListGrantsParams{UserID: contracts.UserID(r.Context()), ExpiresAt: now, CodeExpiresAt: now})
	if err != nil {
		tokenFailed(w)
		return
	}
	items := []any{}
	for _, g := range rows {
		items = append(items, map[string]any{
			"id":         g.ID,
			"clientId":   g.ClientID,
			"clientName": g.Name,
			"resource":   g.Resource,
			"scopes":     strings.Fields(g.Scope),
			"createdAt":  time.UnixMilli(g.CreatedAt).UTC(),
			"expiresAt":  time.UnixMilli(g.ExpiresAt).UTC(),
			"lastUsedAt": optionalDate(g.LastUsedAt),
		})
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

func (s *Service) clients(w http.ResponseWriter, r *http.Request) {
	rows, err := s.queries.ListClients(r.Context())
	if err != nil {
		tokenFailed(w)
		return
	}
	items := []any{}
	for _, c := range rows {
		items = append(items, map[string]any{
			"id":           c.ID,
			"name":         c.Name,
			"scopes":       strings.Fields(c.Scope),
			"authMethod":   c.AuthMethod,
			"allowRefresh": c.AllowRefresh != 0,
			"createdAt":    time.UnixMilli(c.CreatedAt).UTC(),
		})
	}
	writeJSON(w, 200, map[string]any{"items": items})
}
