package provider

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
)

func TestRedactorMasksSecretsAndPatterns(t *testing.T) {
	r := NewRedactor("my-custom-gateway-secret-999")
	in := `err Authorization: Bearer tok_abcdef123456 key=rawsecret123 sk-proj_abc123456789 AIzaSyA12345678901234567890123 my-custom-gateway-secret-999`
	out := r.String(in)
	for _, leak := range []string{"tok_abcdef123456", "rawsecret123", "proj_abc123456789", "AIzaSyA12345678901234567890123", "my-custom-gateway-secret-999"} {
		if strings.Contains(out, leak) {
			t.Errorf("redacted output leaked %q: %s", leak, out)
		}
	}
}

func TestAnthropicAdapterRoundTrip(t *testing.T) {
	var gotKey, gotAuth, gotVer string
	var gotBody map[string]any

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" {
			http.NotFound(w, r)
			return
		}
		gotKey = r.Header.Get("x-api-key")
		gotAuth = r.Header.Get("Authorization")
		gotVer = r.Header.Get("anthropic-version")
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Errorf("decode request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "msg_123",
			"model": "claude-sonnet-4-6",
			"content": [
				{"type": "thinking", "thinking": "step by step"},
				{"type": "text", "text": "Hello from Claude"},
				{"type": "tool_use", "id": "toolu_1", "name": "draw", "input": {"prompt": "cat"}}
			],
			"stop_reason": "tool_use",
			"usage": {"input_tokens": 12, "output_tokens": 34}
		}`))
	}))
	defer ts.Close()

	cfg := config.Default()
	cfg.AllowNoAuth = true
	cfg.Upstreams = []config.Upstream{{
		ID:       "claude",
		Type:     config.TypeAnthropic,
		BaseURL:  ts.URL + "/v1",
		APIKey:   "sk-ant-test-key-123456",
		AuthType: "anthropic-dual",
		Models:   []string{"claude-sonnet-4-6"},
	}}
	cfg.Finalize()
	router, err := NewRouter(cfg, "test-gw")
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()

	req, err := ParseChatRequest([]byte(`{
		"model": "claude/claude-sonnet-4-6",
		"messages": [
			{"role": "system", "content": "Be brief"},
			{"role": "user", "content": [
				{"type": "text", "text": "Look at this"},
				{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
			]}
		],
		"tools": [{"type": "function", "function": {"name": "draw", "parameters": {"type": "object"}}}],
		"tool_choice": "required"
	}`))
	if err != nil {
		t.Fatal(err)
	}
	out, err := router.Chat(context.Background(), req)
	if err != nil {
		t.Fatalf("Chat failed: %v", err)
	}
	if gotKey != "sk-ant-test-key-123456" || gotAuth != "Bearer sk-ant-test-key-123456" || gotVer != "2023-06-01" {
		t.Fatalf("unexpected headers: key=%q auth=%q ver=%q", gotKey, gotAuth, gotVer)
	}
	if gotBody["system"] != "Be brief" {
		t.Fatalf("system = %#v, want Be brief", gotBody["system"])
	}
	var resp ChatResponse
	if err := json.Unmarshal(out.Body, &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Choices[0].Message.Content != "Hello from Claude" {
		t.Fatalf("content = %q", resp.Choices[0].Message.Content)
	}
	if resp.Choices[0].Message.ReasoningContent != "step by step" {
		t.Fatalf("reasoning = %q", resp.Choices[0].Message.ReasoningContent)
	}
	if len(resp.Choices[0].Message.ToolCalls) != 1 || resp.Choices[0].Message.ToolCalls[0].Function.Name != "draw" {
		t.Fatalf("unexpected tool calls: %#v", resp.Choices[0].Message.ToolCalls)
	}
	if resp.Choices[0].FinishReason != "tool_calls" || resp.Usage.TotalTokens != 46 {
		t.Fatalf("finish=%q usage=%#v", resp.Choices[0].FinishReason, resp.Usage)
	}
}

func TestGeminiAdapterRoundTrip(t *testing.T) {
	var gotKey, gotPath string
	var gotBody map[string]any

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotKey = r.Header.Get("x-goog-api-key")
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"responseId": "resp_g1",
			"modelVersion": "gemini-2.5-flash",
			"candidates": [{
				"content": {"role": "model", "parts": [
					{"text": "hidden chain", "thought": true},
					{"text": "Hello from Gemini"}
				]},
				"finishReason": "STOP"
			}],
			"usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 7, "totalTokenCount": 12}
		}`))
	}))
	defer ts.Close()

	cfg := config.Default()
	cfg.AllowNoAuth = true
	cfg.Upstreams = []config.Upstream{{
		ID:      "gemini",
		Type:    config.TypeGemini,
		BaseURL: ts.URL + "/v1beta",
		APIKey:  "AIzaSyTestKey12345678901234567890",
		Models:  []string{"gemini-2.5-flash"},
	}}
	cfg.Finalize()
	router, err := NewRouter(cfg, "test-gw")
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()

	req, err := ParseChatRequest([]byte(`{
		"model": "gemini-2.5-flash",
		"messages": [
			{"role": "system", "content": "Answer in Chinese"},
			{"role": "user", "content": "Hi"}
		],
		"tools": [{"type": "function", "function": {
			"name": "ping",
			"parameters": {"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "additionalProperties": false, "properties": {}}
		}}]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	out, err := router.Chat(context.Background(), req)
	if err != nil {
		t.Fatalf("Chat failed: %v", err)
	}
	if gotKey != "AIzaSyTestKey12345678901234567890" {
		t.Fatalf("x-goog-api-key = %q", gotKey)
	}
	if gotPath != "/v1beta/models/gemini-2.5-flash:generateContent" {
		t.Fatalf("path = %q", gotPath)
	}
	rawSent, _ := json.Marshal(gotBody)
	if strings.Contains(string(rawSent), "additionalProperties") || strings.Contains(string(rawSent), "$schema") {
		t.Fatalf("schema not sanitized: %s", rawSent)
	}
	var resp ChatResponse
	if err := json.Unmarshal(out.Body, &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Choices[0].Message.Content != "Hello from Gemini" || resp.Choices[0].Message.ReasoningContent != "hidden chain" {
		t.Fatalf("unexpected response: %#v", resp.Choices[0].Message)
	}
}

func TestRouterFailoverAndCircuitBreaker(t *testing.T) {
	var primaryHits atomic.Int32
	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryHits.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"message":"overloaded with sk-primary-leak-123456"}}`))
	}))
	defer primary.Close()

	secondary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["stream"] != false {
			t.Errorf("expected stream=false, got %#v", body["stream"])
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"ok-2","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"from backup"},"finish_reason":"stop"}]}`))
	}))
	defer secondary.Close()

	cfg := config.Default()
	cfg.AllowNoAuth = true
	cfg.CircuitThreshold = 2
	cfg.CircuitCooldownSec = 60
	cfg.Upstreams = []config.Upstream{
		{ID: "p1", Type: config.TypeOpenAI, BaseURL: primary.URL + "/v1", APIKey: "sk-primary-leak-123456", Models: []string{"m1"}},
		{ID: "p2", Type: config.TypeOpenAI, BaseURL: secondary.URL + "/v1", Models: []string{"m2"}},
	}
	cfg.Models = []config.ModelAlias{{Name: "auto", Targets: []string{"p1/m1", "p2/m2"}}}
	cfg.Finalize()

	router, err := NewRouter(cfg, "test-gw")
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()

	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	router.Now = func() time.Time { return now }

	req, _ := ParseChatRequest([]byte(`{"model":"auto","messages":[{"role":"user","content":"hi"}]}`))

	// First two requests hit p1 (fails) and fall over to p2; 2nd failure trips circuit.
	for i := 1; i <= 2; i++ {
		out, err := router.Chat(context.Background(), req)
		if err != nil {
			t.Fatalf("call %d failed: %v", i, err)
		}
		if out.Target.Name() != "p2/m2" || out.Attempts != 2 {
			t.Fatalf("call %d: target=%s attempts=%d", i, out.Target.Name(), out.Attempts)
		}
	}
	if primaryHits.Load() != 2 {
		t.Fatalf("primaryHits = %d, want 2", primaryHits.Load())
	}

	// Third request should route straight to p2 (p1 circuit is open and moved to end).
	out, err := router.Chat(context.Background(), req)
	if err != nil {
		t.Fatalf("call 3 failed: %v", err)
	}
	if out.Target.Name() != "p2/m2" || out.Attempts != 1 {
		t.Fatalf("call 3: target=%s attempts=%d, want p2/m2 in 1 attempt", out.Target.Name(), out.Attempts)
	}
	if primaryHits.Load() != 2 {
		t.Fatalf("primaryHits = %d, circuit should have skipped p1", primaryHits.Load())
	}

	// After cooldown, p1 is tried first again.
	now = now.Add(61 * time.Second)
	out, err = router.Chat(context.Background(), req)
	if err != nil {
		t.Fatalf("call 4 failed: %v", err)
	}
	if out.Attempts != 2 || primaryHits.Load() != 3 {
		t.Fatalf("after cooldown expected p1 probe: attempts=%d primaryHits=%d", out.Attempts, primaryHits.Load())
	}
}

func TestRouterNoFailoverOn400AndResponseSizeLimit(t *testing.T) {
	var secondHits atomic.Int32
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"invalid param"}}`))
	}))
	defer bad.Close()

	huge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secondHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"` + strings.Repeat("a", 512) + `"}}]}`))
	}))
	defer huge.Close()

	cfg := config.Default()
	cfg.AllowNoAuth = true
	cfg.MaxResponseBytes = 128
	cfg.Upstreams = []config.Upstream{
		{ID: "bad", Type: config.TypeOpenAI, BaseURL: bad.URL + "/v1", Models: []string{"m"}},
		{ID: "huge", Type: config.TypeOpenAI, BaseURL: huge.URL + "/v1", Models: []string{"big"}},
	}
	cfg.Models = []config.ModelAlias{{Name: "chain", Targets: []string{"bad/m", "huge/big"}}}
	cfg.Finalize()

	router, err := NewRouter(cfg, "test-gw")
	if err != nil {
		t.Fatal(err)
	}
	defer router.Close()

	req, _ := ParseChatRequest([]byte(`{"model":"chain","messages":[{"role":"user","content":"hi"}]}`))
	_, err = router.Chat(context.Background(), req)
	var ue *UpstreamError
	if !errors.As(err, &ue) || ue.Status != 400 {
		t.Fatalf("expected 400 UpstreamError, got %v", err)
	}
	if secondHits.Load() != 0 {
		t.Fatalf("400 must not fail over to secondary")
	}

	req2, _ := ParseChatRequest([]byte(`{"model":"huge/big","messages":[{"role":"user","content":"hi"}]}`))
	_, err = router.Chat(context.Background(), req2)
	var ex *ExhaustedError
	if !errors.As(err, &ex) || ex.Last() == nil || ex.Last().Kind != KindTooLarge {
		t.Fatalf("expected KindTooLarge error, got %v", err)
	}
}
