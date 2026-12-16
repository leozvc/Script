import http from "node:http";
import { DOMAINS, KEYS, PATHS, VERSION } from "../src/core/constants.mjs";
import { createWebApi, stripSecrets } from "../src/web/web-api.mjs";
import { createAuth } from "../src/web/web-auth.mjs";
import { createWebPage } from "../src/web/web-page.mjs";

/**
 * 本地 Web 控制台预览服务器（Mock 存储与上游，方便在电脑/手机浏览器里直接体验 UI）。
 * 启动：npm run dev（默认 http://127.0.0.1:8787/siri-llm/）
 */

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || "127.0.0.1";

// 内存模拟 $persistentStore
const mem = new Map();
const storage = {
	getItem(key, def = null) {
		const raw = mem.get(key);
		if (raw === undefined || raw === "") return def;
		try {
			return JSON.parse(raw);
		} catch {
			return raw;
		}
	},
	setItem(key, val) {
		mem.set(key, typeof val === "string" ? val : JSON.stringify(val));
		return true;
	},
	removeItem(key) {
		mem.set(key, "");
		return true;
	},
};

// 初始化一份示例配置
const defaultSettings = () => ({
	schemaVersion: 2,
	defaultProfileId: "fast-daily",
	providers: {
		"deepseek-main": {
			id: "deepseek-main",
			name: "DeepSeek 官方",
			presetId: "deepseek",
			protocol: "openai-chat",
			baseURL: "https://api.deepseek.com/v1",
			authType: "bearer",
			apiKey: "sk-demo-deepseek-1234567890",
			enabled: true,
			models: [
				{ id: "deepseek-chat", alias: "ds", label: "DeepSeek V3", capabilities: { vision: false, tools: true }, params: { timeoutSec: 30 } },
				{ id: "deepseek-reasoner", alias: "r1", label: "DeepSeek R1", capabilities: { vision: false, reasoning: true }, params: { timeoutSec: 50 } },
			],
		},
		"gemini-main": {
			id: "gemini-main",
			name: "Google Gemini",
			presetId: "gemini",
			protocol: "gemini-generateContent",
			baseURL: "https://generativelanguage.googleapis.com/v1beta",
			authType: "x-goog-api-key",
			apiKey: "AIzaSyDemoGeminiKey1234567890",
			enabled: true,
			models: [
				{ id: "gemini-2.5-flash", alias: "gem", label: "Gemini Flash", capabilities: { vision: true, tools: true, webSearch: true }, params: { timeoutSec: 30 } },
			],
		},
	},
	profiles: {
		"fast-daily": {
			id: "fast-daily",
			name: "极速日常",
			builtin: true,
			slots: {
				chat: { providerId: "deepseek-main", modelId: "deepseek-chat", fallback: [{ providerId: "gemini-main", modelId: "gemini-2.5-flash" }] },
				vision: { providerId: "gemini-main", modelId: "gemini-2.5-flash", fallback: [] },
				compose: null,
				webSearch: { providerId: "gemini-main", modelId: "gemini-2.5-flash", fallback: [] },
				image: null,
			},
		},
		"deep-think": {
			id: "deep-think",
			name: "深度推理",
			builtin: true,
			slots: {
				chat: { providerId: "deepseek-main", modelId: "deepseek-reasoner", fallback: [] },
				vision: { providerId: "gemini-main", modelId: "gemini-2.5-flash", fallback: [] },
				compose: null,
				webSearch: null,
				image: null,
			},
		},
	},
	routing: { inlineOverride: { enabled: true, aliases: { cl: { type: "profile", profileId: "deep-think" } } }, fallback: { enabled: true, maxHops: 3, minAttemptSec: 8 } },
	toggles: { chat: true, compose: true, vision: true, account: true },
	prompts: { chat: "", compose: "", vision: "" },
	global: { timeoutSec: 45, stripThinking: true, accountText: "{profile} · {model} · {balance}", logLevel: "WARN" },
});

storage.setItem(KEYS.SETTINGS, defaultSettings());
storage.setItem(KEYS.ACTIVE, { v: 1, activeProfileId: "fast-daily", overrides: {}, toggles: { chat: true, compose: true, vision: true, account: true }, updatedAt: Date.now(), by: "web" });
storage.setItem(KEYS.STATE, {
	ok: 12,
	fail: 1,
	passed: 2,
	images: [],
	history: [
		{ t: Date.now() - 60000, feature: "chat", slot: "chat", providerId: "deepseek-main", label: "DeepSeek 官方", modelId: "deepseek-chat", ok: true, statusCode: 200, latencyMs: 1280, chars: 186, fallbackUsed: false },
		{ t: Date.now() - 180000, feature: "vision", slot: "vision", providerId: "gemini-main", label: "Google Gemini", modelId: "gemini-2.5-flash", ok: true, statusCode: 200, latencyMs: 2140, chars: 94, fallbackUsed: true },
	],
});

const mask = key => (!key ? "" : key.length > 12 ? `${key.slice(0, 4)}\u2026${key.slice(-4)}` : "***（已填写）");
const toPublic = settings => {
	const copy = stripSecrets(settings);
	for (const [id, p] of Object.entries(settings.providers ?? {})) {
		if (!copy.providers?.[id]) continue;
		copy.providers[id].hasKey = Boolean(p.apiKey);
		copy.providers[id].keyHint = mask(p.apiKey);
	}
	return copy;
};

const configMock = {
	PROVIDER_TEMPLATES: [
		{ id: "openai", name: "OpenAI", protocol: "openai-chat", baseURL: "https://api.openai.com/v1", authType: "bearer", defaultModels: [{ id: "gpt-4.1-mini", label: "GPT-4.1 Mini" }] },
		{ id: "anthropic", name: "Anthropic Claude", protocol: "anthropic-messages", baseURL: "https://api.anthropic.com/v1", authType: "x-api-key", defaultModels: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet" }] },
		{ id: "gemini", name: "Google Gemini", protocol: "gemini-generateContent", baseURL: "https://generativelanguage.googleapis.com/v1beta", authType: "x-goog-api-key", defaultModels: [{ id: "gemini-2.5-flash", label: "Gemini Flash" }] },
		{ id: "deepseek", name: "DeepSeek", protocol: "openai-chat", baseURL: "https://api.deepseek.com/v1", authType: "bearer", defaultModels: [{ id: "deepseek-chat", label: "DeepSeek V3" }] },
		{ id: "openrouter", name: "OpenRouter", protocol: "openai-chat", baseURL: "https://openrouter.ai/api/v1", authType: "bearer", defaultModels: [] },
		{ id: "ollama", name: "Ollama (局域网)", protocol: "openai-chat", baseURL: "http://192.168.1.10:11434/v1", authType: "none", defaultModels: [] },
	],
	createDefaultSettings: defaultSettings,
	loadSettings: () => storage.getItem(KEYS.SETTINGS, defaultSettings()),
	saveSettings(next) {
		const prev = storage.getItem(KEYS.SETTINGS, defaultSettings());
		for (const [id, p] of Object.entries(next.providers ?? {})) {
			if (p.clearApiKey) {
				delete p.apiKey;
				delete p.clearApiKey;
			} else if (!p.apiKey && prev.providers?.[id]?.apiKey) p.apiKey = prev.providers[id].apiKey;
		}
		storage.setItem(KEYS.SETTINGS, next);
		return { ok: true, settings: next };
	},
	toPublicSettings: toPublic,
	loadActive: () => storage.getItem(KEYS.ACTIVE, { v: 1, activeProfileId: "fast-daily", overrides: {}, toggles: {} }),
	patchActive(patch, by) {
		const cur = storage.getItem(KEYS.ACTIVE, { v: 1, activeProfileId: "fast-daily", overrides: {}, toggles: {} });
		storage.setItem(KEYS.ACTIVE, { ...cur, ...patch, updatedAt: Date.now(), by });
	},
	redactSecrets: (s, settings) => {
		let out = String(s ?? "");
		for (const p of Object.values(settings?.providers ?? {})) if (p?.apiKey) out = out.split(p.apiKey).join("[REDACTED]");
		return out;
	},
};

const stateMock = {
	loadState: () => storage.getItem(KEYS.STATE, { ok: 0, fail: 0, passed: 0, history: [], images: [] }),
	clearLogs: () => storage.setItem(KEYS.STATE, { ok: 0, fail: 0, passed: 0, history: [], images: storage.getItem(KEYS.STATE, {}).images ?? [] }),
	clearImages: () => storage.setItem(KEYS.STATE, { ...storage.getItem(KEYS.STATE, {}), images: [] }),
	getSafeSummary(settings, active) {
		const pid = active?.activeProfileId ?? settings.defaultProfileId;
		const prof = settings.profiles?.[pid] ?? { id: pid, name: pid, slots: {} };
		const slots = {};
		for (const s of ["chat", "vision", "compose", "webSearch", "image"]) {
			const b = active?.overrides?.[s] ?? prof.slots?.[s] ?? null;
			slots[s] = b ? { providerId: b.providerId, providerName: settings.providers?.[b.providerId]?.name ?? b.providerId, modelId: b.modelId } : null;
		}
		return { activeProfile: { id: prof.id, name: prof.name }, tuned: Object.keys(active?.overrides ?? {}).length > 0, slots, toggles: active?.toggles ?? settings.toggles, health: {} };
	},
};

const auth = createAuth(storage);
const page = createWebPage({ auth, version: `${VERSION}-dev` });
const api = createWebApi({
	storage,
	auth,
	config: configMock,
	state: stateMock,
	sessions: { clearSessions: () => storage.removeItem(KEYS.SESSIONS) },
	llm: {
		listModels: async () => ["deepseek-chat", "deepseek-reasoner", "gemini-2.5-flash", "claude-sonnet-4-5", "gpt-image-1", "text-embedding-3-small"],
		testModel: async (_p, modelId) => ({ ok: true, status: 200, ms: 320, model: modelId, text: "pong (本地 Mock 响应)" }),
		fetchBalance: async () => "¥42.80",
	},
	image: {
		generateImage: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		publishImage: () => ({ id: "demo", url: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjAiIGhlaWdodD0iOTAiPjxyZWN0IHdpZHRoPSIxMjAiIGhlaWdodD0iOTAiIGZpbGw9IiMwMDdhZmYiLz48dGV4dCB4PSIyMCIgeT0iNTAiIGZpbGw9IiNmZmYiPk1vY2sgSW1nPC90ZXh0Pjwvc3ZnPg==", mime: "image/png", width: 120, height: 90, sizeBytes: 4096, chunks: 1 }),
	},
	router: {
		parseInlineOverride: text => (text.startsWith("cl:") ? { text: text.slice(3).trim(), override: { kind: "profile", profileId: "deep-think", via: "cl:" } } : { text, override: null }),
	},
	notify: (t, s) => console.log(`[NOTIFY] ${t}: ${s}`),
	keys: KEYS,
	version: `${VERSION}-dev`,
	platform: "Shadowrocket (Dev Mock)",
});

const server = http.createServer((req, res) => {
	const chunks = [];
	req.on("data", c => chunks.push(c));
	req.on("end", async () => {
		const rawPath = req.url === "/" ? PATHS.PANEL_PATH : req.url;
		const headers = { ...req.headers };
		// 本地开发把 127.0.0.1 的 Origin/Sec-Fetch 归一成控制台源，避免本地调试被同源校验拦掉
		if (headers.origin && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(headers.origin)) headers.origin = `https://${DOMAINS.OAUTH_HOST}`;
		if (!headers["sec-fetch-mode"] && rawPath.startsWith(PATHS.PANEL_PATH) && !rawPath.startsWith(PATHS.API_PREFIX)) {
			headers["sec-fetch-mode"] = "navigate";
			headers["sec-fetch-site"] = "none";
		}
		const fakeReq = {
			method: req.method,
			url: `https://${DOMAINS.OAUTH_HOST}${rawPath}`,
			headers,
			body: Buffer.concat(chunks).toString("utf8"),
		};
		const out = rawPath.startsWith(PATHS.API_PREFIX) ? await api.handle(fakeReq) : page.handle(fakeReq);
		const r = out.response;
		if (r.headers?.Location) r.headers.Location = r.headers.Location.replace(`https://${DOMAINS.OAUTH_HOST}`, "");
		res.writeHead(r.status, r.headers);
		res.end(r.body);
	});
});

server.listen(PORT, HOST, () => {
	console.log(`Siri LLM 控制台本地预览：http://${HOST}:${PORT}${PATHS.PANEL_PATH}`);
	console.log(`模拟「反馈与申诉」入口：http://${HOST}:${PORT}${PATHS.ENTRY_PATH}`);
});
