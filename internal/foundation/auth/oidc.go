package auth

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"golang.org/x/oauth2"

	dbsqlc "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

const (
	OIDCCallbackPath = "/api/auth/oidc/callback"
	oidcFlowCookie   = "__Host-workbench_oidc"
	oidcFlowLifetime = 10 * time.Minute
	oidcCheckEvery   = 5 * time.Minute
	oidcTimeout      = 5 * time.Second
)

type OIDCConfig struct {
	Issuer          string
	ClientID        string
	ClientSecret    string
	AdminGroup      string
	TokenAuthMethod string
}

func (cfg OIDCConfig) Validate(publicURL string) error {
	if httpsOrigin(publicURL) == "" {
		return errors.New("OIDC requires WORKBENCH_PUBLIC_URL to be an HTTPS origin")
	}
	if httpsOrigin(cfg.Issuer) == "" {
		return errors.New("WORKBENCH_OIDC_ISSUER must be the YPASS HTTPS origin")
	}
	if strings.TrimSpace(cfg.ClientID) == "" || strings.TrimSpace(cfg.ClientSecret) == "" || strings.TrimSpace(cfg.AdminGroup) == "" {
		return errors.New("OIDC requires WORKBENCH_OIDC_CLIENT_ID, WORKBENCH_OIDC_CLIENT_SECRET and WORKBENCH_OIDC_ADMIN_GROUP")
	}
	switch cfg.TokenAuthMethod {
	case "", "client_secret_post", "client_secret_basic":
		return nil
	default:
		return errors.New("WORKBENCH_OIDC_TOKEN_AUTH_METHOD must be client_secret_post or client_secret_basic")
	}
}

func httpsOrigin(value string) string {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.ForceQuery || u.RawQuery != "" || strings.Contains(value, "#") {
		return ""
	}
	return "https://" + u.Host
}

type oidcLogin struct {
	provider   *oidc.Provider
	verifier   *oidc.IDTokenVerifier
	oauth      oauth2.Config
	client     *http.Client
	cookie     cipher.AEAD
	issuer     string
	publicHost string
	adminGroup string
	logoutURL  string
}

func newOIDCLogin(ctx context.Context, cfg OIDCConfig, publicURL string) (*oidcLogin, error) {
	if err := cfg.Validate(publicURL); err != nil {
		return nil, err
	}
	issuer := httpsOrigin(cfg.Issuer)
	publicURL = httpsOrigin(publicURL)
	publicHost := strings.TrimPrefix(publicURL, "https://")
	client := &http.Client{
		Timeout: oidcTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	ctx = oidc.ClientContext(ctx, client)
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, errors.New("could not discover the YPASS issuer")
	}
	var metadata struct {
		JWKS       string `json:"jwks_uri"`
		EndSession string `json:"end_session_endpoint"`
	}
	if err := provider.Claims(&metadata); err != nil {
		return nil, errors.New("invalid YPASS discovery metadata")
	}
	endpoint := provider.Endpoint()
	for _, value := range []string{endpoint.AuthURL, endpoint.TokenURL, provider.UserInfoEndpoint(), metadata.JWKS, metadata.EndSession} {
		u, err := url.Parse(value)
		if err != nil || u.Scheme+"://"+u.Host != issuer || u.User != nil || strings.Contains(value, "#") {
			return nil, errors.New("YPASS discovery endpoints must use the configured HTTPS issuer origin")
		}
	}
	endpoint.AuthStyle = oauth2.AuthStyleInParams
	if cfg.TokenAuthMethod == "client_secret_basic" {
		endpoint.AuthStyle = oauth2.AuthStyleInHeader
	}
	key := sha256.Sum256([]byte(oidcFlowCookie + "\x00" + issuer + "\x00" + publicURL + "\x00" + cfg.ClientID + "\x00" + cfg.ClientSecret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	cookie, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	logout, _ := url.Parse(metadata.EndSession)
	query := logout.Query()
	query.Set("client_id", cfg.ClientID)
	query.Set("post_logout_redirect_uri", publicURL+"/signed-out")
	logout.RawQuery = query.Encode()
	return &oidcLogin{
		provider: provider, verifier: provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}),
		oauth: oauth2.Config{ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret, Endpoint: endpoint,
			RedirectURL: publicURL + OIDCCallbackPath, Scopes: []string{oidc.ScopeOpenID, "profile", "groups"}},
		client: client, cookie: cookie, issuer: issuer, publicHost: publicHost, adminGroup: cfg.AdminGroup,
		logoutURL: logout.String(),
	}, nil
}

type oidcFlow struct {
	State    string
	Nonce    string
	Verifier string
	ReturnTo string
	Expires  time.Time
}

func oidcReturnTo(value string) string {
	if value == "" || len(value) > 1024 {
		return "/"
	}
	u, err := url.Parse(value)
	if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(u.Path, "/") ||
		strings.HasPrefix(u.Path, "//") || strings.Contains(u.Path, "\\") {
		return "/"
	}
	return u.String()
}

func setOIDCFlowCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: oidcFlowCookie, Path: "/", Value: value, MaxAge: maxAge,
		HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode,
	})
}

func (s *Service) guardOIDC(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if s.oidc == nil {
		httpapi.Error(w, 404, "oidc_unavailable", "此实例未启用 YPASS")
		return false
	}
	if !strings.EqualFold(r.Host, s.oidc.publicHost) {
		httpapi.Error(w, 400, "invalid_host", "请使用工作台的 HTTPS 地址登录")
		return false
	}
	return true
}

func (s *Service) OIDCStartHandler(w http.ResponseWriter, r *http.Request) {
	if !s.guardOIDC(w, r) {
		return
	}
	state, err := randomToken()
	if err != nil {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	nonce, err := randomToken()
	if err != nil {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	flow := oidcFlow{
		State: state, Nonce: nonce, Verifier: oauth2.GenerateVerifier(),
		ReturnTo: oidcReturnTo(r.URL.Query().Get("returnTo")), Expires: s.now().Add(oidcFlowLifetime),
	}
	encoded, err := json.Marshal(flow)
	if err != nil {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	sealed := s.oidc.cookie.Seal(nil, nil, encoded, nil)
	setOIDCFlowCookie(w, base64.RawURLEncoding.EncodeToString(sealed), int(oidcFlowLifetime.Seconds()))
	http.Redirect(w, r, s.oidc.oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(flow.Verifier)), http.StatusSeeOther)
}

func (s *Service) oidcFlow(r *http.Request, state string) (oidcFlow, bool) {
	var flow oidcFlow
	cookie, err := r.Cookie(oidcFlowCookie)
	if err != nil || state == "" {
		return flow, false
	}
	sealed, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil {
		return flow, false
	}
	value, err := s.oidc.cookie.Open(nil, nil, sealed, nil)
	if err != nil || json.Unmarshal(value, &flow) != nil || !s.now().Before(flow.Expires) {
		return flow, false
	}
	return flow, subtle.ConstantTimeCompare([]byte(state), []byte(flow.State)) == 1
}

type oidcProfile struct {
	Name     string   `json:"name"`
	Username string   `json:"preferred_username"`
	Groups   []string `json:"groups"`
}

func (s *Service) OIDCCallbackHandler(w http.ResponseWriter, r *http.Request) {
	if !s.guardOIDC(w, r) {
		return
	}
	query := r.URL.Query()
	flow, ok := s.oidcFlow(r, query.Get("state"))
	if !ok || len(query["state"]) != 1 || (query.Get("iss") != "" && query.Get("iss") != s.oidc.issuer) {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	setOIDCFlowCookie(w, "", -1)
	if query.Get("error") == "access_denied" {
		http.Redirect(w, r, "/login?oidc=denied", http.StatusSeeOther)
		return
	}
	if len(query["code"]) != 1 || query.Get("code") == "" || query.Has("error") {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}

	ctx, cancel := context.WithTimeout(oidc.ClientContext(r.Context(), s.oidc.client), oidcTimeout)
	defer cancel()
	token, err := s.oidc.oauth.Exchange(ctx, query.Get("code"), oauth2.VerifierOption(flow.Verifier))
	if err != nil {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := s.oidc.verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != flow.Nonce || id.Subject == "" || len(id.Audience) != 1 || token.AccessToken == "" {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	expiry := id.Expiry
	if !token.Expiry.IsZero() && token.Expiry.Before(expiry) {
		expiry = token.Expiry
	}
	var profile oidcProfile
	if id.Claims(&profile) != nil || !s.now().Before(expiry) {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	user, err := s.saveOIDCProfile(r.Context(), id.Subject, profile, "", 0)
	if errors.Is(err, errInvalidToken) {
		http.Redirect(w, r, "/login?oidc=denied", http.StatusSeeOther)
		return
	}
	if err != nil || s.startBrowserSession(r, user) != nil {
		http.Redirect(w, r, "/login?oidc=failed", http.StatusSeeOther)
		return
	}
	s.sessions.SetDeadline(r.Context(), expiry)
	s.sessions.Put(r.Context(), "oidcIssuer", s.oidc.issuer)
	s.sessions.Put(r.Context(), "oidcClient", s.oidc.oauth.ClientID)
	s.sessions.Put(r.Context(), "oidcSubject", id.Subject)
	s.sessions.Put(r.Context(), "oidcAccessToken", token.AccessToken)
	s.sessions.Put(r.Context(), "oidcCheckAt", s.now().Add(oidcCheckEvery).UnixMilli())
	http.Redirect(w, r, flow.ReturnTo, http.StatusSeeOther)
}

func (s *Service) saveOIDCProfile(ctx context.Context, subject string, profile oidcProfile, sessionUser string, version int64) (dbsqlc.AuthUser, error) {
	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return dbsqlc.AuthUser{}, err
	}
	defer tx.Rollback()
	q := s.queries.WithTx(tx)
	u, err := q.GetOIDCAuthUser(ctx, dbsqlc.GetOIDCAuthUserParams{Issuer: s.oidc.issuer, Subject: subject})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return u, err
	}
	newUser := errors.Is(err, sql.ErrNoRows)
	if (!newUser && u.Status != "active") || (sessionUser != "" && (newUser || u.ID != sessionUser || u.CredentialVersion != version)) {
		return u, errInvalidToken
	}
	role := "user"
	for _, group := range profile.Groups {
		if group == s.oidc.adminGroup {
			role = "admin"
			break
		}
	}
	if newUser {
		u.ID = uuid.NewString()
		u.Username = strings.ToLower(strings.TrimSpace(profile.Username))
		if usernamePattern.MatchString(u.Username) {
			_, err := q.GetAuthUserByUsername(ctx, u.Username)
			if err == nil {
				u.Username = ""
			} else if !errors.Is(err, sql.ErrNoRows) {
				return u, err
			}
		} else {
			u.Username = ""
		}
		if u.Username == "" {
			u.Username = "yp-" + u.ID
		}
	}
	name := strings.TrimSpace(profile.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		name = u.Username
	}
	now := s.now().UnixMilli()
	if newUser {
		u.DisplayName, u.Role, u.Status = name, role, "active"
		u.CredentialVersion, u.CreatedAt, u.UpdatedAt = now, now, now
		err = q.InsertAuthUser(ctx, dbsqlc.InsertAuthUserParams{
			ID: u.ID, Username: u.Username, DisplayName: name, Role: role, Status: u.Status,
			CredentialVersion: now, CreatedAt: now, UpdatedAt: now,
		})
		if err != nil {
			return u, err
		}
		err = q.InsertOIDCIdentity(ctx, dbsqlc.InsertOIDCIdentityParams{Issuer: s.oidc.issuer, Subject: subject, UserID: u.ID})
	} else if u.Role != role || u.DisplayName != name {
		u.Role, u.DisplayName, u.UpdatedAt = role, name, now
		err = q.UpdateOIDCUserProfile(ctx, dbsqlc.UpdateOIDCUserProfileParams{ID: u.ID, DisplayName: name, Role: role, UpdatedAt: now})
	}
	if err != nil {
		return u, err
	}
	return u, tx.Commit()
}

func (s *Service) recheckOIDC(r *http.Request, user dbsqlc.AuthUser) (dbsqlc.AuthUser, error) {
	ctx := r.Context()
	subject := s.sessions.GetString(ctx, "oidcSubject")
	if subject == "" || s.sessions.GetString(ctx, "oidcIssuer") != s.oidc.issuer ||
		s.sessions.GetString(ctx, "oidcClient") != s.oidc.oauth.ClientID {
		return user, errInvalidToken
	}
	if s.now().UnixMilli() < s.sessions.GetInt64(ctx, "oidcCheckAt") {
		return user, nil
	}
	token := s.sessions.GetString(ctx, "oidcAccessToken")
	info, err := s.oidc.provider.UserInfo(oidc.ClientContext(ctx, s.oidc.client), oauth2.StaticTokenSource(&oauth2.Token{AccessToken: token}))
	var profile oidcProfile
	if err != nil || info.Subject != subject || info.Claims(&profile) != nil {
		return user, errors.Join(errInvalidToken, s.sessions.Destroy(ctx))
	}
	user, err = s.saveOIDCProfile(ctx, subject, profile, user.ID, user.CredentialVersion)
	if err == nil {
		s.sessions.Put(ctx, "oidcCheckAt", s.now().Add(oidcCheckEvery).UnixMilli())
	}
	return user, err
}
