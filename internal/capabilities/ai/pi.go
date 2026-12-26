package ai

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"workbench/internal/contracts"
)

type PiProvider struct {
	Runtime  *Runtime
	Endpoint Endpoint
	Profiles map[string]string
	tools    *ToolRuntime
}

func (p *PiProvider) Models() ([]string, string) {
	def := p.Profiles["default"]
	ids := []string{def}
	for key, id := range p.Profiles {
		if key == "model:"+id && id != def {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids, def
}

func (p *PiProvider) ProfileModel(profile string) string {
	if profile == "" || profile == "model:"+p.Profiles["default"] {
		profile = "default"
	}
	return p.Profiles[profile]
}

func (r *Runtime) ListModels(ctx context.Context, e Endpoint) ([]string, error) {
	f, err := r.run(ctx, request{Op: "models", Endpoint: e}, nil)
	return f.Models, err
}

func (p *PiProvider) Generate(ctx context.Context, in contracts.GenerateRequest) (contracts.GenerateResult, error) {
	return p.generate(ctx, "chat", "chat", in, nil)
}

func (p *PiProvider) Stream(ctx context.Context, in contracts.GenerateRequest) (contracts.AIStream, error) {
	ctx, cancel := context.WithCancel(ctx)
	s := &gatewayStream{events: make(chan contracts.AIStreamEvent, 32), cancel: cancel}
	go func() {
		defer close(s.events)
		defer cancel()
		result, err := p.generate(ctx, "chat", "chat", in, s.events)
		if err != nil {
			sendStreamError(ctx, s.events, err)
			return
		}
		select {
		case s.events <- contracts.AIStreamEvent{Type: "response.completed", Done: true, Result: &result}:
		case <-ctx.Done():
		}
	}()
	return s, nil
}

func (p *PiProvider) Test(ctx context.Context) error {
	_, err := p.generate(ctx, "test", "test", contracts.GenerateRequest{Messages: []contracts.AIMessage{TextMessage("user", "Reply with OK.")}}, nil)
	return err
}

func (p *PiProvider) generate(ctx context.Context, op, feature string, in contracts.GenerateRequest, events chan<- contracts.AIStreamEvent) (result contracts.GenerateResult, err error) {
	uid, err := contracts.RequireUserID(ctx)
	if err != nil {
		return result, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	req := request{Endpoint: p.Endpoint, Op: op, Model: p.ProfileModel(in.Profile), Messages: in.Messages}
	if req.Model == "" {
		return result, errors.New("unknown model")
	}
	aliases := map[string]contracts.AITool{}
	if op == "chat" && p.tools != nil {
		for _, t := range p.tools.AvailableTools() {
			name := strings.ReplaceAll(t.Name, ".", "__")
			if _, exists := aliases[name]; exists {
				return result, errors.New("ambiguous tool alias")
			}
			aliases[name] = t
			req.Tools = append(req.Tools, declaration{name, t.Description, t.ParametersSchema})
		}
	}
	emit := func(ctx context.Context, e contracts.AIStreamEvent) {
		if events != nil {
			select {
			case events <- e:
			case <-ctx.Done():
			}
		}
	}
	turns := 0
	f, err := p.Runtime.run(ctx, req, func(callCtx context.Context, f frame) (string, error) {
		switch f.Type {
		case "delta":
			emit(callCtx, contracts.AIStreamEvent{Type: "delta", Text: f.Text})
		case "usage":
			turns++
			addUsage(&result.Usage, f.Usage)
			return "", p.Runtime.record(ctx, uid, req, feature, f.Usage, f.Failed)
		case "tool.call":
			t, ok := aliases[f.Name]
			if !ok || f.CallID == "" || len(result.ToolExecutions) >= 16 {
				return "", errors.New("invalid tool request")
			}
			user, err := p.tools.queries.GetAuthUser(callCtx, uid)
			if err != nil || user.Status != "active" {
				return "", contracts.ErrUnauthenticated
			}
			toolCtx := contracts.WithPrincipal(callCtx, contracts.Principal{UserID: uid, Role: contracts.RoleUser})
			key := in.MessageID + ":" + f.CallID
			call := contracts.ToolCall{
				ID: f.CallID, Name: t.Name, Arguments: f.Arguments,
				ConversationID: in.ConversationID, MessageID: in.MessageID,
				IdempotencyKey: key, ConfirmedBy: "",
			}
			output, err := p.tools.Execute(toolCtx, call)
			execution := contracts.ToolExecution{CallID: f.CallID, Name: t.Name, Label: t.Description, Risk: t.Risk, Status: "succeeded"}
			if err != nil {
				execution.Status = "failed"
				execution.Error = "工具调用失败"
			}
			result.ToolExecutions = append(result.ToolExecutions, execution)
			if in.OnToolCompleted != nil {
				if e := in.OnToolCompleted(toolCtx, execution, output); e != nil {
					return "", e
				}
			}
			emit(callCtx, contracts.AIStreamEvent{Type: "tool.completed", Tool: &execution})
			if err != nil {
				return "", errors.New("tool execution failed")
			}
			return redact(output.Content), nil
		}
		return "", nil
	})
	if err != nil && turns == 0 && !errors.Is(err, ErrUnavailable) {
		_ = p.Runtime.record(ctx, uid, req, feature, contracts.AIUsage{}, true)
	}
	result.Provider = req.API
	result.Text = f.Text
	result.ResponseID = f.ResponseID
	return result, err
}
