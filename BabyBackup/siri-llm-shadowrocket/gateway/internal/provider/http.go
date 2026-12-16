package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Redactor masks secrets in strings destined for logs or client errors.
type Redactor struct {
	secrets []string
}

var redactPatterns = []struct {
	re   *regexp.Regexp
	repl string
}{
	{regexp.MustCompile(`(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{6,}`), "${1}[REDACTED]"},
	{regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{8,}`), "sk-[REDACTED]"},
	{regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{20,}`), "[REDACTED]"},
	{regexp.MustCompile(`(?i)((?:api[_-]?key|key|token|access_token)=)[^&\s"']+`), "${1}[REDACTED]"},
	{regexp.MustCompile(`(?i)("(?:api[_-]?key|x-api-key|x-goog-api-key|authorization)"\s*:\s*")[^"]*`), "${1}[REDACTED]"},
}

// NewRedactor builds a redactor that masks the given literal secrets plus
// common key patterns. Secrets shorter than 6 chars are ignored.
func NewRedactor(secrets ...string) *Redactor {
	var s []string
	seen := map[string]bool{}
	for _, x := range secrets {
		if len(x) >= 6 && !seen[x] {
			seen[x] = true
			s = append(s, x)
		}
	}
	sort.Slice(s, func(i, j int) bool { return len(s[i]) > len(s[j]) })
	return &Redactor{secrets: s}
}

// String returns s with secrets masked.
func (r *Redactor) String(s string) string {
	if r != nil {
		for _, x := range r.secrets {
			s = strings.ReplaceAll(s, x, "[REDACTED]")
		}
	}
	for _, p := range redactPatterns {
		s = p.re.ReplaceAllString(s, p.repl)
	}
	return s
}

// HTTPClient is a pooled JSON client with response size limits.
type HTTPClient struct {
	client  *http.Client
	maxResp int64
	redact  *Redactor
	ua      string
}

// NewHTTPClient creates a client sharing one keep-alive connection pool.
func NewHTTPClient(maxResp int64, redact *Redactor, userAgent string) *HTTPClient {
	tr := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	if userAgent == "" {
		userAgent = "siri-gateway"
	}
	return &HTTPClient{client: &http.Client{Transport: tr}, maxResp: maxResp, redact: redact, ua: userAgent}
}

// CloseIdle releases pooled connections.
func (h *HTTPClient) CloseIdle() { h.client.CloseIdleConnections() }

// PostJSON posts payload and returns the 2xx response body. Any failure is
// returned as *UpstreamError with a redacted message.
func (h *HTTPClient) PostJSON(ctx context.Context, target, url string, headers map[string]string, payload any) ([]byte, error) {
	buf, err := json.Marshal(payload)
	if err != nil {
		return nil, &UpstreamError{Target: target, Kind: KindDecode, Message: "encode request: " + err.Error()}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(buf))
	if err != nil {
		return nil, &UpstreamError{Target: target, Kind: KindNetwork, Message: h.redact.String(err.Error())}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", h.ua)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return nil, h.classify(target, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, h.maxResp+1))
	if err != nil {
		return nil, h.classify(target, err)
	}
	if int64(len(body)) > h.maxResp {
		return nil, &UpstreamError{Target: target, Kind: KindTooLarge, Status: resp.StatusCode, Message: fmt.Sprintf("upstream response exceeds %d bytes", h.maxResp)}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, &UpstreamError{Target: target, Kind: KindStatus, Status: resp.StatusCode, Message: h.redact.String(extractErrorMessage(body))}
	}
	return body, nil
}

func (h *HTTPClient) classify(target string, err error) *UpstreamError {
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
		return &UpstreamError{Target: target, Kind: KindTimeout, Message: "upstream timed out"}
	}
	if errors.Is(err, context.Canceled) {
		return &UpstreamError{Target: target, Kind: KindNetwork, Message: "request canceled"}
	}
	return &UpstreamError{Target: target, Kind: KindNetwork, Message: h.redact.String(err.Error())}
}

// extractErrorMessage pulls a human readable message out of common error
// envelopes, falling back to a truncated body.
func extractErrorMessage(body []byte) string {
	var env struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(body, &env) == nil {
		if len(env.Error) > 0 {
			var obj struct {
				Message string `json:"message"`
				Type    string `json:"type"`
			}
			if json.Unmarshal(env.Error, &obj) == nil && obj.Message != "" {
				return truncate(obj.Message, 300)
			}
			var s string
			if json.Unmarshal(env.Error, &s) == nil && s != "" {
				return truncate(s, 300)
			}
		}
		if env.Message != "" {
			return truncate(env.Message, 300)
		}
	}
	return truncate(strings.TrimSpace(string(body)), 300)
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "..."
}

// authHeaders builds upstream auth headers plus custom headers.
func authHeaders(authType, defType, key string, custom map[string]string) map[string]string {
	h := map[string]string{}
	if authType == "" {
		authType = defType
	}
	if key != "" {
		switch authType {
		case "bearer":
			h["Authorization"] = "Bearer " + key
		case "x-api-key":
			h["x-api-key"] = key
		case "api-key":
			h["api-key"] = key
		case "anthropic-dual":
			h["x-api-key"] = key
			h["Authorization"] = "Bearer " + key
		case "x-goog-api-key":
			h["x-goog-api-key"] = key
		}
	}
	for k, v := range custom {
		h[k] = v
	}
	return h
}

// parseDataURL splits "data:<mime>;base64,<data>".
func parseDataURL(u string) (mime, data string, ok bool) {
	rest, found := strings.CutPrefix(u, "data:")
	if !found {
		return "", "", false
	}
	meta, payload, found := strings.Cut(rest, ",")
	if !found {
		return "", "", false
	}
	mime, isB64 := strings.CutSuffix(meta, ";base64")
	if !isB64 {
		return "", "", false
	}
	if mime == "" {
		mime = "image/jpeg"
	}
	return mime, payload, true
}

// argsObject returns the arguments JSON if it is an object, else "{}".
func argsObject(s string) json.RawMessage {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "{") && json.Valid([]byte(s)) {
		return json.RawMessage(s)
	}
	return json.RawMessage(`{}`)
}

// toolChoiceMode normalizes an OpenAI tool_choice into (mode, functionName).
// mode is one of "", auto, none, required, function.
func toolChoiceMode(raw json.RawMessage) (string, string) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return "", ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s, ""
	}
	var obj struct {
		Type     string `json:"type"`
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	}
	if json.Unmarshal(raw, &obj) == nil && obj.Function.Name != "" {
		return "function", obj.Function.Name
	}
	return "", ""
}
