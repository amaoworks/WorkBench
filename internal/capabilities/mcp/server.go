package mcp

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"

	"workbench/internal/capabilities/ai"
	"workbench/internal/contracts"
	"workbench/internal/foundation/auth"
	"workbench/internal/foundation/httpapi"
)

var versions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

func scope(t contracts.AITool) string {
	module := string(t.Module)
	switch module {
	case "core":
		if !strings.HasPrefix(t.Name, "notifications.") {
			return ""
		}
		module = "notifications"
	case "todo":
	case "investment", "news":
		if t.Risk != contracts.ToolRiskReadOnly {
			return ""
		}
	default:
		return ""
	}
	switch t.Risk {
	case contracts.ToolRiskReadOnly:
		return module + ":read"
	case contracts.ToolRiskLowWrite:
		return module + ":write"
	}
	return ""
}

type Server struct{ Runtime *ai.ToolRuntime }

func (s Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		w.Header().Set("Allow", "POST")
		w.WriteHeader(405)
		return
	}
	if v := r.Header.Get("MCP-Protocol-Version"); v != "" && !slices.Contains(versions, v) {
		httpapi.Error(w, 400, "invalid_version", "unsupported MCP protocol version")
		return
	}
	var req struct {
		JSONRPC string
		ID      json.RawMessage
		Method  string
		Params  struct {
			ProtocolVersion, Name string
			Arguments             json.RawMessage
		}
	}
	fail := func(code int, message string) {
		httpapi.Write(w, 200, map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": code, "message": message}})
	}
	var raw json.RawMessage
	if httpapi.Decode(w, r, &raw, 1<<20) != nil {
		fail(-32700, "Parse error")
		return
	}
	if json.Unmarshal(raw, &req) != nil || req.JSONRPC != "2.0" || req.Method == "" {
		fail(-32600, "Invalid Request")
		return
	}
	if req.ID == nil && strings.HasPrefix(req.Method, "notifications/") {
		w.WriteHeader(202)
		return
	}
	if len(req.ID) == 0 || !strings.ContainsRune(`"-0123456789`, rune(req.ID[0])) {
		req.ID = nil
		fail(-32600, "Invalid Request")
		return
	}
	var result any
	switch req.Method {
	case "initialize":
		v := req.Params.ProtocolVersion
		if !slices.Contains(versions, v) {
			v = versions[0]
		}
		result = map[string]any{
			"protocolVersion": v,
			"capabilities":    map[string]any{"tools": struct{}{}},
			"serverInfo":      map[string]string{"name": "WorkBench", "version": "1.0"},
		}
	case "ping":
		result = struct{}{}
	case "tools/list":
		tools := []any{}
		for _, t := range s.Runtime.AvailableTools() {
			if required := scope(t); required != "" && auth.HasScope(r.Context(), required) {
				tools = append(tools, map[string]any{
					"name":        t.Name,
					"description": t.Description,
					"inputSchema": t.ParametersSchema,
					"annotations": map[string]bool{"readOnlyHint": t.Risk == contracts.ToolRiskReadOnly},
				})
			}
		}
		result = map[string]any{"tools": tools}
	case "tools/call":
		var required string
		for _, t := range s.Runtime.AvailableTools() {
			if t.Name == req.Params.Name {
				required = scope(t)
				break
			}
		}
		if required == "" {
			fail(-32602, "Unknown tool")
			return
		}
		if !auth.RequireScope(w, r, required) {
			return
		}
		args := req.Params.Arguments
		if args == nil {
			args = json.RawMessage("{}")
		}
		call := contracts.ToolCall{ID: string(req.ID), Name: req.Params.Name, Arguments: args}
		if strings.HasSuffix(required, ":write") {
			key := r.Header.Get("Idempotency-Key")
			if key == "" {
				key = uuid.NewString()
			}
			call.IdempotencyKey = fmt.Sprintf("mcp:%s:%x", auth.CredentialID(r.Context()), sha256.Sum256([]byte(key)))
		}
		value, err := s.Runtime.ExecuteMetadataOnly(r.Context(), call)
		text := string(value.Content)
		if err != nil {
			text = "Tool execution failed"
		}
		result = map[string]any{"content": []map[string]string{{"type": "text", "text": text}}, "isError": err != nil}
	default:
		fail(-32601, "Method not found")
		return
	}
	httpapi.Write(w, 200, map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
}
