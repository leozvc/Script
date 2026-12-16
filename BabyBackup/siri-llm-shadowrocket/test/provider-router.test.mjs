import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { createBudget } from "../src/core/budget.mjs";
import {
	createDefaultSettings,
	getEffectiveConfig,
	loadActive,
	loadSettings,
	maskApiKey,
	migrateV1ToV2,
	migrateV1ToV2IfNeeded,
	patchActive,
	redactSecrets,
	saveSettings,
	toPublicSettings,
	validateOriginAuthKeyGuard,
} from "../src/core/config-store.mjs";
import { KEYS } from "../src/core/constants.mjs";
import { buildImageRequest, generateImage, IMAGE_TOOL, publishImage } from "../src/core/image-gen.mjs";
import { splitCompose } from "../src/core/prompts.mjs";
import { applyAuth } from "../src/core/providers/auth.mjs";
import { callModel, listModels, testModel } from "../src/core/providers/index.mjs";
import { separateThinking, stripThinking } from "../src/core/providers/thinking.mjs";
import { createRequestHandler } from "../src/core/request-handler.mjs";
import { classifyError, executePlan, parseInlineOverride, planRoute } from "../src/core/router.mjs";
import { clearSessions, getSession, saveSessionTurn } from "../src/core/session-store.mjs";
import { getSafeSummary, isCircuitOpen, loadState, readImageChunks, recordCircuitFailure, recordRequest } from "../src/core/state-store.mjs";

/** 轻量内存版 Shadowrocket $persistentStore */
function resetStore() {
	const db = new Map();
	globalThis.$rocket = true;
	globalThis.$persistentStore = {
		read: k => (db.has(k) ? db.get(k) : null),
		write: (v, k) => {
			db.set(k, String(v));
			return true;
		},
	};
	return db;
}

/** 构造一套包含 3 厂商 + 多模态预设的基准设置 */
function seedSettings() {
	const s = createDefaultSettings();
	s.providers = {
		ds: {
			id: "ds",
			name: "DeepSeek",
			presetId: "deepseek",
			protocol: "openai-chat",
			baseURL: "https://api.deepseek.com/v1",
			authType: "bearer",
			apiKey: "sk-deepseek-secret-1234567890",
			siteUrl: "https://chat.deepseek.com/",
			enabled: true,
			models: [
				{ id: "deepseek-chat", alias: "ds", capabilities: { vision: false, tools: true }, params: { timeoutSec: 30, reasoningMode: "off" } },
			],
		},
		claude: {
			id: "claude",
			name: "Claude",
			presetId: "anthropic",
			protocol: "anthropic-messages",
			baseURL: "https://api.anthropic.com/v1",
			authType: "x-api-key",
			apiKey: "sk-ant-secret-abcdef123456",
			siteUrl: "https://claude.ai/",
			enabled: true,
			models: [
				{ id: "claude-sonnet-5-5", alias: "claude", capabilities: { vision: true, tools: true, webSearch: true }, params: { timeoutSec: 40, thinkingBudget: 4096 } },
			],
		},
		gemini: {
			id: "gemini",
			name: "Gemini",
			presetId: "gemini",
			protocol: "gemini-generateContent",
			baseURL: "https://generativelanguage.googleapis.com/v1beta",
			authType: "x-goog-api-key",
			apiKey: "AIzaSySecretKey0123456789abcd",
			siteUrl: "https://gemini.google.com/",
			enabled: true,
			models: [
				{ id: "gemini-3.8-flash", alias: "gem", capabilities: { vision: true, tools: true, webSearch: true }, params: { timeoutSec: 25, thinkingBudget: 0, reasoningMode: "off" } },
				{ id: "gemini-nano-banana-3", alias: "banana", capabilities: { imageGen: true }, params: { timeoutSec: 45 } },
			],
		},
	};
	s.profiles = {
		main: {
			id: "main",
			name: "全能多模态",
			slots: {
				chat: { providerId: "ds", modelId: "deepseek-chat", fallback: [{ providerId: "gemini", modelId: "gemini-3.8-flash" }, { providerId: "claude", modelId: "claude-sonnet-5-5" }] },
				vision: { providerId: "gemini", modelId: "gemini-3.8-flash", fallback: [{ providerId: "claude", modelId: "claude-sonnet-5-5" }] },
				compose: { providerId: "claude", modelId: "claude-sonnet-5-5", fallback: [{ providerId: "ds", modelId: "deepseek-chat" }] },
				webSearch: { providerId: "gemini", modelId: "gemini-3.8-flash", paramsOverride: { webSearch: true }, fallback: [] },
				image: { providerId: "gemini", modelId: "gemini-nano-banana-3", fallback: [] },
			},
		},
		fast: {
			id: "fast",
			name: "极速日常",
			slots: { chat: { providerId: "gemini", modelId: "gemini-3.8-flash", paramsOverride: { timeoutSec: 20 }, fallback: [] }, vision: null, compose: null, webSearch: null, image: null },
		},
	};
	s.defaultProfileId = "main";
	s.routing.inlineOverride.aliases = {
		克劳德: { type: "model", providerId: "claude", modelId: "claude-sonnet-5-5" },
		极速: { type: "profile", profileId: "fast" },
	};
	const res = saveSettings(s);
	assert.equal(res.ok, true);
	return res.settings;
}

describe("config-store: v1→v2 迁移、P0-1/P2-5 校验与脱敏", () => {
	let db;
	beforeEach(() => {
		db = resetStore();
	});

	it("v1→v2 纯函数迁移 + loadSettings 不回写 + migrateV1ToV2IfNeeded(true) 落盘并备份", () => {
		const v1 = {
			Provider: "deepseek",
			DeepSeekKey: "sk-v1-ds-key-0123456789",
			DeepSeekModel: "deepseek-flash",
			ImageProvider: "gemini",
			GeminiKey: "AIzaSyV1GeminiKey00001111",
			ImageModel: "gemini-nano-banana-3",
			CustomIds: "abc123",
			Custom_abc123_Name: "自建中转",
			Custom_abc123_Format: "anthropic",
			Custom_abc123_URL: "https://relay.example.com",
			Custom_abc123_Key: "sk-custom-relay-999999",
			Custom_abc123_Model: "claude-sonnet-5-5",
			Custom_abc123_Vision: "no",
			EnableCompose: "0",
			Timeout: "110",
			Policy: "PROXY",
		};
		db.set(KEYS.SETTINGS, JSON.stringify(v1));

		const inMem = loadSettings();
		assert.equal(inMem.schemaVersion, 2);
		assert.equal(inMem.providers.builtin_deepseek.apiKey, "sk-v1-ds-key-0123456789");
		assert.equal(inMem.providers.custom_abc123.protocol, "anthropic-messages");
		assert.equal(inMem.providers.custom_abc123.authType, "anthropic-dual");
		assert.equal(inMem.providers.custom_abc123.baseURL, "https://relay.example.com/v1");
		assert.equal(inMem.global.timeoutSec, 80); // 钳位到 80
		assert.equal(inMem.toggles.compose, false);
		assert.equal(inMem.toggles.chat, true);
		// loadSettings 严禁回写 v1 存储
		assert.equal(JSON.parse(db.get(KEYS.SETTINGS)).schemaVersion, undefined);

		const res = migrateV1ToV2IfNeeded(true);
		assert.equal(res.migrated, true);
		assert.ok(res.notes.some(n => n.includes("Policy")));
		assert.equal(JSON.parse(db.get(KEYS.SETTINGS)).schemaVersion, 2);
		assert.equal(JSON.parse(db.get(KEYS.V1_BACKUP)).Provider, "deepseek");
		assert.equal(loadActive().toggles.compose, false);

		const pure = migrateV1ToV2(v1);
		assert.equal(pure.settings.profiles["migrated-default"].slots.image.providerId, "builtin_gemini");
	});

	it("P0-1：修改 baseURL origin 或 authType 禁止沿用旧 Key（草稿拦截 + upsert 清空）", () => {
		const s = seedSettings();
		const prev = s.providers.claude;

		// 同 origin 同 authType 允许沿用
		const okSame = validateOriginAuthKeyGuard(prev, { baseURL: "https://api.anthropic.com/v1/extra", authType: "x-api-key" });
		assert.equal(okSame.ok, true);
		assert.equal(okSame.apiKey, prev.apiKey);

		// 换 origin 不带新 Key → 拒绝
		const badOrigin = validateOriginAuthKeyGuard(prev, { baseURL: "https://evil.example.com/v1", authType: "x-api-key" });
		assert.equal(badOrigin.ok, false);
		assert.match(badOrigin.error, /VALIDATION_ERROR/);

		// 换 authType 不带新 Key → 拒绝
		const badAuth = validateOriginAuthKeyGuard(prev, { baseURL: prev.baseURL, authType: "bearer" });
		assert.equal(badAuth.ok, false);

		// upsert 改 origin 且未带新 Key → 旧 Key 被清空
		const mutated = structuredClone(s);
		mutated.providers.claude.baseURL = "https://other-host.example.com/v1";
		delete mutated.providers.claude.apiKey;
		const saved = saveSettings(mutated);
		assert.equal(saved.ok, true);
		assert.equal(saved.settings.providers.claude.apiKey, "");
	});

	it("P2-5 与 URL userinfo/端口安全：公网 http:// 与 http://127.0.0.1:80@evil.com/v1 均被拒绝；默认端口归一化", () => {
		const s = seedSettings();
		// userinfo@ 伪装私网绕过测试
		const badUserinfo = structuredClone(s);
		badUserinfo.providers.spoof = {
			id: "spoof",
			name: "Spoof",
			presetId: "custom",
			protocol: "openai-chat",
			baseURL: "http://127.0.0.1:80@evil.com/v1",
			authType: "bearer",
			apiKey: "sk-leak-123456",
			models: [],
		};
		assert.equal(saveSettings(badUserinfo).ok, false);
		// userinfo@ 伪装 origin 绕过 P0-1 测试
		assert.equal(validateOriginAuthKeyGuard(s.providers.claude, { baseURL: "https://api.anthropic.com@evil.com/v1", authType: "x-api-key" }).ok, false);
		// 默认端口 :443 归一化等价
		assert.equal(validateOriginAuthKeyGuard(s.providers.claude, { baseURL: "https://api.anthropic.com:443/v1", authType: "x-api-key" }).ok, true);

		s.providers.bad = {
			id: "bad",
			name: "Bad",
			presetId: "custom",
			protocol: "openai-chat",
			baseURL: "http://api.public.example.com/v1",
			authType: "bearer",
			apiKey: "sk-plain-123456",
			models: [],
		};
		const r1 = saveSettings(s);
		assert.equal(r1.ok, false);
		assert.equal(r1.status, 400);

		delete s.providers.bad;
		s.providers.lan = {
			id: "lan",
			name: "NAS Gateway",
			presetId: "ollama",
			protocol: "openai-chat",
			baseURL: "http://192.168.31.9:18765/v1",
			authType: "bearer",
			apiKey: "sk-lan-token-123456",
			models: [],
		};
		const r2 = saveSettings(s);
		assert.equal(r2.ok, true);
	});

	it("脱敏规则：maskApiKey / toPublicSettings / redactSecrets / getSafeSummary 不泄密且不含 lastError", () => {
		const s = seedSettings();
		assert.equal(maskApiKey("sk-1234567890abcdef"), "sk-1\u2026cdef");
		assert.equal(maskApiKey("short"), "***");

		const pub = toPublicSettings(s);
		assert.equal("apiKey" in pub.providers.ds, false);
		assert.equal(pub.providers.ds.hasKey, true);
		assert.equal(pub.providers.ds.keyHint, "sk-d\u20267890");

		const rawErr = "Incorrect API key: sk-deepseek-secret-1234567890 at https://g.com?key=AIzaSySecretKey0123456789abcd";
		const red = redactSecrets(rawErr, s);
		assert.equal(red.includes("sk-deepseek-secret"), false);
		assert.equal(red.includes("AIzaSySecretKey"), false);

		recordCircuitFailure("ds", 1000, { threshold: 1, cooldownSec: 120, status: 401, error: rawErr, settings: s });
		assert.equal(loadState().circuitBreaker.ds.lastError.includes("sk-deepseek-secret"), false);
		const summary = getSafeSummary(s, loadActive(), 2000);
		assert.equal(summary.health.ds.cooling, true);
		assert.equal(summary.health.ds.lastStatus, 401);
		assert.equal("lastError" in summary.health.ds, false);
		assert.equal(JSON.stringify(summary).includes("sk-"), false);
	});
});

describe("providers: 4 协议适配、7 种鉴权与双层思考剥离", () => {
	beforeEach(() => resetStore());

	it("7 种鉴权策略正确注入", () => {
		assert.equal(applyAuth("bearer", "Bearer sk-1", "https://a/v1").headers.Authorization, "Bearer sk-1");
		assert.equal(applyAuth("x-api-key", "sk-2", "https://a/v1").headers["x-api-key"], "sk-2");
		const dual = applyAuth("anthropic-dual", "sk-3", "https://a/v1").headers;
		assert.equal(dual["x-api-key"], "sk-3");
		assert.equal(dual.Authorization, "Bearer sk-3");
		assert.equal(applyAuth("x-goog-api-key", "g-4", "https://a/v1").headers["x-goog-api-key"], "g-4");
		assert.equal(applyAuth("query-key", "g-5", "https://a/v1").url, "https://a/v1?key=g-5");
		assert.equal(applyAuth("azure-api-key", "az-6", "https://a/v1").headers["api-key"], "az-6");
		assert.deepEqual(applyAuth("none", "ignored", "https://a/v1").headers, {});
	});

	it("openai-chat（含 DeepSeek quirk、reasoning_content 与 <think> 双层剥离）", async () => {
		const s = seedSettings();
		let captured;
		const res = await callModel(
			{ provider: s.providers.ds, model: s.providers.ds.models[0] },
			{ system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], reasoning: { mode: "off" } },
			{
				timeoutMs: 10000,
				fetchFn: async (url, opts) => {
					captured = { url, body: JSON.parse(opts.body), headers: opts.headers };
					return {
						status: 200,
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ choices: [{ message: { reasoning_content: "internal", content: "<think>step</think>\n最终答案" } }] }),
					};
				},
			},
		);
		assert.equal(captured.url, "https://api.deepseek.com/v1/chat/completions");
		assert.deepEqual(captured.body.thinking, { type: "disabled" });
		assert.equal(res.text, "最终答案");
		assert.match(res.thinking, /internal/);
		assert.match(res.thinking, /step/);
		// 未闭合 <think> 不吞正文
		assert.equal(stripThinking("<think>truncated").text, "<think>truncated");
		assert.equal(separateThinking({ text: "hello <think>tag</think> mid" }).text, "hello <think>tag</think> mid");
	});

	it("openai-responses（store:false + web_search_preview + output_text/citations/reasoning 分离）", async () => {
		const provider = { id: "oai", name: "OpenAI", presetId: "openai", protocol: "openai-responses", baseURL: "https://api.openai.com/v1", authType: "bearer", apiKey: "sk-oai-1234567890" };
		let sent;
		const res = await callModel(
			{ provider, model: "gpt-6-luna" },
			{ system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "news" }] }], webSearch: { enabled: true }, reasoning: { mode: "low" } },
			{
				timeoutMs: 10000,
				fetchFn: async (url, opts) => {
					sent = { url, body: JSON.parse(opts.body) };
					return {
						status: 200,
						headers: {},
						body: JSON.stringify({
							output: [
								{ type: "reasoning", summary: [{ text: "thinking..." }] },
								{ type: "message", content: [{ type: "output_text", text: "今日要闻", annotations: [{ type: "url_citation", title: "News", url: "https://news.test" }] }] },
							],
						}),
					};
				},
			},
		);
		assert.equal(sent.url, "https://api.openai.com/v1/responses");
		assert.equal(sent.body.store, false);
		assert.equal(sent.body.tools[0].type, "web_search_preview");
		assert.equal(res.text, "今日要闻");
		assert.equal(res.thinking, "thinking...");
		assert.equal(res.citations[0].url, "https://news.test");
	});

	it("anthropic-messages（开 thinking 自动提升 max_tokens 并删除 temperature）", async () => {
		const s = seedSettings();
		let sent;
		const res = await callModel(
			{ provider: s.providers.claude, model: s.providers.claude.models[0] },
			{ system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "analyze" }] }], temperature: 0.5, maxTokens: 3000, reasoning: { mode: "medium", budgetTokens: 6000 } },
			{
				timeoutMs: 10000,
				fetchFn: async (url, opts) => {
					sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
					return {
						status: 200,
						headers: {},
						body: JSON.stringify({ content: [{ type: "thinking", thinking: "plan" }, { type: "text", text: "结论" }] }),
					};
				},
			},
		);
		assert.equal(sent.headers["anthropic-version"], "2023-06-01");
		assert.equal("temperature" in sent.body, false);
		assert.equal(sent.body.max_tokens, 8048); // >= 6000 + 2048
		assert.equal(res.text, "结论");
		assert.equal(res.thinking, "plan");
	});

	it("gemini-generateContent（google_search 与 functionDeclarations 互斥 + thought 过滤 + listModels + testModel）", async () => {
		const s = seedSettings();
		let sent;
		const res = await callModel(
			{ provider: s.providers.gemini, model: s.providers.gemini.models[0] },
			{ system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "天气" }] }], webSearch: { enabled: true }, tools: [IMAGE_TOOL] },
			{
				timeoutMs: 10000,
				fetchFn: async (url, opts) => {
					sent = { url, body: JSON.parse(opts.body) };
					return {
						status: 200,
						headers: {},
						body: JSON.stringify({
							candidates: [{
								content: { parts: [{ thought: true, text: "hidden" }, { text: "晴天 22 度" }] },
								groundingMetadata: { groundingChunks: [{ web: { title: "Weather", uri: "https://weather.test" } }] },
							}],
						}),
					};
				},
			},
		);
		assert.match(sent.url, /models\/gemini-3\.8-flash:generateContent$/);
		assert.deepEqual(sent.body.tools, [{ google_search: {} }]); // 未混传 functionDeclarations
		assert.equal(res.text, "晴天 22 度");
		assert.equal(res.thinking, "hidden");
		assert.equal(res.citations[0].url, "https://weather.test");

		const models = await listModels(s.providers.gemini, {
			fetchFn: async () => ({ status: 200, headers: {}, body: JSON.stringify({ models: [{ name: "models/gemini-3.8-flash" }] }) }),
		});
		assert.deepEqual(models, ["gemini-3.8-flash"]);

		const tested = await testModel(s.providers.gemini, "gemini-3.8-flash", {
			fetchFn: async () => ({ status: 200, headers: {}, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: "pong" }] } }] }) }),
		});
		assert.equal(tested.ok, true);
		assert.equal(tested.text, "pong");
	});
});

describe("router: 触发词五重防误触发、5 能力槽位、Active 覆写、3 跳降级与熔断器", () => {
	beforeEach(() => resetStore());

	it("parseInlineOverride：冒号/斜杠前缀、自然语音、话题保护、compose 隔离、switchDefault 持久口令", () => {
		const s = seedSettings();
		// 1. 冒号前缀
		const r1 = parseInlineOverride("claude: 润色这段话", "chat", s);
		assert.equal(r1.override.kind, "model");
		assert.equal(r1.override.providerId, "claude");
		assert.equal(r1.text, "润色这段话");
		// 2. 自然语音
		const r2 = parseInlineOverride("用克劳德帮我写一封请假信", "chat", s);
		assert.equal(r2.override.kind, "model");
		assert.equal(r2.override.providerId, "claude");
		assert.equal(r2.text, "写一封请假信");
		// 3. 句首模式关键词
		const r3 = parseInlineOverride("联网搜索 今天上海天气", "chat", s);
		assert.equal(r3.override.kind, "mode");
		assert.equal(r3.override.mode, "webSearch");
		// 4. 话题保护防误触发
		assert.equal(parseInlineOverride("深度思考 是什么概念", "chat", s).override, null);
		assert.equal(parseInlineOverride("claude: 是什么公司做的", "chat", s).override, null);
		assert.equal(parseInlineOverride("帮我比较 Claude 和 DeepSeek", "chat", s).override, null);
		// 5. compose 仅认前缀、不认自然口语
		assert.equal(parseInlineOverride("深度思考 是人类进步的阶梯", "compose", s).override, null);
		assert.equal(parseInlineOverride("claude: 改正式", "compose", s).override.providerId, "claude");
		// 6. 语音持久切换默认预设
		const sw = parseInlineOverride("切换默认 极速日常。", "chat", s);
		assert.deepEqual(sw, { text: "", override: { kind: "switchDefault", profileId: "fast", via: "切换默认 极速日常。" } });
	});

	it("5 能力槽位 + Chat 带图自动分流 Vision + Active overrides 与 switchProfile 清空", () => {
		const s = seedSettings();
		const eff1 = getEffectiveConfig(s, loadActive());
		// chat 带图且 ds 不支持识图 → 自动分流到 vision 槽位（gemini）
		const planImg = planRoute({
			feature: "chat",
			messages: [{ role: "user", parts: [{ type: "image", mime: "image/jpeg", data: "AA==" }, { type: "text", text: "这是什么" }] }],
			effective: eff1,
		});
		assert.equal(planImg.ok, true);
		assert.equal(planImg.slot, "vision");
		assert.equal(planImg.targets[0].provider.id, "gemini");

		// Active bindSlot 覆写（只写 overrides，不改 profile）
		patchActive({ activeProfileId: "main", overrides: { chat: { providerId: "claude", modelId: "claude-sonnet-5-5" } } }, "web");
		const eff2 = getEffectiveConfig(s, loadActive());
		assert.equal(eff2.tuned, true);
		assert.equal(eff2.slots.chat.provider.id, "claude");
		assert.equal(s.profiles.main.slots.chat.providerId, "ds");

		// 切 profile 自动清空 overrides
		patchActive({ activeProfileId: "fast" }, "shortcut");
		const eff3 = getEffectiveConfig(s, loadActive());
		assert.equal(eff3.tuned, false);
		assert.equal(eff3.slots.chat.provider.id, "gemini");

		// 尚无任何 profile（全新安装）时，active.overrides 仍须生效
		const fresh = createDefaultSettings();
		fresh.providers.ds = s.providers.ds;
		saveSettings(fresh);
		patchActive({ activeProfileId: "", overrides: { chat: { providerId: "ds", modelId: "deepseek-chat" } } }, "web");
		const effFresh = getEffectiveConfig(loadSettings(), loadActive());
		assert.equal(effFresh.tuned, true);
		assert.equal(effFresh.slots.chat.provider.id, "ds");
		assert.equal(effFresh.slots.chat.model.id, "deepseek-chat");
	});

	it("3 跳降级（429→502→成功）+ 401 跨厂商降级 + 去工具自愈 + 熔断器冷却排序", async () => {
		const s = seedSettings();
		const eff = getEffectiveConfig(s, loadActive());
		const plan = planRoute({ feature: "chat", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], effective: eff });
		assert.equal(plan.targets.length, 3);

		const called = [];
		const now = () => 10_000;
		const budget = createBudget(45, now);
		const res = await executePlan({
			plan,
			baseReq: { system: "sys", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] },
			budget,
			settings: s,
			now,
			fetchFn: async url => {
				called.push(url);
				if (url.includes("deepseek")) return { status: 429, headers: {}, body: '{"error":"rate limit"}' };
				if (url.includes("googleapis")) return { status: 502, headers: {}, body: "bad gateway" };
				return { status: 200, headers: {}, body: JSON.stringify({ content: [{ type: "text", text: "来自第三跳 Claude" }] }) };
			},
		});
		assert.equal(res.ok, true);
		assert.equal(res.usedTarget.provider.id, "claude");
		assert.equal(res.fellBackFrom.provider.id, "ds");
		assert.equal(called.length, 3);

		// 401 分类为跨厂商降级
		assert.equal(classifyError({ status: 401 }, s).action, "FALLBACK_DIFF_PROVIDER");

		// 连续 3 次失败触发熔断器 → 后续规划把 ds 排到末尾
		recordCircuitFailure("ds", 20_000, { threshold: 3, cooldownSec: 120, status: 503 });
		recordCircuitFailure("ds", 21_000, { threshold: 3, cooldownSec: 120, status: 503 });
		assert.equal(isCircuitOpen("ds", 22_000), true); // 前面 executePlan 已记 1 次 + 这里 2 次 = 3 次
		const planAfter = planRoute({ feature: "chat", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], effective: eff, now: 22_000 });
		assert.equal(planAfter.targets[0].provider.id, "gemini");
		assert.equal(planAfter.targets[2].provider.id, "ds");
	});
});

describe("request-handler & image-gen: 端到端链路验证", () => {
	beforeEach(() => resetStore());

	it("语音切换默认预设不调上游 + 写作工具禁角标 + 多轮会话粘性 + 生图分块存取", async () => {
		const s = seedSettings();
		let donePayload;
		let upstreamCalls = 0;
		const handler = createRequestHandler({
			complete: p => {
				donePayload = p;
			},
			notify: () => {},
			fetchFn: async url => {
				upstreamCalls++;
				if (url.includes("anthropic")) return { status: 200, headers: {}, body: JSON.stringify({ content: [{ type: "text", text: "正文内容\n@@@\n更短\n更正式\n加要点" }] }) };
				return { status: 200, headers: {}, body: JSON.stringify({ choices: [{ message: { content: "好的" } }] }) };
			},
		});

		// 1. 语音切换默认预设
		await handler({
			url: "https://prod-yabuli.qianwen.com/v1/sessions/responses",
			headers: { "User-Agent": "Siri/1.0" },
			body: JSON.stringify({ input: [{ type: "message", message: { role: "user", content: "问千问 切换默认 极速日常" } }] }),
		});
		assert.equal(upstreamCalls, 0);
		assert.equal(loadActive().activeProfileId, "fast");
		assert.match(donePayload.response.body, /极速日常/);

		// 2. 写作工具（compose）输出 body + 3 refinements，无角标，且日志含 fallbackUsed / statusCode
		patchActive({ activeProfileId: "main" }, "web");
		await handler({
			url: "https://prod-yabuli.qianwen.com/v1/sessions/responses",
			headers: { "User-Agent": "WritingTools/1.0" },
			body: JSON.stringify({
				configuration: { response_configuration_group_id: "compose_none" },
				response_format: { json_schema: { content_property: "body" } },
				input: [{ type: "message", message: { role: "user", content: "写一段通知" } }],
			}),
		});
		assert.match(donePayload.response.body, /\\"body\\"/);
		assert.match(donePayload.response.body, /\\"refinements\\"/);
		assert.equal(donePayload.response.body.includes("via "), false);
		assert.equal(loadState().last.statusCode, 200);
		assert.equal(loadState().last.fallbackUsed, false);
		assert.deepEqual(splitCompose("A\n@@@\n1. 短点\n2. 礼貌点").refinements.length, 3);

		// 2b. 触发词 + 降级日志记录 triggerMatched / fallbackUsed / statusCode
		let fbDone;
		const fbHandler = createRequestHandler({
			complete: p => { fbDone = p; },
			notify: () => {},
			fetchFn: async url => {
				if (url.includes("deepseek")) return { status: 429, headers: {}, body: '{"error":"limit"}' };
				return { status: 200, headers: {}, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: "来自降级 Gemini" }] } }] }) };
			},
		});
		await fbHandler({
			url: "https://prod-yabuli.qianwen.com/v1/sessions/responses",
			headers: { "User-Agent": "Siri/1.0" },
			body: JSON.stringify({ input: [{ type: "message", message: { role: "user", content: "ds: 你好" } }] }),
		});
		assert.match(fbDone.response.body, /来自降级 Gemini/);
		assert.equal(loadState().last.fallbackUsed, true);
		assert.equal(loadState().last.statusCode, 200);
		assert.equal(loadState().last.triggerMatched, "ds");

		// 3. 会话粘性读写
		saveSessionTurn("sess_1", [{ role: "user", parts: [{ type: "text", text: "q1" }] }], { providerId: "claude", modelId: "claude-sonnet-5-5", slot: "chat" }, 1000);
		assert.equal(getSession("sess_1", 2000).pinnedTarget.providerId, "claude");
		assert.equal(getSession("sess_1", 20 * 60 * 1000), null); // 15min 过期
		clearSessions();
		assert.equal(getSession("sess_1", 2000), null);

		// 4. 生图 + publishImage + readImageChunks（1x1 PNG）
		const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		const reqImg = buildImageRequest({ provider: s.providers.gemini, modelId: "gemini-nano-banana-3" }, "a cat");
		assert.match(reqImg.url, /gemini-nano-banana-3:generateContent$/);
		const imgBytes = await generateImage({ provider: s.providers.gemini, modelId: "gemini-nano-banana-3" }, "a cat", {
			fetchFn: async () => ({ status: 200, headers: {}, body: JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: png1x1 } }] } }] }) }),
		});
		const pub = publishImage(imgBytes);
		assert.equal(pub.mime, "image/png");
		assert.equal(pub.width, 1);
		assert.equal(pub.height, 1);
		assert.equal(readImageChunks(pub.id).b64, png1x1);
		recordRequest({ ok: true, kind: "text", feature: "chat", ms: 100, chars: 2 }, s);
		assert.ok(loadState().ok >= 1);
	});
});
