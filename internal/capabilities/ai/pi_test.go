package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"workbench/internal/contracts"
)

const completion = `data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}

data: [DONE]

`
const toolCompletion = `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call1","type":"function","function":{"name":"news__create_digest","arguments":"{\"step\":%s}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":6,"completion_tokens":3}}

data: [DONE]

`

func TestPiProviders(t *testing.T) {
	r := NewRuntime("", nil, 0)
	defer r.Close()
	r.SetEnabled(true)
	for _, tc := range []struct{ api, path, key, body, listing string }{
		{"openai-responses", "/responses", "Authorization", `data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg1","content":[{"type":"output_text","text":"OK"}]}}

data: {"type":"response.completed","response":{"id":"r","status":"completed"}}

`, `{"data":[{"id":"mock"}]}`},
		{"openai-completions", "/chat/completions", "Authorization", completion, `{"data":[{"id":"mock"}]}`},
		{"anthropic-messages", "/v1/messages", "x-api-key", `event: message_start
data: {"type":"message_start","message":{"id":"m","role":"assistant","content":[],"usage":{"input_tokens":1,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}

event: message_stop
data: {"type":"message_stop"}

`, `{"data":[{"id":"mock"}]}`},
		{"google-generative-ai", "/models/mock:streamGenerateContent", "x-goog-api-key", `data: {"candidates":[{"content":{"parts":[{"text":"OK"}],"role":"model"},"finishReason":"STOP"}]}

`, `{"models":[{"name":"models/mock","supportedGenerationMethods":["generateContent"]},{"name":"models/embed","supportedGenerationMethods":["embedContent"]}]}`},
	} {
		t.Run(tc.api, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if !strings.Contains(req.Header.Get(tc.key), "secret") {
					t.Errorf("missing %s", tc.key)
				}
				if req.Method == "GET" {
					io.WriteString(w, tc.listing)
					return
				}
				body, _ := io.ReadAll(req.Body)
				if req.URL.Path != tc.path || strings.Contains(string(body), `"store":true`) || strings.Contains(string(body), `"tools":[{`) {
					t.Errorf("unexpected request %s %s", req.URL.Path, body)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			e := Endpoint{tc.api, server.URL, "secret"}
			models, err := r.ListModels(t.Context(), e)
			if err != nil || !slices.Equal(models, []string{"mock"}) {
				t.Fatalf("list %v %v", models, err)
			}
			p := &PiProvider{Runtime: r, Endpoint: e, Profiles: map[string]string{"default": "mock"}}
			v, err := p.generate(aiUserContext("owner"), "text", "text", contracts.GenerateRequest{Messages: []contracts.AIMessage{TextMessage("user", "question")}}, nil)
			if err != nil || v.Text != "OK" || v.Usage.Cost != nil {
				t.Fatalf("generation %+v %v", v, err)
			}
		})
	}
}

func TestPiNestedDigestAndStrictArguments(t *testing.T) {
	db := openAIDatabase(t)
	seedUsers(t, db.SQL())
	r := NewRuntime("", db.SQL(), 0)
	defer r.Close()
	r.SetEnabled(true)
	var bad atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(req.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		if strings.Contains(string(body), "news__create_digest") && !strings.Contains(string(body), "tool_call_id") {
			arg := "1"
			if bad.Load() {
				arg = `\"1\"`
			}
			fmt.Fprintf(w, toolCompletion, arg)
		} else {
			io.WriteString(w, completion)
		}
	}))
	defer server.Close()
	p := &PiProvider{Runtime: r, Endpoint: Endpoint{"openai-completions", server.URL, "key"}, Profiles: map[string]string{"default": "mock"}}
	text := NewTextService()
	text.SetProvider(p)
	var executed atomic.Int32
	tool := continuationWriteTool(&executed)
	tool.Name = "news.create_digest"
	tool.Module = "news"
	tool.Handler = func(ctx context.Context, c contracts.ToolCall) (contracts.ToolResult, error) {
		executed.Add(1)
		if contracts.IsAdmin(ctx) || contracts.UserID(ctx) != "owner" || c.ConfirmedBy != "" || c.IdempotencyKey == "" {
			t.Error("invalid tool principal or key")
		}
		v, err := text.GenerateText(ctx, contracts.TextRequest{Input: "nested", Feature: "news.digest"})
		raw, _ := json.Marshal(v)
		return contracts.ToolResult{Content: raw}, err
	}
	tools, err := NewToolRuntime(db.SQL(), []contracts.AITool{tool}, func(contracts.ModuleID) bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	g, _ := NewGateway(p, tools)
	ctx, cancel := context.WithTimeout(contracts.WithPrincipal(t.Context(), contracts.Principal{UserID: "owner", Role: contracts.RoleAdmin}), 10*time.Second)
	defer cancel()
	var recorded int
	input := contracts.GenerateRequest{Messages: []contracts.AIMessage{TextMessage("user", "digest")}, OnToolCompleted: func(context.Context, contracts.ToolExecution, contracts.ToolResult) error { recorded++; return nil }}
	v, err := g.Generate(ctx, input)
	if err != nil || v.Text != "OK" || recorded != 1 || executed.Load() != 1 || v.Usage.InputTokens != 11 {
		t.Fatalf("result %+v %v recorded=%d executed=%d", v, err, recorded, executed.Load())
	}
	bad.Store(true)
	if _, err = g.Generate(ctx, input); err == nil || executed.Load() != 1 || recorded != 2 {
		t.Fatalf("coerced input accepted: %v records=%d", err, recorded)
	}
	bad.Store(false)
	if _, err = db.SQL().Exec("UPDATE auth_users SET status='disabled' WHERE id='other'"); err != nil {
		t.Fatal(err)
	}
	if _, err = g.Generate(aiUserContext("other"), input); err != contracts.ErrUnauthenticated || recorded != 2 {
		t.Fatal("disabled user allowed")
	}
}
