package contracts

import (
	"context"
	"encoding/json"
)

type ToolRisk string

const (
	ToolRiskReadOnly  ToolRisk = "read_only"
	ToolRiskLowWrite  ToolRisk = "low_write"
	ToolRiskHighWrite ToolRisk = "high_write"
)

type GenerateRequest struct {
	Profile        string
	Messages       []AIMessage
	Tools          []AITool
	Items          []json.RawMessage
	ConversationID string
	MessageID      string
	// OnToolCompleted records executed results before the gateway starts another tool or round.
	// An error stops generation. The callback also runs when cancellation occurred during execution.
	OnToolCompleted func(context.Context, ToolExecution, ToolResult) error `json:"-"`
}

type AIMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type GenerateResult struct {
	Provider       string
	ResponseID     string
	Text           string
	ToolCalls      []ToolCall
	OutputItems    []json.RawMessage
	ToolExecutions []ToolExecution
	Usage          AIUsage
}

type ToolExecution struct {
	CallID string   `json:"callId"`
	Name   string   `json:"name"`
	Label  string   `json:"label"`
	Risk   ToolRisk `json:"risk"`
	Status string   `json:"status"`
	Error  string   `json:"error,omitempty"`
}

type AIUsage struct {
	InputTokens      int64    `json:"inputTokens"`
	OutputTokens     int64    `json:"outputTokens"`
	CacheReadTokens  int64    `json:"cacheReadTokens"`
	CacheWriteTokens int64    `json:"cacheWriteTokens"`
	Cost             *float64 `json:"cost,omitempty"`
}

type AIStreamEvent struct {
	Type   string
	Text   string
	Result *GenerateResult
	Tool   *ToolExecution
	Done   bool
	Err    error
}

type AIStream interface {
	Events() <-chan AIStreamEvent
	Close() error
}

type AIProvider interface {
	Generate(context.Context, GenerateRequest) (GenerateResult, error)
	Stream(context.Context, GenerateRequest) (AIStream, error)
}

type AITool struct {
	Name             string
	Module           ModuleID
	SchemaVersion    int
	Description      string
	ParametersSchema json.RawMessage
	Risk             ToolRisk
	Handler          ToolHandler
}

type ToolHandler func(context.Context, ToolCall) (ToolResult, error)

type ToolCall struct {
	ID             string
	Name           string
	Arguments      json.RawMessage
	IdempotencyKey string
	ConfirmedBy    string
	ConversationID string
	MessageID      string
}

type ToolResult struct {
	Content json.RawMessage
}
