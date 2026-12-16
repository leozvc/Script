// Package provider adapts OpenAI-compatible, Anthropic Messages and Gemini
// generateContent upstreams behind one OpenAI /v1/chat/completions shape,
// and routes requests across them with failover and a circuit breaker.
package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// FunctionCall is the OpenAI function call payload.
type FunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// ToolCall is an OpenAI tool call. Index is only used in stream deltas.
type ToolCall struct {
	Index    *int         `json:"index,omitempty"`
	ID       string       `json:"id,omitempty"`
	Type     string       `json:"type"`
	Function FunctionCall `json:"function"`
}

// Message is an OpenAI chat message. Content is kept raw because it may be
// a string, null, or an array of content parts.
type Message struct {
	Role       string          `json:"role"`
	Content    json.RawMessage `json:"content,omitempty"`
	Name       string          `json:"name,omitempty"`
	ToolCalls  []ToolCall      `json:"tool_calls,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
}

// ImageURL accepts both {"url": "..."} and a bare string.
type ImageURL struct {
	URL    string `json:"url"`
	Detail string `json:"detail,omitempty"`
}

// UnmarshalJSON implements the string-or-object form.
func (u *ImageURL) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) > 0 && b[0] == '"' {
		return json.Unmarshal(b, &u.URL)
	}
	type plain ImageURL
	return json.Unmarshal(b, (*plain)(u))
}

// ContentPart is one element of an array-form message content.
type ContentPart struct {
	Type     string    `json:"type"`
	Text     string    `json:"text,omitempty"`
	ImageURL *ImageURL `json:"image_url,omitempty"`
}

// IsText reports whether the part carries text.
func (p ContentPart) IsText() bool { return p.Type == "text" || p.Type == "input_text" }

// IsImage reports whether the part carries an image URL.
func (p ContentPart) IsImage() bool {
	return (p.Type == "image_url" || p.Type == "input_image") && p.ImageURL != nil && p.ImageURL.URL != ""
}

// Parts normalizes the message content into content parts.
func (m Message) Parts() ([]ContentPart, error) {
	raw := bytes.TrimSpace(m.Content)
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	if raw[0] == '"' {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, fmt.Errorf("invalid message content: %w", err)
		}
		if s == "" {
			return nil, nil
		}
		return []ContentPart{{Type: "text", Text: s}}, nil
	}
	var parts []ContentPart
	if err := json.Unmarshal(raw, &parts); err != nil {
		return nil, fmt.Errorf("invalid message content: %w", err)
	}
	return parts, nil
}

func joinText(parts []ContentPart) string {
	var b strings.Builder
	for _, p := range parts {
		if p.IsText() && p.Text != "" {
			if b.Len() > 0 {
				b.WriteString("\n")
			}
			b.WriteString(p.Text)
		}
	}
	return b.String()
}

// ToolFunction is an OpenAI function tool definition.
type ToolFunction struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

// Tool is an OpenAI tool definition.
type Tool struct {
	Type     string       `json:"type"`
	Function ToolFunction `json:"function"`
}

// ChatRequest is the parsed OpenAI chat request. Raw keeps every original
// top-level field so OpenAI-compatible upstreams receive unknown fields
// (reasoning_effort, response_format, ...) untouched.
type ChatRequest struct {
	Model       string
	Messages    []Message
	Temperature *float64
	TopP        *float64
	MaxTokens   int
	Stop        []string
	Stream      bool
	Tools       []Tool
	ToolChoice  json.RawMessage
	Raw         map[string]json.RawMessage
}

// ParseChatRequest decodes and minimally validates an OpenAI chat body.
func ParseChatRequest(body []byte) (*ChatRequest, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("invalid JSON body: %w", err)
	}
	var v struct {
		Model               string          `json:"model"`
		Messages            []Message       `json:"messages"`
		Temperature         *float64        `json:"temperature"`
		TopP                *float64        `json:"top_p"`
		MaxTokens           *int            `json:"max_tokens"`
		MaxCompletionTokens *int            `json:"max_completion_tokens"`
		Stop                json.RawMessage `json:"stop"`
		Stream              bool            `json:"stream"`
		Tools               []Tool          `json:"tools"`
		ToolChoice          json.RawMessage `json:"tool_choice"`
	}
	if err := json.Unmarshal(body, &v); err != nil {
		return nil, fmt.Errorf("invalid chat request: %w", err)
	}
	if len(v.Messages) == 0 {
		return nil, errors.New("messages must be a non-empty array")
	}
	for i, m := range v.Messages {
		if m.Role == "" {
			return nil, fmt.Errorf("messages[%d].role is required", i)
		}
		if _, err := m.Parts(); err != nil {
			return nil, fmt.Errorf("messages[%d]: %w", i, err)
		}
	}
	req := &ChatRequest{
		Model: strings.TrimSpace(v.Model), Messages: v.Messages, Temperature: v.Temperature,
		TopP: v.TopP, Stream: v.Stream, Tools: v.Tools, ToolChoice: v.ToolChoice, Raw: raw,
	}
	if v.MaxCompletionTokens != nil {
		req.MaxTokens = *v.MaxCompletionTokens
	} else if v.MaxTokens != nil {
		req.MaxTokens = *v.MaxTokens
	}
	if s := bytes.TrimSpace(v.Stop); len(s) > 0 && string(s) != "null" {
		if s[0] == '"' {
			var one string
			if err := json.Unmarshal(s, &one); err != nil {
				return nil, fmt.Errorf("invalid stop: %w", err)
			}
			req.Stop = []string{one}
		} else if err := json.Unmarshal(s, &req.Stop); err != nil {
			return nil, fmt.Errorf("invalid stop: %w", err)
		}
	}
	return req, nil
}

// ChatResponse is the OpenAI chat completion response shape.
type ChatResponse struct {
	ID      string   `json:"id"`
	Object  string   `json:"object"`
	Created int64    `json:"created"`
	Model   string   `json:"model"`
	Choices []Choice `json:"choices"`
	Usage   *Usage   `json:"usage,omitempty"`
}

// Choice is one completion choice.
type Choice struct {
	Index        int         `json:"index"`
	Message      RespMessage `json:"message"`
	FinishReason string      `json:"finish_reason"`
}

// RespMessage is the assistant message in a completion.
type RespMessage struct {
	Role             string     `json:"role"`
	Content          string     `json:"content"`
	ReasoningContent string     `json:"reasoning_content,omitempty"`
	ToolCalls        []ToolCall `json:"tool_calls,omitempty"`
}

// Usage is token accounting.
type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

func buildResponse(id, model, text, reasoning string, calls []ToolCall, finish string, usage *Usage) ([]byte, error) {
	if id == "" {
		id = fmt.Sprintf("chatcmpl-gw%d", time.Now().UnixNano())
	}
	if len(calls) > 0 && (finish == "" || finish == "stop") {
		finish = "tool_calls"
	}
	if finish == "" {
		finish = "stop"
	}
	return json.Marshal(ChatResponse{
		ID: id, Object: "chat.completion", Created: time.Now().Unix(), Model: model,
		Choices: []Choice{{Message: RespMessage{Role: "assistant", Content: text, ReasoningContent: reasoning, ToolCalls: calls}, FinishReason: finish}},
		Usage:   usage,
	})
}

// Provider is one upstream endpoint.
type Provider interface {
	ID() string
	Type() string
	Timeout() time.Duration
	SupportsImages() bool
	// Chat returns an OpenAI chat.completion JSON body.
	Chat(ctx context.Context, req *ChatRequest, model string) ([]byte, error)
	// Images forwards an OpenAI images/generations body.
	Images(ctx context.Context, body map[string]json.RawMessage, model string) ([]byte, error)
}

// Error kinds.
const (
	KindStatus      = "status"
	KindNetwork     = "network"
	KindTimeout     = "timeout"
	KindDecode      = "decode"
	KindTooLarge    = "too_large"
	KindUnsupported = "unsupported"
)

// UpstreamError describes a failed upstream call. Message is always redacted.
type UpstreamError struct {
	Target  string
	Kind    string
	Status  int
	Message string
}

func (e *UpstreamError) Error() string {
	var b strings.Builder
	if e.Target != "" {
		b.WriteString(e.Target)
		b.WriteString(": ")
	}
	switch e.Kind {
	case KindStatus:
		fmt.Fprintf(&b, "HTTP %d", e.Status)
	default:
		b.WriteString(e.Kind)
	}
	if e.Message != "" {
		b.WriteString(": ")
		b.WriteString(e.Message)
	}
	return b.String()
}

// Failover reports whether trying the next target makes sense. Client
// errors that will fail identically everywhere (400/413/422) do not.
func (e *UpstreamError) Failover() bool {
	if e.Kind == KindStatus {
		switch e.Status {
		case 400, 413, 422:
			return false
		}
	}
	return true
}

// CountsAsFailure reports whether the error should trip the circuit breaker.
func (e *UpstreamError) CountsAsFailure() bool {
	switch e.Kind {
	case KindNetwork, KindTimeout, KindDecode:
		return true
	case KindStatus:
		return e.Status >= 500 || e.Status == 429 || e.Status == 401 || e.Status == 403 || e.Status == 402
	}
	return false
}

// ErrUnknownModel is returned when a model name cannot be resolved.
var ErrUnknownModel = errors.New("unknown model")

// ExhaustedError is returned when every target in the chain failed.
type ExhaustedError struct {
	Errors []*UpstreamError
}

func (e *ExhaustedError) Error() string {
	msgs := make([]string, len(e.Errors))
	for i, x := range e.Errors {
		msgs[i] = x.Error()
	}
	return "all upstreams failed: " + strings.Join(msgs, "; ")
}

// Last returns the last underlying error (nil when none was attempted).
func (e *ExhaustedError) Last() *UpstreamError {
	if len(e.Errors) == 0 {
		return nil
	}
	return e.Errors[len(e.Errors)-1]
}
