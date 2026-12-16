package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
)

// Gemini adapts the Gemini generateContent API.
type Gemini struct {
	up config.Upstream
	hc *HTTPClient
}

// NewGemini creates a Gemini provider.
func NewGemini(up config.Upstream, hc *HTTPClient) *Gemini { return &Gemini{up: up, hc: hc} }

func (p *Gemini) ID() string             { return p.up.ID }
func (p *Gemini) Type() string           { return config.TypeGemini }
func (p *Gemini) Timeout() time.Duration { return time.Duration(p.up.TimeoutSec) * time.Second }
func (p *Gemini) SupportsImages() bool   { return false }

// BuildPayload converts an OpenAI chat request into a Gemini body.
func (p *Gemini) BuildPayload(req *ChatRequest) (map[string]any, error) {
	var system []string
	var contents []map[string]any
	callNames := map[string]string{}
	push := func(role string, parts []block) {
		if len(parts) == 0 {
			return
		}
		if n := len(contents); n > 0 && contents[n-1]["role"] == role {
			contents[n-1]["parts"] = append(contents[n-1]["parts"].([]block), parts...)
			return
		}
		contents = append(contents, map[string]any{"role": role, "parts": parts})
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
			var ps []block
			if t := joinText(parts); t != "" {
				ps = append(ps, block{"text": t})
			}
			for _, tc := range m.ToolCalls {
				callNames[tc.ID] = tc.Function.Name
				ps = append(ps, block{"functionCall": block{"name": tc.Function.Name, "args": argsObject(tc.Function.Arguments)}})
			}
			push("model", ps)
		case "tool", "function":
			name := callNames[m.ToolCallID]
			if name == "" {
				name = m.Name
			}
			if name == "" {
				name = "tool"
			}
			text := joinText(parts)
			var resp any = block{"content": text}
			if obj := argsObject(text); string(obj) != "{}" {
				resp = obj
			}
			push("user", []block{{"functionResponse": block{"name": name, "response": resp}}})
		default:
			var ps []block
			for _, part := range parts {
				switch {
				case part.IsText() && part.Text != "":
					ps = append(ps, block{"text": part.Text})
				case part.IsImage():
					if mime, data, ok := parseDataURL(part.ImageURL.URL); ok {
						ps = append(ps, block{"inlineData": block{"mimeType": mime, "data": data}})
					} else {
						ps = append(ps, block{"text": "[image] " + part.ImageURL.URL})
					}
				}
			}
			push("user", ps)
		}
	}
	if len(contents) == 0 {
		return nil, &UpstreamError{Target: p.up.ID, Kind: KindStatus, Status: 400, Message: "request has no user/assistant messages"}
	}
	payload := map[string]any{"contents": contents}
	if len(system) > 0 {
		payload["systemInstruction"] = block{"parts": []block{{"text": strings.Join(system, "\n\n")}}}
	}
	gc := block{}
	if req.Temperature != nil {
		gc["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		gc["topP"] = *req.TopP
	}
	if req.MaxTokens > 0 {
		gc["maxOutputTokens"] = req.MaxTokens
	}
	if len(req.Stop) > 0 {
		gc["stopSequences"] = req.Stop
	}
	if len(gc) > 0 {
		payload["generationConfig"] = gc
	}
	mode, fn := toolChoiceMode(req.ToolChoice)
	if len(req.Tools) > 0 && mode != "none" {
		decls := make([]block, 0, len(req.Tools))
		for _, t := range req.Tools {
			d := block{"name": t.Function.Name}
			if t.Function.Description != "" {
				d["description"] = t.Function.Description
			}
			if len(t.Function.Parameters) > 0 && string(t.Function.Parameters) != "null" {
				var schema any
				if err := json.Unmarshal(t.Function.Parameters, &schema); err == nil {
					d["parameters"] = sanitizeSchema(schema)
				}
			}
			decls = append(decls, d)
		}
		payload["tools"] = []block{{"functionDeclarations": decls}}
		switch mode {
		case "required":
			payload["toolConfig"] = block{"functionCallingConfig": block{"mode": "ANY"}}
		case "function":
			payload["toolConfig"] = block{"functionCallingConfig": block{"mode": "ANY", "allowedFunctionNames": []string{fn}}}
		}
	}
	return payload, nil
}

// sanitizeSchema removes JSON-Schema keys Gemini rejects.
func sanitizeSchema(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			switch k {
			case "$schema", "$id", "additionalProperties", "strict":
				continue
			}
			out[k] = sanitizeSchema(val)
		}
		return out
	case []any:
		for i := range t {
			t[i] = sanitizeSchema(t[i])
		}
		return t
	}
	return v
}

// Chat implements Provider.
func (p *Gemini) Chat(ctx context.Context, req *ChatRequest, model string) ([]byte, error) {
	model = strings.TrimPrefix(model, "models/")
	target := p.up.ID + "/" + model
	payload, err := p.BuildPayload(req)
	if err != nil {
		return nil, err
	}
	h := authHeaders(p.up.AuthType, "x-goog-api-key", p.up.APIKey, p.up.Headers)
	endpoint := p.up.BaseURL + "/models/" + url.PathEscape(model) + ":generateContent"
	body, err := p.hc.PostJSON(ctx, target, endpoint, h, payload)
	if err != nil {
		return nil, err
	}
	var r struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text         string `json:"text"`
					Thought      bool   `json:"thought"`
					FunctionCall *struct {
						Name string          `json:"name"`
						Args json.RawMessage `json:"args"`
					} `json:"functionCall"`
				} `json:"parts"`
			} `json:"content"`
			FinishReason string `json:"finishReason"`
		} `json:"candidates"`
		PromptFeedback *struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
		UsageMetadata *struct {
			PromptTokenCount     int `json:"promptTokenCount"`
			CandidatesTokenCount int `json:"candidatesTokenCount"`
			TotalTokenCount      int `json:"totalTokenCount"`
		} `json:"usageMetadata"`
		ResponseID   string `json:"responseId"`
		ModelVersion string `json:"modelVersion"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "invalid gemini response"}
	}
	var usage *Usage
	if u := r.UsageMetadata; u != nil {
		usage = &Usage{PromptTokens: u.PromptTokenCount, CompletionTokens: u.CandidatesTokenCount, TotalTokens: u.TotalTokenCount}
	}
	respModel := r.ModelVersion
	if respModel == "" {
		respModel = model
	}
	if len(r.Candidates) == 0 {
		if r.PromptFeedback != nil && r.PromptFeedback.BlockReason != "" {
			return buildResponse(r.ResponseID, respModel, "", "", nil, "content_filter", usage)
		}
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "gemini returned no candidates"}
	}
	c := r.Candidates[0]
	var text, reasoning strings.Builder
	var calls []ToolCall
	for _, part := range c.Content.Parts {
		switch {
		case part.FunctionCall != nil:
			args := string(part.FunctionCall.Args)
			if args == "" || args == "null" {
				args = "{}"
			}
			calls = append(calls, ToolCall{ID: fmt.Sprintf("call_%d", len(calls)), Type: "function", Function: FunctionCall{Name: part.FunctionCall.Name, Arguments: args}})
		case part.Thought:
			reasoning.WriteString(part.Text)
		default:
			text.WriteString(part.Text)
		}
	}
	finish := "stop"
	switch c.FinishReason {
	case "MAX_TOKENS":
		finish = "length"
	case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY":
		finish = "content_filter"
	}
	return buildResponse(r.ResponseID, respModel, text.String(), reasoning.String(), calls, finish, usage)
}

// Images implements Provider (unsupported; use an openai-type upstream).
func (p *Gemini) Images(context.Context, map[string]json.RawMessage, string) ([]byte, error) {
	return nil, &UpstreamError{Target: p.up.ID, Kind: KindUnsupported, Message: "gemini image generation is not supported by the gateway"}
}
