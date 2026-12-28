package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"workbench/internal/contracts"
)

func TestOIDCIdentityAndSessionRecheck(t *testing.T) {
	ctx := context.Background()
	var denied atomic.Bool
	var checks atomic.Int32
	issuer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			base := "http://" + r.Host
			_ = json.NewEncoder(w).Encode(map[string]string{"issuer": base, "userinfo_endpoint": base + "/userinfo"})
		case "/userinfo":
			checks.Add(1)
			if r.Header.Get("Authorization") != "Bearer fixture-access-token" || denied.Load() {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"sub": "subject-a", "name": "Member"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer issuer.Close()
	provider, err := oidc.NewProvider(ctx, issuer.URL)
	if err != nil {
		t.Fatal(err)
	}
	db := openAuthDatabase(t)
	s, err := New(ctx, db.SQL(), Config{Mode: ModeLocal, ListenAddress: "127.0.0.1:8080", PublicHTTPS: true})
	if err != nil {
		t.Fatal(err)
	}
	s.mode = ModeOIDC
	s.oidc = &oidcLogin{
		issuer: issuer.URL, adminGroup: "workbench-admin", provider: provider,
		client: issuer.Client(), oauth: oauth2.Config{ClientID: "workbench"},
	}

	profile := oidcProfile{Username: "admin", Name: "First", Groups: []string{"workbench-admin"}}
	first, err := s.saveOIDCProfile(ctx, "subject-a", profile, "", 0)
	if err != nil || first.Role != "admin" || first.MustChangePassword != 0 ||
		first.ID == contracts.LegacyUserID || first.Username == "admin" {
		t.Fatalf("unexpected OIDC account provisioning: %+v, %v", first, err)
	}
	profile.Username = "changed"
	again, err := s.saveOIDCProfile(ctx, "subject-a", profile, "", 0)
	if err != nil || again.ID != first.ID {
		t.Fatalf("username change created a new account: %+v, %v", again, err)
	}
	profile.Groups = nil
	second, err := s.saveOIDCProfile(ctx, "subject-b", profile, "", 0)
	if err != nil || second.ID == first.ID || second.Role != "user" {
		t.Fatalf("unrelated subject inherited identity or role: %+v, %v", second, err)
	}

	login := s.LoadAndSave(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := s.startBrowserSession(r, first); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		for key, value := range map[string]string{
			"oidcIssuer": issuer.URL, "oidcClient": "workbench", "oidcSubject": "subject-a",
			"oidcAccessToken": "fixture-access-token",
		} {
			s.sessions.Put(r.Context(), key, value)
		}
		s.sessions.Put(r.Context(), "oidcCheckAt", s.now().Add(oidcCheckEvery).UnixMilli())
		w.WriteHeader(http.StatusNoContent)
	}))
	base := "https://127.0.0.1:8080"
	w := httptest.NewRecorder()
	login.ServeHTTP(w, httptest.NewRequest("GET", base, nil))
	var cookie *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == s.sessions.Cookie.Name {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("login did not produce a browser session")
	}

	admin := s.LoadAndSave(s.RequireAdmin(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	call := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", base, nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		admin.ServeHTTP(w, r)
		return w
	}
	if w := call(); w.Code != http.StatusNoContent {
		t.Fatalf("administrator rejected: %d %s", w.Code, w.Body)
	}
	if checks.Load() != 0 {
		t.Fatal("fresh session contacted UserInfo")
	}
	now := time.Now().Add(oidcCheckEvery + time.Second)
	s.now = func() time.Time { return now }
	if w := call(); w.Code != http.StatusForbidden {
		t.Fatalf("removed group still grants admin: %d %s", w.Code, w.Body)
	}
	if w := call(); w.Code != http.StatusForbidden || checks.Load() != 1 {
		t.Fatalf("expected cached demotion, status=%d UserInfo calls=%d", w.Code, checks.Load())
	}
	now = now.Add(oidcCheckEvery)
	denied.Store(true)
	if w := call(); w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked access still grants a session: %d %s", w.Code, w.Body)
	}
	denied.Store(false)
	if w := call(); w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked cookie became active again: %d %s", w.Code, w.Body)
	}
	if _, err := s.saveOIDCProfile(ctx, "subject-b", profile, first.ID, first.CredentialVersion); !errors.Is(err, errInvalidToken) {
		t.Fatal("session recheck accepted the wrong subject")
	}
}

func TestOIDCReturnToOnlyAcceptsLocalPaths(t *testing.T) {
	for _, target := range []string{"//external.example", "/%2fexternal.example", "/%5cexternal.example", "https://external.example", strings.Repeat("x", 2000)} {
		if got := oidcReturnTo(target); got != "/" {
			t.Errorf("return path %q resolved to %q", target, got)
		}
	}
	target := (&url.URL{Path: "/todo", RawQuery: "view=all", Fragment: "task"}).String()
	if got := oidcReturnTo(target); got != target {
		t.Errorf("deep link resolved to %q, want %q", got, target)
	}
}
