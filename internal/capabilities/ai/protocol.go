package ai

import (
	"encoding/json"

	"workbench/internal/contracts"
)

type Endpoint struct {
	API     string `json:"api"`
	BaseURL string `json:"baseUrl"`
	APIKey  string `json:"apiKey"`
}

type declaration struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

type request struct {
	Endpoint
	ID       string                `json:"id"`
	Op       string                `json:"op"`
	Model    string                `json:"model,omitempty"`
	Messages []contracts.AIMessage `json:"messages,omitempty"`
	Tools    []declaration         `json:"tools,omitempty"`
}

type frame struct {
	ID, Type, Text, Name, CallID, ResponseID string
	Models                                   []string
	Arguments                                json.RawMessage
	Usage                                    contracts.AIUsage
	Failed                                   bool
}
