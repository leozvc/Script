package provider

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
)

// Anthropic adapts the Anthropic Messages API.
type Anthropic struct {
	up config.Upstream
	hc *HTTPClient
}

// NewAnthropic creates an Anthropic Messages provider.
func NewAnthropic(up config.Upstream, hc *HTTPClient) *Anthropic { return &Anthropic{up: up, hc: hc} }

func (p *Anthropic) ID() string             { return p.up.ID }
func (p *Anthropic) Type() string           { return config.TypeAnthropic }
func (p *Anthropic) Timeout() time.Duration { return time.Duration(p.up.TimeoutSec) * time.Second }
func (p *Anthropic) SupportsImages() bool   { return false }

type block = map[string]any

// BuildPayload converts an OpenAI chat request into an Anthropic body.
func (p *Anthropic) BuildPayload(req *ChatRequest, model string) (map[string]any, error) {
	var system []string
	var msgs []map[string]any
	push := func(role string, blocks []block) {
		if len(blocks) == 0 {
			return
		}
		if n := len(msgs); n > 0 && msgs[n-1]["role"] == role {
			msgs[n-1]["content"] = append(msgs[n-1]["content"].([]block), blocks...)
			return
		}
		msgs = append(msgs, map[string]any{"role": role, "content": blocks})
	}
	for _, m := range req.Messages {
		parts, err := m.Parts()
		if err != nil {
			return nil, err
		}
		switch m.Role {
		case "system", "developer":
			if t := joinText(parts); t != "" {
				system = append(system, t)
			}
		case "assistant":
			var blocks []block
			if t := joinText(parts); t != "" {
				blocks = append(blocks, block{"type": "text", "text": t})
			}
			for _, tc := range m.ToolCalls {
				blocks = append(blocks, block{"type": "tool_use", "id": tc.ID, "name": tc.Function.Name, "input": argsObject(tc.Function.Arguments)})
			}
			push("assistant", blocks)
		case "tool", "function":
			push("user", []block{{"type": "tool_result", "tool_use_id": m.ToolCallID, "content": joinText(parts)}})
		default:
			var blocks []block
			for _, part := range parts {
				switch {
				case part.IsText() && part.Text != "":
					blocks = append(blocks, block{"type": "text", "text": part.Text})
				case part.IsImage():
					if mime, data, ok := parseDataURL(part.ImageURL.URL); ok {
						blocks = append(blocks, block{"type": "image", "source": block{"type": "base64", "media_type": mime, "data": data}})
					} else {
						blocks = append(blocks, block{"type": "image", "source": block{"type": "url", "url": part.ImageURL.URL}})
					}
				}
			}
			push("user", blocks)
		}
	}
	if len(msgs) == 0 {
		return nil, &UpstreamError{Target: p.up.ID + "/" + model, Kind: KindStatus, Status: 400, Message: "request has no user/assistant messages"}
	}
	maxTokens := req.MaxTokens
	if maxTokens <= 0 {
		maxTokens = p.up.DefaultMaxTokens
	}
	payload := map[string]any{"model": model, "max_tokens": maxTokens, "messages": msgs}
	if len(system) > 0 {
		payload["system"] = strings.Join(system, "\n\n")
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		payload["stop_sequences"] = req.Stop
	}
	mode, fn := toolChoiceMode(req.ToolChoice)
	if len(req.Tools) > 0 && mode != "none" {
		tools := make([]block, 0, len(req.Tools))
		for _, t := range req.Tools {
			schema := t.Function.Parameters
			if len(schema) == 0 || string(schema) == "null" {
				schema = json.RawMessage(`{"type":"object","properties":{}}`)
			}
			tb := block{"name": t.Function.Name, "input_schema": schema}
			if t.Function.Description != "" {
				tb["description"] = t.Function.Description
			}
			tools = append(tools, tb)
		}
		payload["tools"] = tools
		switch mode {
		case "required":
			payload["tool_choice"] = block{"type": "any"}
		case "function":
			payload["tool_choice"] = block{"type": "tool", "name": fn}
		}
	}
	return payload, nil
}

// Chat implements Provider.
func (p *Anthropic) Chat(ctx context.Context, req *ChatRequest, model string) ([]byte, error) {
	target := p.up.ID + "/" + model
	payload, err := p.BuildPayload(req, model)
	if err != nil {
		return nil, err
	}
	h := authHeaders(p.up.AuthType, "x-api-key", p.up.APIKey, nil)
	h["anthropic-version"] = p.up.AnthropicVersion
	for k, v := range p.up.Headers {
		h[k] = v
	}
	body, err := p.hc.PostJSON(ctx, target, p.up.BaseURL+"/messages", h, payload)
	if err != nil {
		return nil, err
	}
	var r struct {
		ID      string `json:"id"`
		Model   string `json:"model"`
		Content []struct {
			Type     string          `json:"type"`
			Text     string          `json:"text"`
			Thinking string          `json:"thinking"`
			ID       string          `json:"id"`
			Name     string          `json:"name"`
			Input    json.RawMessage `json:"input"`
		} `json:"content"`
		StopReason string `json:"stop_reason"`
		Usage      struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "invalid anthropic response"}
	}
	var text, reasoning strings.Builder
	var calls []ToolCall
	for _, c := range r.Content {
		switch c.Type {
		case "text":
			text.WriteString(c.Text)
		case "thinking":
			reasoning.WriteString(c.Thinking)
		case "tool_use":
			args := string(c.Input)
			if args == "" || args == "null" {
				args = "{}"
			}
			calls = append(calls, ToolCall{ID: c.ID, Type: "function", Function: FunctionCall{Name: c.Name, Arguments: args}})
		}
	}
	finish := "stop"
	switch r.StopReason {
	case "max_tokens":
		finish = "length"
	case "tool_use":
		finish = "tool_calls"
	case "refusal":
		finish = "content_filter"
	}
	if r.Model == "" {
		r.Model = model
	}
	usage := &Usage{PromptTokens: r.Usage.InputTokens, CompletionTokens: r.Usage.OutputTokens, TotalTokens: r.Usage.InputTokens + r.Usage.OutputTokens}
	return buildResponse(r.ID, r.Model, text.String(), reasoning.String(), calls, finish, usage)
}

// Images implements Provider (unsupported).
func (p *Anthropic) Images(context.Context, map[string]json.RawMessage, string) ([]byte, error) {
	return nil, &UpstreamError{Target: p.up.ID, Kind: KindUnsupported, Message: "anthropic has no image generation"}
}
