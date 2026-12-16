// Package server exposes the OpenAI-compatible HTTP surface for siri-gateway.
package server

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
	"siri-llm-shadowrocket/gateway/internal/provider"
)

// Server wraps the HTTP handler and dependencies.
type Server struct {
	cfg       *config.Config
	router    *provider.Router
	logger    *slog.Logger
	version   string
	tokenHash [][32]byte
	mux       *http.ServeMux
}

// New constructs a Server ready to serve requests.
func New(cfg *config.Config, router *provider.Router, logger *slog.Logger, version string) *Server {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if version == "" {
		version = "2.0.0"
	}
	hashes := make([][32]byte, len(cfg.AuthTokens))
	for i, t := range cfg.AuthTokens {
		hashes[i] = sha256.Sum256([]byte(t))
	}
	s := &Server{
		cfg:       cfg,
		router:    router,
		logger:    logger,
		version:   version,
		tokenHash: hashes,
		mux:       http.NewServeMux(),
	}
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("HEAD /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /v1/models", s.requireAuth(s.handleModels))
	s.mux.HandleFunc("POST /v1/chat/completions", s.requireAuth(s.handleChat))
	s.mux.HandleFunc("POST /v1/images/generations", s.requireAuth(s.handleImages))
	return s
}

// Handler returns the root http.Handler with recovery and security headers.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		defer func() {
			if rec := recover(); rec != nil {
				msg := s.router.Redactor().String(fmt.Sprint(rec))
				s.logger.Error("panic recovered", "path", r.URL.Path, "error", msg)
				writeError(w, http.StatusInternalServerError, "server_error", "internal_error", "internal server error")
			}
		}()
		s.mux.ServeHTTP(w, r)
	})
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if len(s.tokenHash) == 0 && s.cfg.AllowNoAuth {
			next(w, r)
			return
		}
		tok, ok := extractBearer(r.Header.Get("Authorization"))
		if !ok || !s.validToken(tok) {
			s.logger.Warn("unauthorized request", "method", r.Method, "path", r.URL.Path, "remote", r.RemoteAddr)
			w.Header().Set("WWW-Authenticate", `Bearer realm="siri-gateway"`)
			writeError(w, http.StatusUnauthorized, "authentication_error", "invalid_api_key", "missing or invalid bearer token")
			return
		}
		next(w, r)
	}
}

func extractBearer(h string) (string, bool) {
	if len(h) < 7 || !strings.EqualFold(h[:7], "bearer ") {
		return "", false
	}
	tok := strings.TrimSpace(h[7:])
	return tok, tok != ""
}

func (s *Server) validToken(tok string) bool {
	sum := sha256.Sum256([]byte(tok))
	var matched int
	for i := range s.tokenHash {
		matched |= subtle.ConstantTimeCompare(sum[:], s.tokenHash[i][:])
	}
	return matched == 1
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	resp := struct {
		OK        bool                      `json:"ok"`
		Version   string                    `json:"version"`
		Upstreams []provider.UpstreamStatus `json:"upstreams"`
	}{
		OK:        true,
		Version:   s.version,
		Upstreams: s.router.Health(),
	}
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleModels(w http.ResponseWriter, r *http.Request) {
	models := s.router.Models()
	if models == nil {
		models = []provider.ModelInfo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object": "list",
		"data":   models,
	})
}

func (s *Server) handleChat(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	body, ok := s.readBody(w, r)
	if !ok {
		return
	}
	req, err := provider.ParseChatRequest(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request", s.router.Redactor().String(err.Error()))
		return
	}
	if req.Stream {
		writeError(w, http.StatusBadRequest, "invalid_request_error", "unsupported_stream", "streaming is not supported; set stream=false")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(s.cfg.RequestTimeoutSec)*time.Second)
	defer cancel()

	outcome, err := s.router.Chat(ctx, req)
	durMs := time.Since(start).Milliseconds()
	if err != nil {
		status, errType, code, msg := s.classifyError(err)
		s.logger.Warn("chat failed", "model", req.Model, "status", status, "duration_ms", durMs, "error", msg)
		writeError(w, status, errType, code, msg)
		return
	}

	s.logger.Info("chat ok", "model", req.Model, "target", outcome.Target.Name(), "attempts", outcome.Attempts, "duration_ms", durMs, "bytes", len(outcome.Body))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Gateway-Upstream", outcome.Target.Name())
	w.Header().Set("X-Gateway-Attempts", strconv.Itoa(outcome.Attempts))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(outcome.Body)
}

func (s *Server) handleImages(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	body, ok := s.readBody(w, r)
	if !ok {
		return
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(body, &payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request_error", "invalid_json", "invalid JSON body")
		return
	}
	var prompt string
	if raw, exists := payload["prompt"]; exists {
		_ = json.Unmarshal(raw, &prompt)
	}
	if strings.TrimSpace(prompt) == "" {
		writeError(w, http.StatusBadRequest, "invalid_request_error", "missing_prompt", "prompt is required")
		return
	}
	var model string
	if raw, exists := payload["model"]; exists {
		_ = json.Unmarshal(raw, &model)
	}

	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(s.cfg.RequestTimeoutSec)*time.Second)
	defer cancel()

	outcome, err := s.router.Images(ctx, payload)
	durMs := time.Since(start).Milliseconds()
	if err != nil {
		status, errType, code, msg := s.classifyError(err)
		s.logger.Warn("images failed", "model", model, "status", status, "duration_ms", durMs, "error", msg)
		writeError(w, status, errType, code, msg)
		return
	}

	s.logger.Info("images ok", "model", model, "target", outcome.Target.Name(), "attempts", outcome.Attempts, "duration_ms", durMs, "bytes", len(outcome.Body))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Gateway-Upstream", outcome.Target.Name())
	w.Header().Set("X-Gateway-Attempts", strconv.Itoa(outcome.Attempts))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(outcome.Body)
}

func (s *Server) readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.MaxRequestBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "invalid_request_error", "payload_too_large", fmt.Sprintf("request body exceeds %d bytes", s.cfg.MaxRequestBytes))
			return nil, false
		}
		writeError(w, http.StatusBadRequest, "invalid_request_error", "read_error", "failed to read request body")
		return nil, false
	}
	return body, true
}

func (s *Server) classifyError(err error) (status int, errType, code, msg string) {
	red := s.router.Redactor()
	if errors.Is(err, provider.ErrUnknownModel) {
		return http.StatusNotFound, "invalid_request_error", "model_not_found", red.String(err.Error())
	}
	if errors.Is(err, context.Canceled) {
		return 499, "client_closed_request", "canceled", "request canceled"
	}
	var ue *provider.UpstreamError
	if errors.As(err, &ue) {
		return mapUpstreamStatus(ue), "upstream_error", ue.Kind, red.String(ue.Error())
	}
	var ex *provider.ExhaustedError
	if errors.As(err, &ex) {
		last := ex.Last()
		if last != nil {
			return mapUpstreamStatus(last), "upstream_error", last.Kind, red.String(ex.Error())
		}
		return http.StatusBadGateway, "upstream_error", "exhausted", red.String(ex.Error())
	}
	return http.StatusBadGateway, "upstream_error", "gateway_error", red.String(err.Error())
}

func mapUpstreamStatus(ue *provider.UpstreamError) int {
	switch ue.Kind {
	case provider.KindTimeout:
		return http.StatusGatewayTimeout
	case provider.KindStatus:
		switch {
		case ue.Status == http.StatusBadRequest || ue.Status == http.StatusRequestEntityTooLarge || ue.Status == http.StatusUnprocessableEntity:
			return ue.Status
		case ue.Status == http.StatusTooManyRequests:
			return http.StatusTooManyRequests
		case ue.Status == http.StatusGatewayTimeout:
			return http.StatusGatewayTimeout
		default:
			// Upstream 401/403/5xx map to 502 so clients don't mistake it for
			// an invalid gateway Bearer token.
			return http.StatusBadGateway
		}
	default:
		return http.StatusBadGateway
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		http.Error(w, `{"error":{"message":"marshal error","type":"server_error"}}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func writeError(w http.ResponseWriter, status int, errType, code, msg string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]any{
			"message": msg,
			"type":    errType,
			"code":    code,
		},
	})
}
