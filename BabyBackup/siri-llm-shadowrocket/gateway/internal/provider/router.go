package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"siri-llm-shadowrocket/gateway/internal/config"
)

// Target is one concrete (provider, model) hop.
type Target struct {
	Provider Provider
	Model    string
}

// Name returns "upstreamID/model".
func (t Target) Name() string { return t.Provider.ID() + "/" + t.Model }

// Outcome is a successful routed call.
type Outcome struct {
	Body     []byte
	Target   Target
	Attempts int
}

// Breaker is a per-upstream consecutive-failure circuit breaker.
type Breaker struct {
	mu        sync.Mutex
	threshold int
	cooldown  time.Duration
	state     map[string]*breakerState
}

type breakerState struct {
	fails     int
	openUntil time.Time
}

// NewBreaker creates a breaker that opens after threshold consecutive
// failures for cooldown.
func NewBreaker(threshold int, cooldown time.Duration) *Breaker {
	return &Breaker{threshold: threshold, cooldown: cooldown, state: map[string]*breakerState{}}
}

// Open reports whether id is cooling down.
func (b *Breaker) Open(id string, now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.state[id]
	return s != nil && now.Before(s.openUntil)
}

// Success resets the failure counter.
func (b *Breaker) Success(id string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.state, id)
}

// Failure records a failure and opens the circuit at the threshold.
func (b *Breaker) Failure(id string, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.state[id]
	if s == nil {
		s = &breakerState{}
		b.state[id] = s
	}
	s.fails++
	if s.fails >= b.threshold {
		s.openUntil = now.Add(b.cooldown)
		s.fails = 0
	}
}

// Router resolves model names to failover chains and executes them.
type Router struct {
	providers    map[string]Provider
	order        []string
	upModels     map[string][]string
	aliases      map[string][]string
	aliasOrder   []string
	byModel      map[string][]string
	defaultModel string
	breaker      *Breaker
	maxAttempts  int
	minFallback  time.Duration
	hc           *HTTPClient
	redact       *Redactor
	// Now is the clock; replaceable in tests.
	Now func() time.Time
}

// NewRouter builds providers and routing tables from cfg.
func NewRouter(cfg *config.Config, userAgent string) (*Router, error) {
	red := NewRedactor(cfg.Secrets()...)
	hc := NewHTTPClient(cfg.MaxResponseBytes, red, userAgent)
	r := &Router{
		providers:    map[string]Provider{},
		upModels:     map[string][]string{},
		aliases:      map[string][]string{},
		byModel:      map[string][]string{},
		defaultModel: cfg.DefaultModel,
		breaker:      NewBreaker(cfg.CircuitThreshold, time.Duration(cfg.CircuitCooldownSec)*time.Second),
		maxAttempts:  cfg.MaxAttempts,
		minFallback:  time.Duration(cfg.MinFallbackSec) * time.Second,
		hc:           hc,
		redact:       red,
		Now:          time.Now,
	}
	for _, up := range cfg.Upstreams {
		if up.Disabled {
			continue
		}
		var p Provider
		switch up.Type {
		case config.TypeOpenAI:
			p = NewOpenAI(up, hc)
		case config.TypeAnthropic:
			p = NewAnthropic(up, hc)
		case config.TypeGemini:
			p = NewGemini(up, hc)
		default:
			return nil, fmt.Errorf("upstream %q: unknown type %q", up.ID, up.Type)
		}
		r.providers[up.ID] = p
		r.order = append(r.order, up.ID)
		r.upModels[up.ID] = append([]string(nil), up.Models...)
		for _, m := range up.Models {
			r.byModel[m] = append(r.byModel[m], up.ID)
		}
	}
	for _, a := range cfg.Models {
		r.aliases[a.Name] = append([]string(nil), a.Targets...)
		r.aliasOrder = append(r.aliasOrder, a.Name)
	}
	return r, nil
}

// Redactor exposes the shared redactor for loggers.
func (r *Router) Redactor() *Redactor { return r.redact }

// Close releases pooled connections.
func (r *Router) Close() { r.hc.CloseIdle() }

// Resolve expands a requested model into an ordered target chain:
// alias -> explicit "upstream/model" -> bare model served by N upstreams.
// Targets whose circuit is open are moved to the end; the chain is
// truncated to maxAttempts.
func (r *Router) Resolve(model string) ([]Target, error) {
	model = strings.TrimSpace(model)
	if model == "" {
		model = r.defaultModel
	}
	if model == "" {
		return nil, fmt.Errorf("%w: model is required (no defaultModel configured)", ErrUnknownModel)
	}
	var targets []Target
	seen := map[string]bool{}
	add := func(id, m string) {
		p, ok := r.providers[id]
		if !ok || m == "" || seen[id+"/"+m] {
			return
		}
		seen[id+"/"+m] = true
		targets = append(targets, Target{Provider: p, Model: m})
	}
	if chain, ok := r.aliases[model]; ok {
		for _, t := range chain {
			id, m, _ := strings.Cut(t, "/")
			add(id, m)
		}
	} else if id, m, ok := strings.Cut(model, "/"); ok && r.providers[id] != nil {
		add(id, m)
	} else {
		for _, id := range r.byModel[model] {
			add(id, model)
		}
	}
	if len(targets) == 0 {
		return nil, fmt.Errorf("%w: %q", ErrUnknownModel, model)
	}
	now := r.Now()
	var healthy, open []Target
	for _, t := range targets {
		if r.breaker.Open(t.Provider.ID(), now) {
			open = append(open, t)
		} else {
			healthy = append(healthy, t)
		}
	}
	targets = append(healthy, open...)
	if len(targets) > r.maxAttempts {
		targets = targets[:r.maxAttempts]
	}
	return targets, nil
}

// Chat routes a chat completion with failover.
func (r *Router) Chat(ctx context.Context, req *ChatRequest) (*Outcome, error) {
	targets, err := r.Resolve(req.Model)
	if err != nil {
		return nil, err
	}
	return r.run(ctx, targets, func(c context.Context, t Target) ([]byte, error) {
		return t.Provider.Chat(c, req, t.Model)
	})
}

// Images routes an image generation request to image-capable upstreams.
func (r *Router) Images(ctx context.Context, body map[string]json.RawMessage) (*Outcome, error) {
	var model string
	if raw, ok := body["model"]; ok {
		_ = json.Unmarshal(raw, &model)
	}
	all, err := r.Resolve(model)
	if err != nil {
		return nil, err
	}
	var targets []Target
	for _, t := range all {
		if t.Provider.SupportsImages() {
			targets = append(targets, t)
		}
	}
	if len(targets) == 0 {
		return nil, fmt.Errorf("%w: %q has no image-capable upstream (set images=true on an openai upstream)", ErrUnknownModel, model)
	}
	return r.run(ctx, targets, func(c context.Context, t Target) ([]byte, error) {
		return t.Provider.Images(c, body, t.Model)
	})
}

// run executes targets serially. Hop timeout follows the design budget:
// when another hop remains, hop = min(upstreamTimeout, max(12s, 0.6*remaining)).
// A fallback hop is only started if at least minFallback remains.
func (r *Router) run(ctx context.Context, targets []Target, call func(context.Context, Target) ([]byte, error)) (*Outcome, error) {
	ex := &ExhaustedError{}
	for i, t := range targets {
		remaining := time.Duration(1<<62 - 1)
		if dl, ok := ctx.Deadline(); ok {
			remaining = dl.Sub(r.Now())
		}
		if remaining <= 0 || (i > 0 && remaining < r.minFallback) {
			break
		}
		hop := t.Provider.Timeout()
		if i < len(targets)-1 {
			share := time.Duration(float64(remaining) * 0.6)
			if share < 12*time.Second {
				share = 12 * time.Second
			}
			if hop > share {
				hop = share
			}
		}
		if hop > remaining {
			hop = remaining
		}
		hctx, cancel := context.WithTimeout(ctx, hop)
		body, err := call(hctx, t)
		cancel()
		if err == nil {
			r.breaker.Success(t.Provider.ID())
			return &Outcome{Body: body, Target: t, Attempts: i + 1}, nil
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			return nil, ctx.Err()
		}
		var ue *UpstreamError
		if !errors.As(err, &ue) {
			ue = &UpstreamError{Kind: KindNetwork, Message: r.redact.String(err.Error())}
		}
		if ue.Target == "" || !strings.Contains(ue.Target, "/") {
			ue.Target = t.Name()
		}
		if ue.CountsAsFailure() {
			r.breaker.Failure(t.Provider.ID(), r.Now())
		}
		ex.Errors = append(ex.Errors, ue)
		if !ue.Failover() {
			return nil, ue
		}
	}
	if len(ex.Errors) == 0 {
		ex.Errors = append(ex.Errors, &UpstreamError{Kind: KindTimeout, Message: "request budget exhausted before any upstream call"})
	}
	return nil, ex
}

// ModelInfo is one entry of /v1/models.
type ModelInfo struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Created int64  `json:"created"`
	OwnedBy string `json:"owned_by"`
}

// Models lists aliases, explicit upstream/model names and bare model names.
func (r *Router) Models() []ModelInfo {
	var out []ModelInfo
	seen := map[string]bool{}
	add := func(id, owner string) {
		if !seen[id] {
			seen[id] = true
			out = append(out, ModelInfo{ID: id, Object: "model", OwnedBy: owner})
		}
	}
	for _, a := range r.aliasOrder {
		add(a, "siri-gateway")
	}
	for _, id := range r.order {
		for _, m := range r.upModels[id] {
			add(id+"/"+m, id)
		}
	}
	for _, id := range r.order {
		for _, m := range r.upModels[id] {
			add(m, id)
		}
	}
	return out
}

// UpstreamStatus is a health summary entry (no secrets, no URLs).
type UpstreamStatus struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Models      int    `json:"models"`
	CircuitOpen bool   `json:"circuitOpen"`
}

// Health summarizes upstream state.
func (r *Router) Health() []UpstreamStatus {
	now := r.Now()
	out := make([]UpstreamStatus, 0, len(r.order))
	for _, id := range r.order {
		p := r.providers[id]
		out = append(out, UpstreamStatus{ID: id, Type: p.Type(), Models: len(r.upModels[id]), CircuitOpen: r.breaker.Open(id, now)})
	}
	return out
}
