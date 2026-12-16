package provider

import (
	"context"
	"encoding/json"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
)

// OpenAI forwards to any OpenAI-compatible endpoint (OpenAI, DeepSeek,
// OpenRouter, OneAPI, Ollama /v1, LM Studio ...). The request body is
// passed through with only model/stream rewritten; the response body is
// returned verbatim (reasoning_content etc. preserved).
type OpenAI struct {
	up config.Upstream
	hc *HTTPClient
}

// NewOpenAI creates an OpenAI-compatible provider.
func NewOpenAI(up config.Upstream, hc *HTTPClient) *OpenAI { return &OpenAI{up: up, hc: hc} }

func (p *OpenAI) ID() string             { return p.up.ID }
func (p *OpenAI) Type() string           { return config.TypeOpenAI }
func (p *OpenAI) Timeout() time.Duration { return time.Duration(p.up.TimeoutSec) * time.Second }
func (p *OpenAI) SupportsImages() bool   { return p.up.Images }

func (p *OpenAI) headers() map[string]string {
	return authHeaders(p.up.AuthType, "bearer", p.up.APIKey, p.up.Headers)
}

// Chat implements Provider.
func (p *OpenAI) Chat(ctx context.Context, req *ChatRequest, model string) ([]byte, error) {
	target := p.up.ID + "/" + model
	payload := make(map[string]json.RawMessage, len(req.Raw)+2)
	for k, v := range req.Raw {
		payload[k] = v
	}
	if len(payload) == 0 {
		msgs, _ := json.Marshal(req.Messages)
		payload["messages"] = msgs
	}
	m, _ := json.Marshal(model)
	payload["model"] = m
	payload["stream"] = json.RawMessage("false")
	delete(payload, "stream_options")

	body, err := p.hc.PostJSON(ctx, target, p.up.BaseURL+"/chat/completions", p.headers(), payload)
	if err != nil {
		return nil, err
	}
	var check struct {
		Choices []json.RawMessage `json:"choices"`
	}
	if err := json.Unmarshal(body, &check); err != nil || len(check.Choices) == 0 {
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "upstream returned no choices: " + p.hc.redact.String(truncate(string(body), 200))}
	}
	return body, nil
}

// Images implements Provider.
func (p *OpenAI) Images(ctx context.Context, body map[string]json.RawMessage, model string) ([]byte, error) {
	target := p.up.ID + "/" + model
	if !p.up.Images {
		return nil, &UpstreamError{Target: target, Kind: KindUnsupported, Message: "images disabled for this upstream"}
	}
	payload := make(map[string]json.RawMessage, len(body)+1)
	for k, v := range body {
		payload[k] = v
	}
	m, _ := json.Marshal(model)
	payload["model"] = m
	delete(payload, "stream")
	out, err := p.hc.PostJSON(ctx, target, p.up.BaseURL+"/images/generations", p.headers(), payload)
	if err != nil {
		return nil, err
	}
	var check struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(out, &check); err != nil || len(check.Data) == 0 {
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "upstream returned no image data"}
	}
	return out, nil
}
