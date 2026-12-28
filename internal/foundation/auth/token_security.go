package auth

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"mime"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	dbsqlc "workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/httpapi"
)

func nativeTokenEndpoint(r *http.Request) bool {
	return r.Method == http.MethodPost && (r.URL.Path == "/api/auth/token" || r.URL.Path == "/api/auth/token/refresh")
}

func (s *Service) tokenSecurity(next, browser http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch classify(r) {
		case resourceRoute:
			s.external(w, r, next)
			return
		case machineRoute:
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/api/auth/login" && len(r.Header.Values("Authorization")) != 0 {
			httpapi.Error(w, 400, "invalid_token_request", "网页登录不接受 Authorization")
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/api/auth/browser-session" && len(r.Header.Values("Authorization")) != 0 {
			httpapi.Error(w, 400, "invalid_token_request", "请在 WebView 中打开换票地址")
			return
		}
		if nativeTokenEndpoint(r) {
			mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || mediaType != "application/json" || len(r.Header.Values("Cookie")) != 0 || len(r.Header.Values("Authorization")) != 0 {
				httpapi.Error(w, 400, "invalid_token_request", "请使用无 Cookie 的 JSON 请求")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		values := r.Header.Values("Authorization")
		if len(values) == 0 {
			browser.ServeHTTP(w, r)
			return
		}
		if len(values) != 1 || len(r.Header.Values("Cookie")) != 0 {
			httpapi.Error(w, 400, "ambiguous_credentials", "请仅提供一种登录凭据")
			return
		}
		parts := strings.Fields(values[0])
		if s.mode != ModePassword || len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) > 4096 {
			invalidToken(w)
			return
		}
		claims, err := s.validateAccess(r.Context(), parts[1])
		if err != nil {
			invalidToken(w)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), deviceContextKey{}, claims)))
	})
}

func (s *Service) trackBrowser(r *http.Request) error {
	return s.queries.InsertBrowserSession(r.Context(), dbsqlc.InsertBrowserSessionParams{
		ID: uuid.NewString(), UserID: s.sessions.GetString(r.Context(), "userID"), TokenHash: tokenHash(s.sessions.Token(r.Context())), CreatedAt: s.now().UnixMilli(), LastSeenAt: s.now().UnixMilli(),
		DeviceSessionID: sql.NullString{String: s.sessions.GetString(r.Context(), "deviceSessionID"), Valid: s.sessions.GetString(r.Context(), "deviceSessionID") != ""},
	})
}

type streamKey struct {
	contracts.Principal
	version      int64
	parent       string
	accessExpiry time.Time
}

type streamWatch struct {
	ctx    context.Context
	cancel context.CancelFunc
	refs   int
}

func (s *Service) serveAuthenticated(w http.ResponseWriter, r *http.Request, next http.Handler, version int64) {
	stream := strings.HasSuffix(r.URL.Path, "/stream") || strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	if !stream {
		next.ServeHTTP(w, r)
		return
	}
	principal, _ := contracts.CurrentPrincipal(r.Context())
	key := streamKey{Principal: principal, version: version}
	claims, _ := r.Context().Value(deviceContextKey{}).(*accessClaims)
	if claims != nil {
		key.accessExpiry = claims.ExpiresAt.Time
	} else if s.mode != ModeLocal {
		key.parent = s.sessions.GetString(r.Context(), "deviceSessionID")
	}
	watch, release := s.watchStream(key, claims)
	defer release()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	tracked := &loginWriter{ResponseWriter: w}
	stop := context.AfterFunc(watch, func() { cancel(); tracked.closeConnection() })
	defer stop()
	next.ServeHTTP(tracked, r.WithContext(ctx))
}

// A shared check must outlive the first request if other streams are still open.
func (s *Service) watchStream(key streamKey, claims *accessClaims) (context.Context, func()) {
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	if s.streams == nil {
		s.streams = make(map[streamKey]*streamWatch)
	}
	w := s.streams[key]
	if w == nil || w.ctx.Err() != nil {
		ctx, cancel := context.WithCancel(context.Background())
		w = &streamWatch{ctx: ctx, cancel: cancel}
		s.streams[key] = w
		go func() {
			defer cancel()
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if s.liveLogin(ctx, key, claims) != nil {
						return
					}
				}
			}
		}()
	}
	w.refs++
	return w.ctx, func() {
		s.streamMu.Lock()
		defer s.streamMu.Unlock()
		w.refs--
		if w.refs == 0 {
			w.cancel()
			if s.streams[key] == w {
				delete(s.streams, key)
			}
		}
	}
}

func (s *Service) cancelStreams(userID, sessionID string) {
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	for key, w := range s.streams {
		if (userID != "" && userID == key.UserID) || (sessionID != "" && (sessionID == key.SessionID || sessionID == key.parent)) {
			w.cancel()
		}
	}
}

func (s *Service) liveLogin(ctx context.Context, key streamKey, claims *accessClaims) error {
	if s.mode == ModeLocal {
		_, err := s.localUser(ctx)
		return err
	}
	var credential dbsqlc.AuthUser
	var err error
	if claims != nil {
		credential, err = s.checkDevice(ctx, claims)
	} else {
		credential, err = s.queries.GetAuthUser(ctx, key.UserID)
	}
	if err != nil {
		return err
	}
	if credential.ID != key.UserID || credential.CredentialVersion != key.version || credential.Status != "active" || credential.Role != string(key.Role) {
		return errInvalidToken
	}
	if claims != nil {
		return nil
	}
	if !s.parentDeviceActive(ctx, key.parent, key.UserID, key.version) {
		return errInvalidToken
	}
	data, err := s.queries.FindSession(ctx, dbsqlc.FindSessionParams{Token: key.SessionID, Expiry: s.now().UnixMilli()})
	if errors.Is(err, sql.ErrNoRows) {
		return errInvalidToken
	}
	if err == nil && s.oidc != nil {
		_, values, decodeErr := s.sessions.Codec.Decode(data)
		nextCheck, _ := values["oidcCheckAt"].(int64)
		if decodeErr != nil || s.now().UnixMilli() >= nextCheck {
			return errInvalidToken
		}
	}
	return err
}

type loginWriter struct {
	http.ResponseWriter
	mu     sync.Mutex
	conn   net.Conn
	closed bool
}

func (w *loginWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *loginWriter) Flush()                      { _ = http.NewResponseController(w.ResponseWriter).Flush() }
func (w *loginWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err != nil {
		return nil, nil, err
	}
	w.mu.Lock()
	w.conn = conn
	if w.closed {
		_ = conn.Close()
	}
	w.mu.Unlock()
	return conn, rw, nil
}
func (w *loginWriter) closeConnection() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.closed = true
	if w.conn != nil {
		_ = w.conn.Close()
	}
}
