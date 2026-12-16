package server

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"siri-llm-shadowrocket/gateway/internal/config"
	"siri-llm-shadowrocket/gateway/internal/provider"
)

func newTestServer(t *testing.T, cfg *config.Config, logBuf *bytes.Buffer) *httptest.Server {
	t.Helper()
	cfg.Finalize()
	if err := cfg.Validate(); err != nil {
		t.Fatalf("invalid test config: %v", err)
	}
	router, err := provider.NewRouter(cfg, "siri-gateway/test")
	if err != nil {
		t.Fatalf("NewRouter: %v", err)
	}
	t.Cleanup(router.Close)
	var out io.Writer = io.Discard
	if logBuf != nil {
		out = logBuf
	}
	logger := slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: slog.LevelDebug}))
	srv := New(cfg, router, logger, "2.0.0-test")
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts
}

func TestHealthzAuthModelsChatFailoverImages(t *testing.T) {
	const gwToken = "gateway-token-0123456789abcdef"
	const leakKey = "sk-upstream-super-secret-999999"

	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"boom with key ` + leakKey + `"}}`))
	}))
	defer failing.Close()

	authFail := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"bad upstream key ` + leakKey + `"}}`))
	}))
	defer authFail.Close()

	anthropicMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "msg_ok",
			"model": "claude-sonnet-4-6",
			"content": [{"type": "text", "text": "backup ok"}],
			"stop_reason": "end_turn",
			"usage": {"input_tokens": 3, "output_tokens": 4}
		}`))
	}))
	defer anthropicMock.Close()

	openaiImgMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"created":1,"data":[{"b64_json":"aGVsbG8="}]}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer openaiImgMock.Close()

	var logs bytes.Buffer
	cfg := config.Default()
	cfg.AuthTokens = []string{gwToken}
	cfg.MaxRequestBytes = 4096
	cfg.Upstreams = []config.Upstream{
		{ID: "fail", Type: config.TypeOpenAI, BaseURL: failing.URL + "/v1", APIKey: leakKey, Models: []string{"m-fail"}},
		{ID: "badauth", Type: config.TypeOpenAI, BaseURL: authFail.URL + "/v1", APIKey: leakKey, Models: []string{"m-auth"}},
		{ID: "claude", Type: config.TypeAnthropic, BaseURL: anthropicMock.URL + "/v1", APIKey: "sk-ant-ok-1234567890", Models: []string{"claude-sonnet-4-6"}},
		{ID: "img", Type: config.TypeOpenAI, BaseURL: openaiImgMock.URL + "/v1", Images: true, Models: []string{"gpt-image-1"}},
	}
	cfg.Models = []config.ModelAlias{
		{Name: "smart", Targets: []string{"fail/m-fail", "claude/claude-sonnet-4-6"}},
	}

	ts := newTestServer(t, cfg, &logs)

	// 1. GET /healthz requires no auth and exposes no secrets.
	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("healthz status = %d", resp.StatusCode)
	}
	if resp.Header.Get("Cache-Control") != "no-store" || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing security headers: %#v", resp.Header)
	}
	var hz struct {
		OK        bool                      `json:"ok"`
		Version   string                    `json:"version"`
		Upstreams []provider.UpstreamStatus `json:"upstreams"`
	}
	if err := json.Unmarshal(body, &hz); err != nil {
		t.Fatal(err)
	}
	if !hz.OK || hz.Version != "2.0.0-test" || len(hz.Upstreams) != 4 {
		t.Fatalf("unexpected healthz: %#v", hz)
	}
	if strings.Contains(string(body), leakKey) || strings.Contains(string(body), "http://") {
		t.Fatalf("healthz leaked sensitive info: %s", body)
	}

	// 2. /v1/models rejects unauthenticated or wrong-token requests.
	resp, err = http.Get(ts.URL + "/v1/models")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized || resp.Header.Get("WWW-Authenticate") == "" {
		t.Fatalf("expected 401 with WWW-Authenticate, got %d", resp.StatusCode)
	}

	// 3. /v1/models with valid Bearer returns aliases + upstream/model + bare names.
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+gwToken)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("models status = %d body=%s", resp.StatusCode, body)
	}
	if !strings.Contains(string(body), `"smart"`) || !strings.Contains(string(body), `"claude/claude-sonnet-4-6"`) {
		t.Fatalf("models missing expected entries: %s", body)
	}

	post := func(path, payload string) (*http.Response, []byte) {
		r, _ := http.NewRequest(http.MethodPost, ts.URL+path, strings.NewReader(payload))
		r.Header.Set("Authorization", "Bearer "+gwToken)
		r.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		return res, b
	}

	// 4. Chat failover from failing OpenAI to Anthropic mock.
	resp, body = post("/v1/chat/completions", `{"model":"smart","stream":false,"messages":[{"role":"user","content":"hi"}]}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("chat failover status=%d body=%s", resp.StatusCode, body)
	}
	if resp.Header.Get("X-Gateway-Upstream") != "claude/claude-sonnet-4-6" || resp.Header.Get("X-Gateway-Attempts") != "2" {
		t.Fatalf("unexpected gateway headers: upstream=%q attempts=%q", resp.Header.Get("X-Gateway-Upstream"), resp.Header.Get("X-Gateway-Attempts"))
	}
	if !strings.Contains(string(body), `"backup ok"`) {
		t.Fatalf("unexpected chat body: %s", body)
	}

	// 5. stream:true rejected cleanly with 400.
	resp, _ = post("/v1/chat/completions", `{"model":"smart","stream":true,"messages":[{"role":"user","content":"hi"}]}`)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("stream=true status=%d, want 400", resp.StatusCode)
	}

	// 6. Unknown model -> 404.
	resp, _ = post("/v1/chat/completions", `{"model":"does-not-exist","messages":[{"role":"user","content":"hi"}]}`)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown model status=%d, want 404", resp.StatusCode)
	}

	// 7. Oversized request body -> 413.
	big := `{"model":"smart","messages":[{"role":"user","content":"` + strings.Repeat("x", 5000) + `"}]}`
	resp, _ = post("/v1/chat/completions", big)
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized status=%d, want 413", resp.StatusCode)
	}

	// 8. Upstream 401 maps to 502 (not 401) and redacts upstream key in both body and logs.
	resp, body = post("/v1/chat/completions", `{"model":"badauth/m-auth","messages":[{"role":"user","content":"hi"}]}`)
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("upstream 401 mapped to %d, want 502", resp.StatusCode)
	}
	if strings.Contains(string(body), leakKey) || strings.Contains(logs.String(), leakKey) || strings.Contains(logs.String(), gwToken) {
		t.Fatalf("secret leaked! body=%s logs=%s", body, logs.String())
	}

	// 9. /v1/images/generations forwards to image-enabled upstream.
	resp, body = post("/v1/images/generations", `{"model":"img/gpt-image-1","prompt":"a tennis ball"}`)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"aGVsbG8="`) {
		t.Fatalf("images status=%d body=%s", resp.StatusCode, body)
	}
}
