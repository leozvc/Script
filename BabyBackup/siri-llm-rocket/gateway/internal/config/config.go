// Package config loads and validates the siri-gateway configuration.
//
// Sources, in increasing priority: built-in defaults, JSON config file,
// SIRI_GW_* environment variables, CLI flags (applied by main).
// Secrets may be written as "env:NAME" or "${NAME}" so that keys never
// have to live in the config file itself.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
)

// Upstream provider types.
const (
	TypeOpenAI    = "openai"    // any OpenAI-compatible /chat/completions endpoint (OpenAI, DeepSeek, Ollama, LM Studio, OneAPI ...)
	TypeAnthropic = "anthropic" // Anthropic Messages API
	TypeGemini    = "gemini"    // Google Gemini generateContent
)

// Upstream describes one upstream LLM endpoint.
type Upstream struct {
	ID               string            `json:"id"`
	Type             string            `json:"type"`
	BaseURL          string            `json:"baseURL"`
	APIKey           string            `json:"apiKey,omitempty"`
	AuthType         string            `json:"authType,omitempty"` // bearer | x-api-key | api-key | anthropic-dual | x-goog-api-key | none
	Headers          map[string]string `json:"headers,omitempty"`
	Models           []string          `json:"models,omitempty"`
	TimeoutSec       int               `json:"timeoutSec,omitempty"`
	AnthropicVersion string            `json:"anthropicVersion,omitempty"`
	DefaultMaxTokens int               `json:"defaultMaxTokens,omitempty"`
	Images           bool              `json:"images,omitempty"` // allow /v1/images/generations (openai type only)
	Disabled         bool              `json:"disabled,omitempty"`
}

// ModelAlias is an aggregated model name that expands into an ordered
// failover chain of "upstreamID/model" targets.
type ModelAlias struct {
	Name    string   `json:"name"`
	Targets []string `json:"targets"`
}

// Config is the full gateway configuration.
type Config struct {
	Listen             string       `json:"listen"`
	AuthTokens         []string     `json:"authTokens,omitempty"`
	AllowNoAuth        bool         `json:"allowNoAuth,omitempty"`
	AllowInsecureHTTP  bool         `json:"allowInsecureHTTP,omitempty"`
	RequestTimeoutSec  int          `json:"requestTimeoutSec,omitempty"`
	MaxRequestBytes    int64        `json:"maxRequestBytes,omitempty"`
	MaxResponseBytes   int64        `json:"maxResponseBytes,omitempty"`
	MaxAttempts        int          `json:"maxAttempts,omitempty"`
	MinFallbackSec     int          `json:"minFallbackSec,omitempty"`
	CircuitThreshold   int          `json:"circuitThreshold,omitempty"`
	CircuitCooldownSec int          `json:"circuitCooldownSec,omitempty"`
	DefaultModel       string       `json:"defaultModel,omitempty"`
	LogLevel           string       `json:"logLevel,omitempty"`
	Upstreams          []Upstream   `json:"upstreams"`
	Models             []ModelAlias `json:"models,omitempty"`
}

// Default returns a configuration populated with safe defaults.
func Default() *Config {
	return &Config{
		Listen:             ":18765",
		RequestTimeoutSec:  75,
		MaxRequestBytes:    8 << 20,
		MaxResponseBytes:   16 << 20,
		MaxAttempts:        3,
		MinFallbackSec:     5,
		CircuitThreshold:   3,
		CircuitCooldownSec: 120,
		LogLevel:           "info",
	}
}

// Load reads the config file (optional when path is empty), applies
// environment overrides, resolves secret references, fills defaults and
// validates the result.
func Load(path string) (*Config, error) {
	cfg := Default()
	if path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("read config: %w", err)
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if err := dec.Decode(cfg); err != nil {
			return nil, fmt.Errorf("parse config %s: %w", path, err)
		}
	}
	if err := cfg.ApplyEnv(os.Getenv); err != nil {
		return nil, err
	}
	cfg.Finalize()
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return cfg, nil
}

// ApplyEnv applies SIRI_GW_* overrides using the given lookup function.
func (c *Config) ApplyEnv(getenv func(string) string) error {
	if v := getenv("SIRI_GW_LISTEN"); v != "" {
		c.Listen = v
	}
	if v := getenv("SIRI_GW_TOKENS"); v != "" {
		c.AuthTokens = splitList(v)
	}
	if v := getenv("SIRI_GW_LOG_LEVEL"); v != "" {
		c.LogLevel = v
	}
	if v := getenv("SIRI_GW_DEFAULT_MODEL"); v != "" {
		c.DefaultModel = v
	}
	if v := getenv("SIRI_GW_REQUEST_TIMEOUT_SEC"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return fmt.Errorf("SIRI_GW_REQUEST_TIMEOUT_SEC: %w", err)
		}
		c.RequestTimeoutSec = n
	}
	for i := range c.AuthTokens {
		c.AuthTokens[i] = resolveSecret(c.AuthTokens[i], getenv)
	}
	for i := range c.Upstreams {
		u := &c.Upstreams[i]
		u.APIKey = resolveSecret(u.APIKey, getenv)
		for k, v := range u.Headers {
			u.Headers[k] = resolveSecret(v, getenv)
		}
	}
	return nil
}

// Finalize fills per-field defaults after loading.
func (c *Config) Finalize() {
	d := Default()
	if c.RequestTimeoutSec <= 0 {
		c.RequestTimeoutSec = d.RequestTimeoutSec
	}
	if c.MaxRequestBytes <= 0 {
		c.MaxRequestBytes = d.MaxRequestBytes
	}
	if c.MaxResponseBytes <= 0 {
		c.MaxResponseBytes = d.MaxResponseBytes
	}
	if c.MaxAttempts <= 0 {
		c.MaxAttempts = d.MaxAttempts
	}
	if c.MinFallbackSec <= 0 {
		c.MinFallbackSec = d.MinFallbackSec
	}
	if c.CircuitThreshold <= 0 {
		c.CircuitThreshold = d.CircuitThreshold
	}
	if c.CircuitCooldownSec <= 0 {
		c.CircuitCooldownSec = d.CircuitCooldownSec
	}
	if c.LogLevel == "" {
		c.LogLevel = d.LogLevel
	}
	// Drop empty tokens so that "SIRI_GW_TOKENS=," cannot open the door.
	toks := c.AuthTokens[:0]
	for _, t := range c.AuthTokens {
		if t = strings.TrimSpace(t); t != "" {
			toks = append(toks, t)
		}
	}
	c.AuthTokens = toks
	for i := range c.Upstreams {
		u := &c.Upstreams[i]
		u.Type = strings.ToLower(strings.TrimSpace(u.Type))
		u.BaseURL = strings.TrimRight(strings.TrimSpace(u.BaseURL), "/")
		if u.TimeoutSec <= 0 {
			u.TimeoutSec = 60
		}
		if u.TimeoutSec > 300 {
			u.TimeoutSec = 300
		}
		if u.Type == TypeAnthropic && u.AnthropicVersion == "" {
			u.AnthropicVersion = "2023-06-01"
		}
		if u.DefaultMaxTokens <= 0 {
			u.DefaultMaxTokens = 4096
		}
	}
}

var idRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

var validAuth = map[string]bool{
	"": true, "bearer": true, "x-api-key": true, "api-key": true,
	"anthropic-dual": true, "x-goog-api-key": true, "none": true,
}

// Validate checks the configuration and returns all problems at once.
func (c *Config) Validate() error {
	var errs []error
	add := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }

	if strings.TrimSpace(c.Listen) == "" {
		add("listen must not be empty")
	}
	if len(c.AuthTokens) == 0 && !c.AllowNoAuth {
		add("authTokens is empty: set authTokens / SIRI_GW_TOKENS, or explicitly set allowNoAuth=true (LAN only)")
	}
	for i, t := range c.AuthTokens {
		if len(t) < 16 {
			add("authTokens[%d] is too short (need >= 16 chars)", i)
		}
	}
	if c.RequestTimeoutSec < 5 || c.RequestTimeoutSec > 600 {
		add("requestTimeoutSec must be within 5..600")
	}
	switch strings.ToLower(c.LogLevel) {
	case "debug", "info", "warn", "error":
	default:
		add("logLevel must be one of debug|info|warn|error")
	}

	ids := map[string]bool{}
	enabled := 0
	for i, u := range c.Upstreams {
		where := fmt.Sprintf("upstreams[%d]", i)
		if u.ID != "" {
			where = fmt.Sprintf("upstream %q", u.ID)
		}
		if !idRe.MatchString(u.ID) {
			add("%s: id must match %s (no '/')", where, idRe.String())
		} else if ids[u.ID] {
			add("%s: duplicate id", where)
		}
		ids[u.ID] = true
		switch u.Type {
		case TypeOpenAI, TypeAnthropic, TypeGemini:
		default:
			add("%s: type must be openai|anthropic|gemini", where)
		}
		if !validAuth[u.AuthType] {
			add("%s: unsupported authType %q", where, u.AuthType)
		}
		pu, err := url.Parse(u.BaseURL)
		if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") || pu.Host == "" {
			add("%s: baseURL must be an absolute http(s) URL", where)
		} else if pu.Scheme == "http" && u.APIKey != "" && !c.AllowInsecureHTTP && !IsPrivateHost(pu.Hostname()) {
			add("%s: refusing to send an API key over plain http to public host %q (use https or allowInsecureHTTP)", where, pu.Hostname())
		}
		if u.Images && u.Type != TypeOpenAI {
			add("%s: images=true is only supported for openai type", where)
		}
		for j, m := range u.Models {
			if strings.TrimSpace(m) == "" {
				add("%s: models[%d] is empty", where, j)
			}
		}
		if !u.Disabled {
			enabled++
		}
	}
	if enabled == 0 {
		add("no enabled upstreams configured")
	}

	names := map[string]bool{}
	for i, a := range c.Models {
		if strings.TrimSpace(a.Name) == "" {
			add("models[%d]: name is empty", i)
			continue
		}
		if names[a.Name] {
			add("models[%d]: duplicate alias %q", i, a.Name)
		}
		names[a.Name] = true
		if len(a.Targets) == 0 {
			add("alias %q: targets is empty", a.Name)
		}
		for _, t := range a.Targets {
			up, model, ok := strings.Cut(t, "/")
			if !ok || model == "" || !ids[up] {
				add("alias %q: target %q must be <upstreamID>/<model> with a known upstream", a.Name, t)
			}
		}
	}
	return errors.Join(errs...)
}

// Secrets returns every configured secret so the logger can redact them.
func (c *Config) Secrets() []string {
	out := append([]string(nil), c.AuthTokens...)
	for _, u := range c.Upstreams {
		if u.APIKey != "" {
			out = append(out, u.APIKey)
		}
		for k, v := range u.Headers {
			lk := strings.ToLower(k)
			if strings.Contains(lk, "key") || strings.Contains(lk, "auth") || strings.Contains(lk, "token") {
				out = append(out, v)
			}
		}
	}
	return out
}

// IsPrivateHost reports whether host is loopback / LAN / Tailscale CGNAT / mDNS.
func IsPrivateHost(host string) bool {
	h := strings.ToLower(strings.Trim(host, "[]"))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".lan") {
		return true
	}
	ip := net.ParseIP(h)
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return true
	}
	_, cgnat, _ := net.ParseCIDR("100.64.0.0/10")
	return cgnat.Contains(ip)
}

func resolveSecret(v string, getenv func(string) string) string {
	v = strings.TrimSpace(v)
	if name, ok := strings.CutPrefix(v, "env:"); ok {
		return strings.TrimSpace(getenv(name))
	}
	if strings.HasPrefix(v, "${") && strings.HasSuffix(v, "}") && len(v) > 3 {
		return strings.TrimSpace(getenv(v[2 : len(v)-1]))
	}
	return v
}

func splitList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
