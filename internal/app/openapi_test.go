package app

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

const originURL = "http://127.0.0.1:8080"
const callback = "https://client.example/callback?app=test"
const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

func externalRequest(t *testing.T, h http.Handler, method, path, body, bearer string, status int, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, originURL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if path == "/oauth/token" || path == "/oauth/revoke" {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for i := 0; i < len(headers); i += 2 {
		req.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
	}
	return w
}

func field(t *testing.T, body []byte, key string) string {
	t.Helper()
	var data map[string]any
	if json.Unmarshal(body, &data) != nil {
		t.Fatal("invalid JSON")
	}
	value, _ := data[key].(string)
	if value == "" {
		t.Fatalf("missing %s", key)
	}
	return value
}

func registerOAuth(t *testing.T, h http.Handler) (string, string) {
	t.Helper()
	w := externalRequest(t, h, "POST", "/oauth/register", `{"client_name":"Test client","token_endpoint_auth_method":"none","redirect_uris":["`+callback+`"],"grant_types":["authorization_code","refresh_token"],"scope":"notifications:read todo:read"}`, "", 201)
	id := field(t, w.Body.Bytes(), "client_id")
	return id, consentPath(id, originURL+"/mcp/")
}
func consentPath(id, resource string) string {
	digest := sha256.Sum256([]byte(verifier))
	v := url.Values{
		"response_type": {"code"}, "client_id": {id}, "redirect_uri": {callback},
		"code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(digest[:])},
		"state": {"round trip"}, "resource": {resource},
	}
	return "/api/oauth/authorize?" + v.Encode()
}

func TestOAuthMCP(t *testing.T) { testOAuthMCP(t, newTestApp(t)) }

func TestPostgresOAuthMCP(t *testing.T) {
	a, err := New(t.Context(), postgresTestConfig(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	testOAuthMCP(t, a)
}

func testOAuthMCP(t *testing.T, a *App) {
	h := a.Handler()
	get := func(path string) *httptest.ResponseRecorder { return externalRequest(t, h, "GET", path, "", "", 200) }
	w := externalRequest(t, h, "GET", "/mcp", "", "", 401)
	if w.Header().Get("WWW-Authenticate") != `Bearer resource_metadata="`+originURL+`/.well-known/oauth-protected-resource"` {
		t.Fatal(w.Header())
	}
	for path, resource := range map[string]string{"": "/mcp", "/mcp": "/mcp", "/api/v1": "/api/v1"} {
		if field(t, get("/.well-known/oauth-protected-resource"+path).Body.Bytes(), "resource") != originURL+resource {
			t.Fatal(path)
		}
	}
	if field(t, get("/.well-known/oauth-authorization-server").Body.Bytes(), "issuer") != originURL {
		t.Fatal("issuer")
	}
	externalRequest(t, h, "POST", "/oauth/register", `{"redirect_uris":["http://evil.example/cb"]}`, "", 400)
	id, path := registerOAuth(t, h)
	token, cookies := csrf(t, h)
	preview := request(t, h, "GET", path, nil, token, cookies)
	cookies = append(cookies, preview.Result().Cookies()...)
	decision := request(t, h, "POST", "/api/oauth/authorize", []byte(`{"requestId":"`+field(t, preview.Body.Bytes(), "requestId")+`","decision":"approve","scopes":["notifications:read"]}`), token, cookies)
	uri, err := url.Parse(field(t, decision.Body.Bytes(), "redirectUrl"))
	if err != nil || uri.Query().Get("iss") != originURL || uri.Query().Get("state") != "round trip" || uri.Query().Get("app") != "test" {
		t.Fatal("invalid redirect")
	}
	form := url.Values{
		"client_id": {id}, "grant_type": {"authorization_code"}, "code": {uri.Query().Get("code")},
		"redirect_uri": {callback}, "code_verifier": {verifier + "x"},
	}
	exchange := func(status int) []byte {
		return externalRequest(t, h, "POST", "/oauth/token", form.Encode(), "", status).Body.Bytes()
	}
	exchange(400)
	form.Set("code_verifier", verifier)
	form.Set("resource", originURL+"/api/v1")
	exchange(400)
	form.Set("resource", originURL+"/mcp")
	pair := exchange(200)
	exchange(400)
	access := field(t, pair, "access_token")
	externalRequest(t, h, "GET", "/api/v1/notifications", "", access, 401)
	externalRequest(t, h, "GET", "/mcp", "", access, 405)
	rpc := func(method, params string, status int) string {
		return externalRequest(t, h, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`, access, status, "MCP-Protocol-Version", "2025-06-18").Body.String()
	}
	for _, v := range []string{"2025-11-25", "2025-06-18", "2025-03-26"} {
		if !strings.Contains(rpc("initialize", `{"protocolVersion":"`+v+`"}`, 200), v) {
			t.Fatal(v)
		}
	}
	externalRequest(t, h, "POST", "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, access, 202)
	list := rpc("tools/list", "{}", 200)
	if !strings.Contains(list, "notifications.list") || strings.Contains(list, "todo.") || strings.Contains(list, "mark_read") {
		t.Fatal(list)
	}
	rpc("tools/call", `{"name":"notifications.mark_read"}`, 403)
	if got := rpc("tools/call", `{"name":"notifications.list","arguments":{"unreadOnly":false,"limit":10,"cursor":null}}`, 200); !strings.Contains(got, `"isError":false`) {
		t.Fatal(got)
	}
	var count int
	if err := a.DB().QueryRow("SELECT count(*) FROM ai_tool_calls WHERE status='succeeded' AND result_json IS NULL AND arguments_json='{}'").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	form = url.Values{"client_id": {id}, "grant_type": {"refresh_token"}, "refresh_token": {field(t, pair, "refresh_token")}}
	rotated := exchange(200)
	access = field(t, rotated, "access_token")
	rpc("ping", "{}", 200)
	if field(t, exchange(400), "error") != "invalid_grant" {
		t.Fatal("replay")
	}
	rpc("ping", "{}", 401)
	form.Set("refresh_token", field(t, rotated, "refresh_token"))
	exchange(400)
}

func TestOpenAPI(t *testing.T)         { testOpenAPI(t, newMultiUserApp(t)) }
func TestPostgresOpenAPI(t *testing.T) { testOpenAPI(t, newMultiUserApp(t, postgresTestConfig(t))) }
func testOpenAPI(t *testing.T, a *App) {
	h := a.Handler()
	admin := loginUser(t, a, "admin", "Adminpass1!")
	createUser(t, a, admin, "alice")
	alice := loginUser(t, a, "alice", "Userpass1!")
	issue := func(user userClient) string {
		w := request(t, h, "POST", "/api/settings/tokens", []byte(`{"name":"integration","scopes":["todo:read","news:read","investment:read","notifications:write","notifications:read"]}`), user.token, user.cookies)
		return field(t, w.Body.Bytes(), "token")
	}
	pat := issue(admin)
	second := issue(alice)
	const path = "/api/v1/notifications"
	externalRequest(t, h, "GET", path, "", pat, 401, "Cookie", "a=b")
	externalRequest(t, h, "GET", path, "", pat, 401, "Authorization", "Bearer "+pat)
	externalRequest(t, h, "GET", "/api/settings/tokens", "", pat, 401)
	externalRequest(t, h, "POST", "/api/v1/todo/tasks", "{}", pat, 403)
	for _, p := range []string{"todo/tasks", "todo/reminders", "news/articles", "news/topics", "news/digests", "investment/monitor"} {
		externalRequest(t, h, "GET", "/api/v1/"+p, "", pat, 200)
	}
	for _, p := range []string{"investment/monitor/rules", "investment/proxy", "investment/orders", "missing"} {
		externalRequest(t, h, "POST", "/api/v1/"+p, "{}", pat, 404)
	}
	push := func(body string, status int) []byte {
		return externalRequest(t, h, "POST", path+"?secret=neverlog", body, pat, status, "Idempotency-Key", "test").Body.Bytes()
	}
	push(`{"title":"private-message","channels":["telegram","telegram"]}`, 400)
	push(`{"title":"private-message","channels":["unknown"]}`, 400)
	push(`{"title":"private-message","actions":[]}`, 400)
	externalRequest(t, h, "POST", path, `{"title":"relay","channels":["telegram","feishu","wechat","mobile_push"]}`, pat, 201)
	push(`{"title":"private-message","channels":null}`, 400)
	push(`{"title":"private-message","actionRoute":"/\\evil"}`, 400)
	body := `{"title":"private-message","channels":[]}`
	id := field(t, push(body, 201), "id")
	if field(t, push(body, 201), "id") != id {
		t.Fatal("duplicate push")
	}
	push(`{"title":"private-message"}`, 409)
	var channels string
	if err := a.DB().QueryRow("SELECT channels FROM notifications WHERE id=?", id).Scan(&channels); err != nil || channels != "" {
		t.Fatal(channels, err)
	}
	if strings.Contains(externalRequest(t, h, "GET", path, "", second, 200).Body.String(), id) {
		t.Fatal("cross-user read")
	}
	logs := request(t, h, "GET", "/api/settings/tokens/access-log", nil, admin.token, admin.cookies).Body.String()
	if !strings.Contains(logs, path) || strings.Contains(logs, "neverlog") || strings.Contains(logs, pat) || strings.Contains(logs, "private-message") {
		t.Fatal("invalid audit")
	}
}

func TestOAuthClientAuthenticationAndRevocation(t *testing.T) {
	h := newTestApp(t).Handler()
	w := externalRequest(t, h, "POST", "/oauth/register", `{"redirect_uris":["`+callback+`"],"token_endpoint_auth_method":"client_secret_basic","scope":"notifications:read"}`, "", 201)
	id := field(t, w.Body.Bytes(), "client_id")
	secret := field(t, w.Body.Bytes(), "client_secret")
	auth := "Basic " + base64.StdEncoding.EncodeToString([]byte(id+":"+secret))
	csrfToken, cookies := csrf(t, h)
	preview := request(t, h, "GET", consentPath(id, originURL+"/api/v1"), nil, csrfToken, cookies)
	cookies = append(cookies, preview.Result().Cookies()...)
	decision := request(t, h, "POST", "/api/oauth/authorize", []byte(`{"decision":"approve","requestId":"`+field(t, preview.Body.Bytes(), "requestId")+`"}`), csrfToken, cookies)
	redirect, err := url.Parse(field(t, decision.Body.Bytes(), "redirectUrl"))
	if err != nil {
		t.Fatal(err)
	}
	values := url.Values{"grant_type": {"authorization_code"}, "redirect_uri": {callback}, "code_verifier": {verifier}, "code": {redirect.Query().Get("code")}}
	externalRequest(t, h, "POST", "/oauth/token", values.Encode(), "", 401)
	token := externalRequest(t, h, "POST", "/oauth/token", values.Encode(), "", 200, "Authorization", auth)
	access := field(t, token.Body.Bytes(), "access_token")
	externalRequest(t, h, "GET", "/api/v1/notifications", "", access, 200)
	externalRequest(t, h, "GET", "/mcp", "", access, 401)
	externalRequest(t, h, "POST", "/oauth/revoke", "token="+access, "", 200, "Authorization", auth)
	externalRequest(t, h, "GET", "/api/v1/notifications", "", access, 401)
}
