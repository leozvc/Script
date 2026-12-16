import assert from "node:assert/strict";
import test from "node:test";
import { DOMAINS, KEYS, PATHS } from "../src/core/constants.mjs";
import { sameText, sha256Hex } from "../src/web/sha256.mjs";
import { createWebApi, isPrivateOrigin, originOf, stripSecrets } from "../src/web/web-api.mjs";
import { createAuth, ORIGIN } from "../src/web/web-auth.mjs";
import { createWebPage } from "../src/web/web-page.mjs";
import { UI_SCRIPT } from "../src/web/web-ui.mjs";

/** 创建带内存存储、可控时钟与可记录调用的完整测试套件 */
function makeHarness(startTime = 1_700_000_000_000) {
	let clock = startTime;
	const now = () => clock;
	const advance = ms => {
		clock += ms;
	};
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
		raw: mem,
	};

	const initialSettings = () => ({
		schemaVersion: 2,
		defaultProfileId: "fast-daily",
		providers: {
			"claude-main": {
				id: "claude-main",
				name: "Anthropic Claude",
				protocol: "anthropic-messages",
				baseURL: "https://api.anthropic.com/v1",
				authType: "x-api-key",
				apiKey: "sk-ant-super-secret-key-998877",
				extraHeaders: { "X-Custom": "ok", Authorization: "Bearer secret-hdr" },
				enabled: true,
				models: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet", capabilities: { vision: true }, params: {} }],
			},
			"img-main": {
				id: "img-main",
				name: "OpenAI Img",
				protocol: "openai-chat",
				baseURL: "https://api.openai.com/v1",
				authType: "bearer",
				apiKey: "sk-openai-image-secret-112233",
				enabled: true,
				models: [{ id: "gpt-image-1", label: "GPT Image", capabilities: { imageGen: true }, params: {} }],
			},
		},
		profiles: {
			"fast-daily": {
				id: "fast-daily",
				name: "极速日常",
				slots: {
					chat: { providerId: "claude-main", modelId: "claude-sonnet-4-5", fallback: [] },
					vision: null,
					compose: null,
					webSearch: null,
					image: { providerId: "img-main", modelId: "gpt-image-1", fallback: [] },
				},
			},
			"deep-think": {
				id: "deep-think",
				name: "深度推理",
				slots: {
					chat: { providerId: "claude-main", modelId: "claude-sonnet-4-5", fallback: [] },
					vision: null,
					compose: null,
					webSearch: null,
					image: null,
				},
			},
		},
		routing: { inlineOverride: { enabled: true }, fallback: { enabled: true, maxHops: 3, minAttemptSec: 8 } },
		toggles: { chat: true, compose: true, vision: true, account: true },
		prompts: { chat: "", compose: "", vision: "" },
		global: { timeoutSec: 45, stripThinking: true, accountText: "{profile} · {model}", logLevel: "WARN" },
	});

	storage.setItem(KEYS.SETTINGS, initialSettings());
	storage.setItem(KEYS.ACTIVE, { v: 1, activeProfileId: "fast-daily", overrides: {}, toggles: { chat: true, compose: true, vision: true, account: true }, updatedAt: startTime, by: "web" });
	storage.setItem(KEYS.STATE, {
		ok: 5,
		fail: 1,
		passed: 0,
		images: [{ id: "abc", n: 2 }],
		history: [{ t: startTime - 1000, feature: "chat", providerId: "claude-main", modelId: "claude-sonnet-4-5", ok: false, statusCode: 401, latencyMs: 420, error: "Invalid key sk-ant-super-secret-key-998877" }],
	});
	storage.setItem(KEYS.SESSIONS, { s1: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] });

	const calls = { test: [], models: [], image: [], notify: [], migratePersist: [] };
	const config = {
		PROVIDER_TEMPLATES: [],
		createDefaultSettings: initialSettings,
		loadSettings: () => storage.getItem(KEYS.SETTINGS, initialSettings()),
		saveSettings(next) {
			const prev = storage.getItem(KEYS.SETTINGS, initialSettings());
			const copy = JSON.parse(JSON.stringify(next));
			for (const [id, p] of Object.entries(copy.providers ?? {})) {
				if (p.clearApiKey) {
					delete p.apiKey;
					delete p.clearApiKey;
				} else if (!p.apiKey && prev.providers?.[id]?.apiKey) p.apiKey = prev.providers[id].apiKey;
			}
			storage.setItem(KEYS.SETTINGS, copy);
			return { ok: true, settings: copy };
		},
		toPublicSettings(settings) {
			const pub = stripSecrets(settings);
			for (const [id, p] of Object.entries(settings.providers ?? {})) {
				if (pub.providers?.[id]) {
					pub.providers[id].hasKey = Boolean(p.apiKey);
					pub.providers[id].keyHint = p.apiKey && p.apiKey.length > 12 ? `${p.apiKey.slice(0, 4)}\u2026${p.apiKey.slice(-4)}` : "";
				}
			}
			return pub;
		},
		loadActive: () => storage.getItem(KEYS.ACTIVE, {}),
		patchActive(patch, by) {
			const cur = storage.getItem(KEYS.ACTIVE, {});
			storage.setItem(KEYS.ACTIVE, { ...cur, ...patch, updatedAt: now(), by });
		},
		redactSecrets(str, settings) {
			let out = String(str ?? "");
			for (const p of Object.values(settings?.providers ?? {})) if (p?.apiKey) out = out.split(p.apiKey).join("[REDACTED]");
			return out.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]").replace(/sk-[\w-]{10,}/g, "[REDACTED]");
		},
		migrateV1ToV2IfNeeded(persist) {
			calls.migratePersist.push(persist);
		},
		migrateV1ToV2(v1) {
			const base = initialSettings();
			base.global.timeoutSec = Number(v1.Timeout) || 45;
			return { settings: base, active: { v: 1, activeProfileId: "fast-daily", overrides: {}, toggles: base.toggles } };
		},
	};
	const state = {
		loadState: () => storage.getItem(KEYS.STATE, { ok: 0, fail: 0, history: [], images: [] }),
		clearLogs: () => storage.setItem(KEYS.STATE, { ...storage.getItem(KEYS.STATE, {}), ok: 0, fail: 0, history: [] }),
		clearImages: () => storage.setItem(KEYS.STATE, { ...storage.getItem(KEYS.STATE, {}), images: [] }),
		getSafeSummary(settings, active) {
			const pid = active?.activeProfileId ?? settings.defaultProfileId;
			const prof = settings.profiles?.[pid] ?? { id: pid, name: pid, slots: {} };
			const slots = {};
			for (const s of ["chat", "vision", "compose", "webSearch", "image"]) {
				const b = active?.overrides?.[s] ?? prof.slots?.[s] ?? null;
				slots[s] = b ? { providerId: b.providerId, providerName: settings.providers?.[b.providerId]?.name, modelId: b.modelId } : null;
			}
			return { activeProfile: { id: prof.id, name: prof.name }, tuned: Object.keys(active?.overrides ?? {}).length > 0, slots, toggles: active?.toggles ?? settings.toggles, health: { "claude-main": { cooling: false, cooldownUntil: 0, lastStatus: 401 } } };
		},
	};

	const auth = createAuth(storage, { now });
	const page = createWebPage({ auth, version: "2.0.0", iconUrl: "https://raw.githubusercontent.com/demo/repo/icon.png" });
	const api = createWebApi({
		storage,
		auth,
		config,
		state,
		sessions: { clearSessions: () => storage.removeItem(KEYS.SESSIONS) },
		llm: {
			listModels: async provider => {
				calls.models.push(provider);
				return ["claude-sonnet-4-5", "gpt-image-1", "text-embedding-3-small"];
			},
			testModel: async (provider, modelId) => {
				calls.test.push({ provider, modelId });
				return { ok: true, status: 200, ms: 210, model: modelId, text: "pong" };
			},
			fetchBalance: async () => "¥10.00",
		},
		image: {
			generateImage: async (target, prompt) => {
				calls.image.push({ target, prompt });
				return new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
			},
			publishImage: () => ({ id: "deadbeef", url: `https://${DOMAINS.IMAGE_HOST}/yabuli/image-generation/prod/final/siri-llm/deadbeef.jpg`, mime: "image/jpeg", width: 512, height: 512, sizeBytes: 12345, chunks: 1 }),
		},
		router: {
			parseInlineOverride: (text, feature) => ({ text: text.replace(/^cl:\s*/, ""), override: text.startsWith("cl:") ? { kind: "model", providerId: "claude-main", modelId: "claude-sonnet-4-5", via: "cl:" } : null, feature }),
		},
		notify: (t, s, b) => calls.notify.push({ t, s, b }),
		keys: KEYS,
		now,
		version: "2.0.0",
		platform: "Shadowrocket",
	});

	const postApi = async (action, body = {}, headers = {}) => {
		const res = await api.handle({
			method: "POST",
			url: `${ORIGIN}${PATHS.API_PREFIX}${action}`,
			headers: { "sec-fetch-site": "same-origin", origin: ORIGIN, ...headers },
			body: JSON.stringify(body),
		});
		return { status: res.response.status, headers: res.response.headers, json: JSON.parse(res.response.body) };
	};

	return { storage, auth, page, api, calls, postApi, advance };
}

test("纯 JS SHA-256 与恒定时间比较", () => {
	assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
	assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	assert.equal(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
	assert.equal(sha256Hex("小火箭").length, 64);
	assert.equal(sameText("abc", "abc"), true);
	assert.equal(sameText("abc", "abd"), false);
	assert.equal(sameText("abc", "ab"), false);
});

test("P0-3 入口流程：一次性 ?c= 码、Fetch Metadata、cross-site 拦截、CSP 与无 innerHTML/WebGL", () => {
	const { page, advance } = makeHarness();

	// 1. /gateway/oauth/banned 签发一次性 code 并 302
	const r1 = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.ENTRY_PATH}`, headers: {} }).response;
	assert.equal(r1.status, 302);
	assert.equal(r1.headers["Cache-Control"], "no-store");
	const m = /^https:\/\/oauth2-open\.qianwen\.com\/siri-llm\/\?c=([0-9a-f]{32})$/.exec(r1.headers.Location);
	assert.ok(m, `unexpected redirect: ${r1.headers.Location}`);
	const code = m[1];

	// 2. 带 cross-site 头即使有合法 code 也拒绝
	const cross = page.handle({ method: "GET", url: r1.headers.Location, headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" } }).response;
	assert.equal(cross.status, 403);

	// 3. 首次使用 code 成功，且内联 session 令牌与 replaceState，CSP 完整
	const ok = page.handle({ method: "GET", url: r1.headers.Location, headers: {} }).response;
	assert.equal(ok.status, 200);
	assert.match(ok.headers["Content-Security-Policy"], /default-src 'none'/);
	assert.match(ok.headers["Content-Security-Policy"], /manifest-src 'self'/);
	assert.match(ok.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
	assert.match(ok.headers["Content-Security-Policy"], new RegExp(DOMAINS.IMAGE_HOST.replace(/\./g, "\\.")));
	assert.match(ok.headers["Content-Security-Policy"], /https:\/\/raw\.githubusercontent\.com/);
	assert.equal(ok.headers["X-Frame-Options"], "DENY");
	assert.match(ok.body, /"mode":"session"/);
	assert.match(ok.body, /history\.replaceState/);

	// 4. 同一 code 第二次使用失效
	const reuse = page.handle({ method: "GET", url: r1.headers.Location, headers: {} }).response;
	assert.equal(reuse.status, 403);

	// 5. 超过 60 秒过期
	const r2 = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.ENTRY_PATH}`, headers: {} }).response;
	advance(61_000);
	const expired = page.handle({ method: "GET", url: r2.headers.Location, headers: {} }).response;
	assert.equal(expired.status, 403);

	// 6. PWA 直接导航（Sec-Fetch-Mode: navigate + Sec-Fetch-Site: none）允许
	const pwa = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.PANEL_PATH}`, headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" } }).response;
	assert.equal(pwa.status, 200);

	// 7. 既无 code 也无导航头 → 403
	const bare = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.PANEL_PATH}`, headers: {} }).response;
	assert.equal(bare.status, 403);

	// 8. manifest.json
	const mf = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.MANIFEST_PATH}`, headers: {} }).response;
	assert.equal(mf.status, 200);
	assert.equal(JSON.parse(mf.body).start_url, PATHS.PANEL_PATH);

	// 9. 前端无 innerHTML、无 WebGL
	assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i.test(UI_SCRIPT), false);
	assert.equal(/webgl/i.test(UI_SCRIPT), false);
});

test("零 CORS、只允许 POST、跨站/异源拒绝与全量 API 404 兜底", async () => {
	const { api, auth, postApi } = makeHarness();
	const token = auth.issueSession();

	const opt = (await api.handle({ method: "OPTIONS", url: `${ORIGIN}${PATHS.API_PREFIX}bootstrap`, headers: {} })).response;
	assert.equal(opt.status, 403);
	assert.equal(opt.headers["Access-Control-Allow-Origin"], undefined);

	const get = (await api.handle({ method: "GET", url: `${ORIGIN}${PATHS.API_PREFIX}bootstrap`, headers: {} })).response;
	assert.equal(get.status, 405);

	const cross = await postApi("bootstrap", {}, { "sec-fetch-site": "cross-site", "x-siri-token": token });
	assert.equal(cross.status, 403);

	const badOrigin = await postApi("bootstrap", {}, { origin: "https://evil.example", "x-siri-token": token });
	assert.equal(badOrigin.status, 403);

	const noTok = await postApi("bootstrap", {}, {});
	assert.equal(noTok.status, 401);

	const unknown = await postApi("does/not-exist?foo=1", {}, { "x-siri-token": token });
	assert.equal(unknown.status, 404);
});

test("PIN 解锁、5 次失败锁定 5 分钟，但 Token 失败绝不锁定（P1-4）", async () => {
	const { auth, page, postApi, advance } = makeHarness();
	const s1 = auth.issueSession();

	// 启用 PIN
	const setRes = await postApi("auth/session", { action: "set-pin", newPin: "2468" }, { "x-siri-token": s1 });
	assert.equal(setRes.status, 200);
	assert.equal(setRes.json.data.pinEnabled, true);

	// 打开页面现在只下发 unlock 票据，不直接发会话
	const pg = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.PANEL_PATH}`, headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" } }).response;
	const boot = JSON.parse(/window\.__BOOT__=(\{[^;]+\});/.exec(pg.body)[1]);
	assert.equal(boot.mode, "unlock");

	// unlock 票据不能调业务接口
	const denyBiz = await postApi("bootstrap", {}, { "x-siri-token": boot.token });
	assert.equal(denyBiz.status, 401);

	// 连续 4 次输错 PIN 返回 403，第 5 次锁定返回 429
	for (let i = 0; i < 4; i++) {
		const w = await postApi("auth/unlock", { pin: "0000" }, { "x-siri-unlock": boot.token });
		assert.equal(w.status, 403);
	}
	const locked = await postApi("auth/unlock", { pin: "0000" }, { "x-siri-unlock": boot.token });
	assert.equal(locked.status, 429);
	assert.equal(locked.json.code, "PIN_LOCKED");

	// 锁定期间输对 PIN 也拒绝
	const stillLocked = await postApi("auth/unlock", { pin: "2468" }, { "x-siri-unlock": boot.token });
	assert.equal(stillLocked.status, 429);

	// 5 分钟后重新打开页面拿新 unlock 票据并解锁成功拿到会话
	advance(5 * 60 * 1000 + 1000);
	const pg2 = page.handle({ method: "GET", url: `${ORIGIN}${PATHS.PANEL_PATH}`, headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" } }).response;
	const boot2 = JSON.parse(/window\.__BOOT__=(\{[^;]+\});/.exec(pg2.body)[1]);
	const unlocked = await postApi("auth/unlock", { pin: "2468" }, { "x-siri-unlock": boot2.token });
	assert.equal(unlocked.status, 200);
	assert.ok(unlocked.json.data.token);

	// 会话令牌连续输错 10 次也不会锁死正确令牌
	for (let i = 0; i < 10; i++) {
		const bad = await postApi("bootstrap", {}, { "x-siri-token": "wrong" });
		assert.equal(bad.status, 401);
	}
	const stillOk = await postApi("bootstrap", {}, { "x-siri-token": unlocked.json.data.token });
	assert.equal(stillOk.status, 200);
});

test("P0-1 防 Key 外泄神谕：修改 baseURL origin 或 authType 禁回填/沿用旧 Key", async () => {
	const { auth, postApi, calls } = makeHarness();
	const token = auth.issueSession();

	// 1. providers/test 改 baseURL origin 且不带新 Key → 拒绝，不发请求
	const t1 = await postApi("providers/test", { providerId: "claude-main", draft: { baseURL: "https://evil.example/v1" }, modelId: "claude-sonnet-4-5" }, { "x-siri-token": token });
	assert.equal(t1.status, 400);
	assert.equal(t1.json.code, "VALIDATION_ERROR");
	assert.equal(calls.test.length, 0);

	// 2. providers/models 改 authType 且不带新 Key → 拒绝
	const m1 = await postApi("providers/models", { providerId: "claude-main", draft: { authType: "bearer" } }, { "x-siri-token": token });
	assert.equal(m1.status, 400);
	assert.equal(calls.models.length, 0);

	// 3. providers/test-image 改 origin → 拒绝
	const im1 = await postApi("providers/test-image", { providerId: "img-main", draft: { baseURL: "https://evil.example/v1" }, modelId: "gpt-image-1" }, { "x-siri-token": token });
	assert.equal(im1.status, 400);
	assert.equal(calls.image.length, 0);

	// 4. providers/upsert 改 origin 且没带新 Key → 拒绝
	const u1 = await postApi("providers/upsert", { provider: { id: "claude-main", baseURL: "https://evil.example/v1" } }, { "x-siri-token": token });
	assert.equal(u1.status, 400);

	// 5. 同 origin 同 authType 改路径测试 → 放行并沿用旧 Key
	const t2 = await postApi("providers/test", { providerId: "claude-main", draft: { baseURL: "https://api.anthropic.com/v1/beta" }, modelId: "claude-sonnet-4-5" }, { "x-siri-token": token });
	assert.equal(t2.status, 200);
	assert.equal(calls.test.length, 1);
	assert.equal(calls.test[0].provider.apiKey, "sk-ant-super-secret-key-998877");

	// 6. 改 origin 同时提供新 Key → 允许
	const u2 = await postApi("providers/upsert", { provider: { id: "claude-main", baseURL: "https://relay.example.com/v1", apiKey: "sk-new-relay-key-123456" } }, { "x-siri-token": token });
	assert.equal(u2.status, 200);
});

test("P0-2 含密钥导出必须设 PIN 且校验通过；默认导出完全脱敏", async () => {
	const { auth, postApi } = makeHarness();
	const token = auth.issueSession();

	// 脱敏导出永远可用，且剥离 apiKey 与敏感头
	const safe = await postApi("config/export", { includeSecrets: false }, { "x-siri-token": token });
	assert.equal(safe.status, 200);
	assert.equal(safe.json.data.includesSecrets, false);
	assert.equal(safe.json.data.payload.providers["claude-main"].apiKey, undefined);
	assert.equal(safe.json.data.payload.providers["claude-main"].extraHeaders.Authorization, undefined);
	assert.equal(safe.json.data.payload.providers["claude-main"].extraHeaders["X-Custom"], "ok");

	// 未设 PIN 时含密钥导出拒绝
	const noPin = await postApi("config/export", { includeSecrets: true }, { "x-siri-token": token });
	assert.equal(noPin.status, 403);
	assert.equal(noPin.json.code, "PIN_REQUIRED");

	// 设置 PIN 后，错 PIN 拒绝，对 PIN 放行
	await postApi("auth/session", { action: "set-pin", newPin: "1357" }, { "x-siri-token": token });
	const badPin = await postApi("config/export", { includeSecrets: true, pin: "9999" }, { "x-siri-token": token });
	assert.equal(badPin.status, 403);

	const goodPin = await postApi("config/export", { includeSecrets: true, pin: "1357" }, { "x-siri-token": token });
	assert.equal(goodPin.status, 200);
	assert.equal(goodPin.json.data.includesSecrets, true);
	assert.equal(goodPin.json.data.payload.providers["claude-main"].apiKey, "sk-ant-super-secret-key-998877");
});

test("P2-5 拒绝非私网明文 http 带密钥；允许私网 http 与无密钥 http", async () => {
	const { auth, postApi } = makeHarness();
	const token = auth.issueSession();

	assert.equal(isPrivateOrigin(originOf("http://192.168.31.9:11434/v1")), true);
	assert.equal(isPrivateOrigin(originOf("http://127.0.0.1:8080/v1")), true);
	assert.equal(isPrivateOrigin(originOf("http://api.public.example/v1")), false);

	const pubHttp = await postApi("providers/upsert", { provider: { name: "Bad", protocol: "openai-chat", baseURL: "http://api.public.example/v1", authType: "bearer", apiKey: "sk-1234567890123" } }, { "x-siri-token": token });
	assert.equal(pubHttp.status, 400);

	const lanHttp = await postApi("providers/upsert", { provider: { name: "NAS", protocol: "openai-chat", baseURL: "http://192.168.31.9:8080/v1", authType: "bearer", apiKey: "sk-1234567890123" } }, { "x-siri-token": token });
	assert.equal(lanHttp.status, 200);

	const noAuthHttp = await postApi("providers/upsert", { provider: { name: "Open", protocol: "openai-chat", baseURL: "http://open.example/v1", authType: "none" } }, { "x-siri-token": token });
	assert.equal(noAuthHttp.status, 200);
});

test("P1-1 test-image 只返回本地图片 URL，不回传 b64", async () => {
	const { auth, postApi } = makeHarness();
	const token = auth.issueSession();

	const res = await postApi("providers/test-image", { providerId: "img-main", modelId: "gpt-image-1" }, { "x-siri-token": token });
	assert.equal(res.status, 200);
	assert.equal(res.json.data.ok, true);
	assert.match(res.json.data.url, /^https:\/\/yabuli-sh-prod\.oss-cn-shanghai\.aliyuncs\.com\//);
	assert.equal("b64" in res.json.data, false);
});

test("P1-5 / P1-9 Shortcut Token：浏览器生成哈希存储、最小权限、校验目标、失败不锁死", async () => {
	const { auth, storage, postApi, calls } = makeHarness();
	const session = auth.issueSession();
	const rawToken = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
	const hash = sha256Hex(rawToken);

	// 1. 注册哈希，明文不落盘
	const reg = await postApi("shortcut/token", { action: "register", tokenHash: hash, hint: "a1b2\u20268f90" }, { "x-siri-token": session });
	assert.equal(reg.status, 200);
	assert.equal(reg.json.data.enabled, true);
	assert.equal(storage.raw.get(KEYS.AUTH).includes(rawToken), false);

	// 2. 最小权限：Shortcut Token 不能访问控制台管理接口
	const denyAdmin = await postApi("bootstrap", {}, { "x-shortcut-token": rawToken });
	assert.equal(denyAdmin.status, 401);
	const denyExport = await postApi("config/export", { includeSecrets: false }, { "x-shortcut-token": rawToken });
	assert.equal(denyExport.status, 401);

	// 3. 快捷指令（无 Sec-Fetch / Origin）调用 status，不泄露密钥与 lastError
	const st = await postApi("shortcut/status", {}, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(st.status, 200);
	assert.equal(JSON.stringify(st.json).includes("sk-ant"), false);
	assert.equal(JSON.stringify(st.json).includes("lastError"), false);

	// 4. switch 校验不存在的 modelId → 404
	const badModel = await postApi("shortcut/switch", { slot: "chat", providerId: "claude-main", modelId: "not-in-list" }, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(badModel.status, 404);

	// 5. switch 合法预设 → 更新 SiriLLMActive 且弹通知
	const sw = await postApi("shortcut/switch", { profileId: "deep-think", notify: true }, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(sw.status, 200);
	assert.equal(storage.getItem(KEYS.ACTIVE).activeProfileId, "deep-think");
	assert.equal(storage.getItem(KEYS.ACTIVE).by, "shortcut");
	assert.equal(calls.notify.length, 1);

	// 6. toggle all
	const tg = await postApi("shortcut/toggle", { feature: "all" }, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(tg.status, 200);
	assert.equal(tg.json.data.toggles.chat, false);

	// 7. 25 次错误 Shortcut Token 只计数不锁死，正确 Token 仍可通过
	for (let i = 0; i < 25; i++) {
		const f = await postApi("shortcut/status", {}, { "sec-fetch-site": "", origin: "", "x-shortcut-token": "0".repeat(64) });
		assert.equal(f.status, 401);
	}
	assert.equal(auth.shortcutStatus().failCount, 25);
	const stillWorks = await postApi("shortcut/status", {}, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(stillWorks.status, 200);

	// 8. 吊销后失效
	await postApi("shortcut/token", { action: "revoke" }, { "x-siri-token": session });
	const revoked = await postApi("shortcut/status", {}, { "sec-fetch-site": "", origin: "", "x-shortcut-token": rawToken });
	assert.equal(revoked.status, 401);
});

test("导入 Dry-Run、同源保留密钥守卫、诊断报告脱敏与浏览器熵混入", async () => {
	const { auth, storage, postApi } = makeHarness();
	const token = auth.issueSession();
	const poolBefore = storage.getItem(KEYS.AUTH)?.pool;

	// 携带 _e 混入熵池
	const rpt = await postApi("diagnostics/report", { recent: 10, _e: "f".repeat(64) }, { "x-siri-token": token });
	assert.equal(rpt.status, 200);
	assert.equal(rpt.json.data.markdown.includes("sk-ant-super-secret"), false);
	assert.notEqual(storage.getItem(KEYS.AUTH)?.pool, poolBefore);

	// 导入脱敏配置：同源厂商保留密钥，换源厂商不保留
	const exported = (await postApi("config/export", { includeSecrets: false }, { "x-siri-token": token })).json.data;
	exported.payload.providers["img-main"].baseURL = "https://other-host.example/v1";
	const dry = await postApi("config/import", { payload: exported, dryRun: true, keepExistingSecrets: true }, { "x-siri-token": token });
	assert.equal(dry.status, 200);
	assert.deepEqual(dry.json.data.diff.keysKept, ["claude-main"]);

	const applied = await postApi("config/import", { payload: exported, dryRun: false, keepExistingSecrets: true }, { "x-siri-token": token });
	assert.equal(applied.status, 200);
	const saved = storage.getItem(KEYS.SETTINGS);
	assert.equal(saved.providers["claude-main"].apiKey, "sk-ant-super-secret-key-998877");
	assert.equal(saved.providers["img-main"].apiKey, undefined);

	// 清理缓存作用域
	const clr = await postApi("diagnostics/clear", { scope: "sessions" }, { "x-siri-token": token });
	assert.equal(clr.status, 200);
	assert.equal(storage.getItem(KEYS.SESSIONS), null);
});

test("P1 bootstrap 首次打开控制台时触发 migrateV1ToV2IfNeeded(true) 落盘迁移", async () => {
	const { auth, postApi, calls } = makeHarness();
	const token = auth.issueSession();
	assert.deepEqual(calls.migratePersist, []);
	const res = await postApi("bootstrap", {}, { "x-siri-token": token });
	assert.equal(res.status, 200);
	assert.deepEqual(calls.migratePersist, [true]);
});

test("新增厂商：未填名称可先拉取模型，首次保存含模型厂商自动激活 chat 槽位", async () => {
	const { auth, storage, postApi } = makeHarness();
	const token = auth.issueSession();
	// 1. draft.name 为空串也能拉取模型
	const m = await postApi("providers/models", { draft: { name: "", protocol: "openai-chat", baseURL: "https://api.openai.com/v1", authType: "bearer", apiKey: "sk-draft-1234567890" } }, { "x-siri-token": token });
	assert.equal(m.status, 200);
	assert.ok(m.json.data.chat.includes("claude-sonnet-4-5"));

	// 2. 清空预设/槽位模拟全新安装，保存带模型厂商后自动绑定 chat
	storage.setItem(KEYS.SETTINGS, { schemaVersion: 2, defaultProfileId: "", providers: {}, profiles: {}, toggles: { chat: true, compose: true, vision: true, account: true }, prompts: { chat: "", compose: "", vision: "" }, global: { timeoutSec: 45 } });
	storage.setItem(KEYS.ACTIVE, { v: 1, activeProfileId: "", overrides: {}, toggles: null, updatedAt: 0, by: "" });
	const saved = await postApi("providers/upsert", { provider: { name: "Demo", protocol: "openai-chat", baseURL: "https://api.openai.com/v1", authType: "bearer", apiKey: "sk-demo-1234567890", models: [{ id: "gpt-4o", label: "gpt-4o", capabilities: {}, params: {} }] } }, { "x-siri-token": token });
	assert.equal(saved.status, 200);
	const active = storage.getItem(KEYS.ACTIVE);
	assert.equal(active.overrides.chat.providerId, saved.json.data.provider.id);
	assert.equal(active.overrides.chat.modelId, "gpt-4o");
});
