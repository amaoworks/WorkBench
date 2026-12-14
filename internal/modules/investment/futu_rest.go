package investment

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const futuRESTOrigin = "https://webapi.futunn.com"
const futuStreamURL = "wss://webapi-quote.futunn.com/ws"

type futuCredentials struct {
	appKey string
	key    crypto.Signer
}

func readFutuCredentials(appKey, keyFile string) (futuCredentials, error) {
	if appKey == "" || keyFile == "" {
		return futuCredentials{}, errors.New("请配置富途 AppKey 和服务端私钥文件")
	}
	data, err := os.ReadFile(keyFile)
	if err != nil {
		return futuCredentials{}, errors.New("无法读取富途私钥文件")
	}
	block, _ := pem.Decode(data)
	if block != nil {
		var key any
		switch block.Type {
		case "PRIVATE KEY":
			key, _ = x509.ParsePKCS8PrivateKey(block.Bytes)
		case "RSA PRIVATE KEY":
			key, _ = x509.ParsePKCS1PrivateKey(block.Bytes)
		}
		switch key := key.(type) {
		case ed25519.PrivateKey:
			return futuCredentials{appKey, key}, nil
		case *rsa.PrivateKey:
			if key.N.BitLen() >= 2048 {
				return futuCredentials{appKey, key}, nil
			}
		}
	}
	return futuCredentials{}, errors.New("私钥须为 Ed25519 或至少 2048 位的 RSA PEM")
}

func (c futuCredentials) sign(message string) (string, error) {
	data := []byte(message)
	alg := crypto.Hash(0)
	if _, ok := c.key.(*rsa.PrivateKey); ok {
		digest := sha256.Sum256(data)
		data = digest[:]
		alg = crypto.SHA256
	}
	raw, err := c.key.Sign(rand.Reader, data, alg)
	return base64.StdEncoding.EncodeToString(raw), err
}

type futuREST struct {
	origin   string
	http     *http.Client
	offset   atomic.Int64
	limitMu  sync.Mutex
	requests []time.Time
}

func newFutuREST() *futuREST {
	return &futuREST{origin: futuRESTOrigin, http: &http.Client{
		Timeout:       12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// Leave capacity for permission checks and other clients sharing the public IP.
func (c *futuREST) acquire(ctx context.Context) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		c.limitMu.Lock()
		now := time.Now()
		n := 0
		for n < len(c.requests) && now.Sub(c.requests[n]) >= time.Minute {
			n++
		}
		c.requests = c.requests[:copy(c.requests, c.requests[n:])]
		if len(c.requests) < 90 {
			c.requests = append(c.requests, now)
			c.limitMu.Unlock()
			return nil
		}
		wait := time.Minute - now.Sub(c.requests[0])
		c.limitMu.Unlock()
		if err := waitFutu(ctx, wait); err != nil {
			return err
		}
	}
}

func waitFutu(ctx context.Context, wait time.Duration) error {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

type futuResponse struct {
	RetCode    *int            `json:"ret_code"`
	Code       *int            `json:"code"`
	Data       json.RawMessage `json:"data"`
	Pagination struct {
		HasMore bool   `json:"has_more"`
		Token   string `json:"next_page_token"`
	} `json:"pagination"`
	Skipped []struct {
		Code   string `json:"code"`
		Reason string `json:"reason"`
	} `json:"skipped"`
	Error struct {
		Code string `json:"code"`
	} `json:"error"`
}

func (r futuResponse) code() int {
	if r.RetCode != nil {
		return *r.RetCode
	}
	if r.Code != nil {
		return *r.Code
	}
	return 0
}

func futuUpstreamError(status, code int, reason string) error {
	switch {
	case status == 401 || status == 403 || code <= -12000:
		return errors.New("富途 WebAPI 鉴权失败")
	case status == 439 || code == -9 || reason == "permission_denied":
		return errors.New("富途行情权限不足")
	case reason == "sub_quota_exceeded":
		return errors.New("富途实时订阅额度已用完")
	case code == -12:
		return errors.New("富途历史 K 线额度已用完")
	case code == -7 || reason == "invalid_symbol":
		return errFutuSymbol
	case status == 429 || code == -11:
		return errors.New("富途行情请求过于频繁")
	default:
		return errors.New("富途行情服务暂不可用")
	}
}

func (c *futuREST) timestamp() int64 { return time.Now().UnixMilli() + c.offset.Load() }

func (c *futuREST) syncClock(ctx context.Context) {
	if c.acquire(ctx) != nil {
		return
	}
	start := time.Now().UnixMilli()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.origin+"/api/v1.0/server-time", nil)
	if err != nil {
		return
	}
	response, err := c.http.Do(req)
	if err != nil {
		return
	}
	defer response.Body.Close()
	var clock struct {
		Millis int64 `json:"server_time_ms,string"`
	}
	if response.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&clock) == nil && clock.Millis > 0 {
		c.offset.Store(clock.Millis - (start+time.Now().UnixMilli())/2)
	}
}

func (c *futuREST) call(ctx context.Context, creds futuCredentials, method, endpoint string, query url.Values, body []byte, target any) (futuResponse, error) {
	var result futuResponse
	delay := time.Second
	synced := false
	for attempt := 0; attempt < 3; attempt++ {
		status, response, retry, err := c.request(ctx, creds, method, endpoint, query, body)
		if err != nil {
			return result, err
		}
		code := response.code()
		if status == http.StatusOK && code == 0 {
			if len(response.Data) == 0 || string(response.Data) == "null" || json.Unmarshal(response.Data, target) != nil {
				return result, errors.New("富途行情响应格式无效")
			}
			return response, nil
		}
		if !synced && attempt < 2 && (code == -12006 || status == 401) {
			c.syncClock(ctx)
			synced = true
			continue
		}
		if attempt < 2 && (status == 429 || status == 502 || status == 503 || status == 504 || code == -11 || code == -13) {
			if retry > 0 {
				delay = max(delay, retry)
			}
			if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) <= delay {
				return result, futuUpstreamError(status, code, response.Error.Code)
			}
			if err := waitFutu(ctx, delay); err != nil {
				return result, err
			}
			delay *= 2
			continue
		}
		return result, futuUpstreamError(status, code, response.Error.Code)
	}
	return result, errors.New("富途行情服务暂不可用")
}

func (c *futuREST) request(ctx context.Context, creds futuCredentials, method, endpoint string, query url.Values, body []byte) (int, futuResponse, time.Duration, error) {
	var result futuResponse
	if err := c.acquire(ctx); err != nil {
		return 0, result, 0, err
	}
	path := "/api/v1.0" + endpoint
	u := c.origin + path
	raw := strings.ReplaceAll(query.Encode(), "+", "%20")
	if raw != "" {
		u += "?" + raw
	}
	digest := ""
	if body != nil {
		sum := sha256.Sum256(body)
		digest = hex.EncodeToString(sum[:])
	}
	req, err := http.NewRequestWithContext(ctx, method, u, bytes.NewReader(body))
	if err != nil {
		return 0, result, 0, err
	}
	timestamp := strconv.FormatInt(c.timestamp(), 10)
	signature, err := creds.sign(strings.Join([]string{timestamp, method, req.URL.EscapedPath(), req.URL.RawQuery, digest}, "\n"))
	if err != nil {
		return 0, result, 0, errors.New("无法签署富途行情请求")
	}
	nonce, err := randomHex(16)
	if err != nil {
		return 0, result, 0, err
	}
	req.Header.Set("X-Api-Key", creds.appKey)
	req.Header.Set("Authorization", signature)
	req.Header.Set("X-Timestamp", timestamp)
	req.Header.Set("X-Nonce", nonce)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return 0, result, 0, ctx.Err()
		}
		return 0, result, 0, errors.New("无法连接富途 WebAPI")
	}
	defer resp.Body.Close()
	decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&result)
	if resp.StatusCode == http.StatusOK && decodeErr != nil {
		return 0, result, 0, errors.New("富途行情响应格式无效")
	}
	var retry time.Duration
	if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds >= 0 && seconds <= 3600 {
		retry = time.Duration(seconds) * time.Second
	} else if when, err := http.ParseTime(resp.Header.Get("Retry-After")); err == nil {
		retry = time.Until(when)
	}
	return resp.StatusCode, result, retry, nil
}

func futuCode(symbol string) string { return "US." + symbol }

func futuSymbolsBody(symbols []string) []byte {
	codes := make([]string, len(symbols))
	for i, symbol := range symbols {
		codes[i] = futuCode(symbol)
	}
	body, _ := json.Marshal(map[string][]string{"code_list": codes})
	return body
}

func futuSymbolFromCode(code string) (string, bool) {
	symbol, ok := strings.CutPrefix(code, "US.")
	return symbol, ok && futuUSSymbol.MatchString(symbol)
}

func futuUnavailableSymbol(symbol string, reason string) error {
	if reason == "permission_denied" || reason == "no_permission" {
		return fmt.Errorf("%s: %w", symbol, futuUpstreamError(200, -9, ""))
	}
	return fmt.Errorf("%s 暂无可用富途行情", symbol)
}
