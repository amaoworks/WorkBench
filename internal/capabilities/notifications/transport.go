package notifications

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"workbench/internal/capabilities/webhooks"
)

var publicDialer = webhooks.RestrictedDialer(false)

func restrictedClient(timeout time.Duration) *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: publicDialer.DialContext, MaxResponseHeaderBytes: 32768}, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (c *Channels) request(ctx context.Context, url string, body any, headers map[string]string, out any) error {
	method := "GET"
	var data []byte
	if body != nil {
		method = "POST"
		data, _ = json.Marshal(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(data))
	if err != nil {
		return errors.New("请求地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.Client.Do(req)
	if err != nil {
		return errors.New("无法连接推送服务")
	}
	defer resp.Body.Close()
	decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(out)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || decodeErr != nil {
		return errors.New("推送服务响应异常")
	}
	return nil
}
