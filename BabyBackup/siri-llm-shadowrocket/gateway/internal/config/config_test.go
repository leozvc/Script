package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadAndEnvOverrides(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	raw := `{
  "listen": "127.0.0.1:18765",
  "authTokens": ["env:TEST_GW_TOKEN"],
  "defaultModel": "fast",
  "upstreams": [
    {
      "id": "openai",
      "type": "openai",
      "baseURL": "https://api.openai.com/v1/",
      "apiKey": "${TEST_OPENAI_KEY}",
      "models": ["gpt-4o-mini"],
      "images": true
    },
    {
      "id": "ollama",
      "type": "openai",
      "baseURL": "http://192.168.31.9:11434/v1",
      "apiKey": "local-lan-key-123456",
      "models": ["qwen2.5:14b"]
    }
  ],
  "models": [
    {"name": "fast", "targets": ["ollama/qwen2.5:14b", "openai/gpt-4o-mini"]}
  ]
}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TEST_GW_TOKEN", "gw-secret-token-0123456789")
	t.Setenv("TEST_OPENAI_KEY", "sk-openai-secret-987654321")
	t.Setenv("SIRI_GW_LISTEN", ":19999")
	t.Setenv("SIRI_GW_LOG_LEVEL", "debug")

	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.Listen != ":19999" {
		t.Fatalf("listen = %q, want :19999", cfg.Listen)
	}
	if cfg.LogLevel != "debug" {
		t.Fatalf("logLevel = %q, want debug", cfg.LogLevel)
	}
	if len(cfg.AuthTokens) != 1 || cfg.AuthTokens[0] != "gw-secret-token-0123456789" {
		t.Fatalf("unexpected authTokens: %#v", cfg.AuthTokens)
	}
	if cfg.Upstreams[0].BaseURL != "https://api.openai.com/v1" {
		t.Fatalf("trailing slash not trimmed: %q", cfg.Upstreams[0].BaseURL)
	}
	if cfg.Upstreams[0].APIKey != "sk-openai-secret-987654321" {
		t.Fatalf("apiKey not resolved: %q", cfg.Upstreams[0].APIKey)
	}
	secrets := strings.Join(cfg.Secrets(), "\n")
	for _, want := range []string{"gw-secret-token-0123456789", "sk-openai-secret-987654321", "local-lan-key-123456"} {
		if !strings.Contains(secrets, want) {
			t.Errorf("Secrets() missing %q", want)
		}
	}
}

func TestValidateRejectsUnsafeAndInvalidConfig(t *testing.T) {
	cases := []struct {
		name string
		cfg  *Config
		want string
	}{
		{
			name: "missing authTokens without allowNoAuth",
			cfg: &Config{
				Listen: ":18765",
				Upstreams: []Upstream{{
					ID: "u1", Type: TypeOpenAI, BaseURL: "https://api.example.com/v1",
				}},
			},
			want: "authTokens is empty",
		},
		{
			name: "short auth token",
			cfg: &Config{
				Listen:     ":18765",
				AuthTokens: []string{"short"},
				Upstreams: []Upstream{{
					ID: "u1", Type: TypeOpenAI, BaseURL: "https://api.example.com/v1",
				}},
			},
			want: "too short",
		},
		{
			name: "plain http with api key to public host",
			cfg: &Config{
				Listen:      ":18765",
				AllowNoAuth: true,
				Upstreams: []Upstream{{
					ID: "pub", Type: TypeOpenAI, BaseURL: "http://api.example.com/v1", APIKey: "sk-plain-1234567890",
				}},
			},
			want: "refusing to send an API key over plain http",
		},
		{
			name: "images on non-openai upstream",
			cfg: &Config{
				Listen:      ":18765",
				AllowNoAuth: true,
				Upstreams: []Upstream{{
					ID: "claude", Type: TypeAnthropic, BaseURL: "https://api.anthropic.com/v1", Images: true,
				}},
			},
			want: "images=true is only supported",
		},
		{
			name: "alias targeting unknown upstream",
			cfg: &Config{
				Listen:      ":18765",
				AllowNoAuth: true,
				Upstreams: []Upstream{{
					ID: "u1", Type: TypeOpenAI, BaseURL: "https://api.example.com/v1",
				}},
				Models: []ModelAlias{{Name: "fast", Targets: []string{"missing/model"}}},
			},
			want: "known upstream",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.cfg.Finalize()
			err := tc.cfg.Validate()
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.want)
			}
		})
	}
}

func TestIsPrivateHost(t *testing.T) {
	for _, h := range []string{"localhost", "127.0.0.1", "::1", "192.168.31.9", "10.0.0.5", "100.64.12.34", "nas.local"} {
		if !IsPrivateHost(h) {
			t.Errorf("IsPrivateHost(%q) = false, want true", h)
		}
	}
	for _, h := range []string{"api.openai.com", "8.8.8.8", "1.1.1.1"} {
		if IsPrivateHost(h) {
			t.Errorf("IsPrivateHost(%q) = true, want false", h)
		}
	}
}
