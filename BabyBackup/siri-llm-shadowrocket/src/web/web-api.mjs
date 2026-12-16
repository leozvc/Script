import { apiMetaAllowed, headerOf } from "./web-auth.mjs";

/**
 * 控制台 JSON API（SiriLLM.web 入口，匹配 /siri-llm/api/.*）。
 * 一律 POST、零 CORS、OPTIONS 403；P0-1 改地址/鉴权禁回填旧 Key；P0-2 含密钥导出须验 PIN；P1-1 test-image 仅返 URL。
 */

export const SLOTS = ["chat", "vision", "compose", "webSearch", "image"];
export const TOGGLES = ["chat", "compose", "vision", "account"];
const SHORTCUT_ACTIONS = new Set(["shortcut/status", "shortcut/switch", "shortcut/toggle"]);
const WAIT = { models: 15000, test: 30000, image: 45000, balance: 8000 };
const MAX_FAV = 30;
const SENSITIVE_HDR = /authorization|api-key|x-api-key|x-goog-api-key|cookie|token|secret/i;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const MODEL_ID = /^[\w.:/@+-]{1,120}$/;
const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";

export class ApiError extends Error {
	constructor(code, message, status = 400) {
		super(message);
		this.code = code;
		this.status = status;
	}
}
const bad = m => new ApiError("VALIDATION_ERROR", m);
const miss = m => new ApiError("NOT_FOUND", m, 404);
const json = (status, data) => {
	const body = JSON.stringify(data);
	return { body, response: { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Siri-Web": "1" }, body } };
};
const isObj = v => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function originOf(url) {
	const m = /^(https?):\/\/([^/?#\s]+)/i.exec(String(url ?? "").trim());
	if (!m) return "";
	const sc = m[1].toLowerCase();
	let h = m[2].toLowerCase().replace(/^[^@]*@/, "");
	if ((sc === "https" && h.endsWith(":443")) || (sc === "http" && h.endsWith(":80"))) h = h.replace(/:\d+$/, "");
	return `${sc}://${h}`;
}

export function isPrivateOrigin(origin) {
	const h = origin.replace(/^https?:\/\//, "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
	if (h === "localhost" || h.endsWith(".local") || h === "::1" || /^f[cd][0-9a-f]{2}:/i.test(h)) return true;
	const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
	if (!ip) return false;
	const [a, b] = [+ip[1], +ip[2]];
	return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export const keyScopeChanged = (prev, next) => originOf(prev?.baseURL) !== originOf(next?.baseURL) || (prev?.authType ?? "") !== (next?.authType ?? "");

function assertTransport(p) {
	const o = originOf(p.baseURL);
	if (!o) throw bad("地址须以 http(s):// 开头");
	if ((p.authType ?? "bearer") !== "none" && o.startsWith("http://") && !isPrivateOrigin(o)) throw bad("公网禁止明文 http 传密钥");
}

const cleanKey = v => (typeof v === "string" ? v.trim().replace(/^Bearer\s+/i, "") : "");
const P_FIELDS = ["name", "presetId", "protocol", "baseURL", "authType", "siteUrl", "userAgent", "extraHeaders", "extraBody", "enabled", "models", "apiVersion"];
function pickProvider(raw) {
	if (!isObj(raw)) throw bad("厂商格式错");
	const out = {};
	for (const f of P_FIELDS) if (raw[f] !== undefined) out[f] = raw[f];
	if (out.name !== undefined && (typeof out.name !== "string" || !out.name.trim() || out.name.length > 40)) throw bad("名称须 1-40 字");
	for (const f of ["extraHeaders", "extraBody"]) if (out[f] !== undefined && !isObj(out[f])) throw bad(`${f} 须为对象`);
	if (out.models !== undefined && (!Array.isArray(out.models) || out.models.length > MAX_FAV)) throw bad(`最多收藏 ${MAX_FAV} 个模型`);
	return out;
}

export function stripSecrets(settings) {
	const copy = JSON.parse(JSON.stringify(settings ?? {}));
	for (const p of Object.values(copy.providers ?? {})) {
		if (!isObj(p)) continue;
		delete p.apiKey;
		if (isObj(p.extraHeaders)) for (const k of Object.keys(p.extraHeaders)) if (SENSITIVE_HDR.test(k)) delete p.extraHeaders[k];
	}
	return copy;
}

function classifyModels(ids) {
	const out = { chat: [], vision: [], image: [], other: [] };
	for (const raw of ids.slice(0, 800)) {
		const id = String(raw).slice(0, 120);
		if (/embed|whisper|tts|rerank|moderation|audio|transcri|speech|video|sora|veo/i.test(id)) out.other.push(id);
		else if (/image|dall-e|imagen|flux|stable-diffusion|sdxl|banana|seedream|kolors/i.test(id)) out.image.push(id);
		else {
			out.chat.push(id);
			if (/vision|vl\b|-vl|4o|4\.1|gpt-5|gemini|claude|omni|pixtral|llava|grok-4|qvq/i.test(id)) out.vision.push(id);
		}
	}
	return out;
}

export function createWebApi(deps) {
	const { auth, config, state, sessions, llm, image, router, keys } = deps;
	const now = deps.now ?? (() => Date.now());
	const scrub = (text, s) => {
		const str = String(text ?? "");
		try {
			if (config.redactSecrets) return config.redactSecrets(str, s ?? config.loadSettings());
		} catch {}
		return str.replace(/(Bearer\s+)\S+/gi, "$1[REDACTED]").replace(/sk-[\w-]{10,}/g, "[REDACTED]").replace(/AIza[\w-]{10,}/g, "[REDACTED]").replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]");
	};
	const redact = (t, s) => scrub(String(t ?? "").slice(0, 400), s);
	const pub = s => (config.toPublicSettings ? config.toPublicSettings(s) : stripSecrets(s));
	const save = next => {
		const r = config.saveSettings(next);
		if (!r?.ok) throw new ApiError(r?.status === 413 ? "TOO_LARGE" : "VALIDATION_ERROR", (r?.errors ?? []).map(i => i.error).filter(Boolean).join("\n") || "保存失败", r?.status === 413 ? 413 : 400);
		return r.settings;
	};
	const pOf = (s, id) => {
		const p = typeof id === "string" ? s.providers?.[id] : undefined;
		if (!isObj(p)) throw miss("无此厂商");
		return p;
	};
	const assertTarget = (s, pid, mid) => {
		const p = pOf(s, pid);
		if (p.enabled === false) throw bad("厂商已停用");
		if (typeof mid !== "string" || !Array.isArray(p.models) || !p.models.some(m => m?.id === mid)) throw miss("模型未收藏");
		return p;
	};
	const assertSlot = slot => {
		if (!SLOTS.includes(slot)) throw bad("无效槽位");
	};
	function draftProvider(s, { providerId, draft }) {
		const prev = providerId ? s.providers?.[providerId] : undefined;
		if (providerId && !isObj(prev)) throw miss("无此厂商");
		if (!prev && !isObj(draft)) throw bad("缺少参数");
		const fields = draft === undefined ? {} : pickProvider(draft);
		const newKey = cleanKey(draft?.apiKey);
		const merged = { ...(prev ?? {}), ...fields };
		if (prev?.apiKey && !newKey && keyScopeChanged(prev, merged)) throw bad("修改地址或鉴权方式后须重填密钥");
		if (config.validateOriginAuthKeyGuard) {
			const g = config.validateOriginAuthKeyGuard(prev, { ...merged, apiKey: newKey || undefined });
			if (!g?.ok) throw bad(g?.error ?? "密钥校验失败");
			merged.apiKey = g.apiKey ?? "";
		} else merged.apiKey = newKey || (prev && !keyScopeChanged(prev, merged) ? (prev.apiKey ?? "") : "");
		assertTransport(merged);
		merged.id = merged.id ?? providerId ?? "draft";
		return merged;
	}
	const firstModel = (p, mid) => {
		const id = typeof mid === "string" && mid ? mid : p.models?.[0]?.id;
		if (!id || !MODEL_ID.test(id)) throw bad("缺少模型");
		return id;
	};
	function describeActive(s, a) {
		const summary = state.getSafeSummary(s, a, now());
		const chat = summary?.slots?.chat;
		const nm = summary?.activeProfile?.name ?? a?.activeProfileId ?? "";
		return { summary, text: [nm + (summary?.tuned ? "(微调)" : ""), chat ? `${chat.providerName ?? chat.providerId}·${chat.alias || chat.modelId}` : "未配"].filter(Boolean).join("·") };
	}
	const patchActive = (patch, by) => {
		config.patchActive(patch, by);
		return config.loadActive();
	};
	function statsOf(st) {
		const h = Array.isArray(st.history) ? st.history : [];
		const ok = st.ok ?? h.filter(e => e.ok).length;
		const fail = st.fail ?? h.filter(e => e.ok === false && !e.pass).length;
		const timed = h.filter(e => e.ok && typeof (e.latencyMs ?? e.ms) === "number");
		const total = ok + fail;
		return { ok, fail, passed: st.passed ?? h.filter(e => e.pass).length, fallback: h.filter(e => e.fallbackUsed).length, total, rate: total ? Math.round((ok / total) * 100) : null, avgMs: timed.length ? Math.round(timed.reduce((a, e) => a + (e.latencyMs ?? e.ms), 0) / timed.length) : null };
	}
	function storageUsage() {
		const sz = k => {
			try {
				const v = deps.storage.getItem(k, null);
				return v == null ? 0 : (typeof v === "string" ? v : JSON.stringify(v)).length;
			} catch {
				return 0;
			}
		};
		const im = Array.isArray(state.loadState().images) ? state.loadState().images : [];
		return { settings: sz(keys.SETTINGS), active: sz(keys.ACTIVE), state: sz(keys.STATE), sessions: sz(keys.SESSIONS), auth: sz(keys.AUTH), images: im.length, imageChunks: im.reduce((a, i) => a + (i?.n ?? i?.chunks ?? 1), 0) };
	}

	const ACTIONS = {
		"auth/unlock": ({ pin }) => {
			const c = auth.verifyPin(pin);
			if (!c.ok) throw new ApiError(c.code, c.code === "PIN_LOCKED" ? `PIN 已锁定 ${c.retryAfter}s` : "PIN 不对", c.code === "PIN_LOCKED" ? 429 : 403);
			auth.clearUnlock();
			return { token: auth.issueSession() };
		},
		"auth/session": ({ action, pin, newPin }) => {
			if (action === "logout") auth.revokeSession();
			else if (action === "set-pin" || action === "clear-pin") {
				const r = action === "set-pin" ? auth.setPin(newPin, pin) : auth.clearPin(pin);
				if (!r.ok) throw new ApiError(r.code ?? "VALIDATION_ERROR", r.error ?? "失败", r.code === "PIN_LOCKED" ? 429 : 400);
			} else throw bad("无效 action");
			return { pinEnabled: auth.pinEnabled() };
		},
		bootstrap: () => {
			config.migrateV1ToV2IfNeeded?.(true);
			const s = config.loadSettings(), a = config.loadActive(), st = state.loadState();
			return { version: deps.version ?? "", platform: deps.platform ?? "Shadowrocket", settings: pub(s), active: a, summary: describeActive(s, a), templates: config.PROVIDER_TEMPLATES ?? [], stats: statsOf(st), recentLogs: (st.history ?? []).slice(0, 10), storageUsage: storageUsage(), shortcut: auth.shortcutStatus(), pinEnabled: auth.pinEnabled(), limits: { timeoutMin: 10, timeoutMax: 80, timeoutDefault: 45, favorites: MAX_FAV, requestMaxBytes: 2097152 } };
		},
		"active/profile": ({ profileId }) => {
			const s = config.loadSettings();
			if (typeof profileId !== "string" || !isObj(s.profiles?.[profileId])) throw miss("无此预设");
			const a = patchActive({ activeProfileId: profileId, overrides: {} }, "web");
			return { active: a, summary: describeActive(s, a) };
		},
		"active/slot": ({ slot, providerId, modelId, clear }) => {
			assertSlot(slot);
			const s = config.loadSettings(), ov = { ...(config.loadActive()?.overrides ?? {}) }, warnings = [];
			if (clear === true) delete ov[slot];
			else {
				const p = assertTarget(s, providerId, modelId), caps = p.models.find(m => m.id === modelId)?.capabilities ?? {};
				if (slot === "vision" && caps.vision === false) warnings.push("该模型不支持识图");
				if (slot === "image" && caps.imageGen === false) warnings.push("该模型不支持生图");
				ov[slot] = { providerId, modelId };
			}
			const a = patchActive({ overrides: ov }, "web");
			return { active: a, summary: describeActive(s, a), warnings };
		},
		"active/toggles": ({ toggles }) => {
			if (!isObj(toggles)) throw bad("toggles 格式错");
			const next = { ...(config.loadActive()?.toggles ?? {}) };
			for (const [k, v] of Object.entries(toggles)) {
				if (!TOGGLES.includes(k) || typeof v !== "boolean") throw bad("无效开关");
				next[k] = v;
			}
			return { active: patchActive({ toggles: next }, "web") };
		},
		"active/favorite": ({ providerId, modelId, favorite }) => {
			const s = config.loadSettings(), p = pOf(s, providerId);
			if (typeof modelId !== "string" || !MODEL_ID.test(modelId)) throw bad("模型 ID 错");
			const models = (Array.isArray(p.models) ? p.models : []).filter(m => m?.id !== modelId);
			if (favorite !== false) {
				const old = p.models?.find(m => m?.id === modelId);
				if (!old && models.length >= MAX_FAV) throw bad(`最多收藏 ${MAX_FAV} 个`);
				models.push(old ?? { id: modelId, label: modelId, capabilities: {}, params: {} });
			}
			const saved = save({ ...s, providers: { ...s.providers, [providerId]: { ...p, models } } });
			return { models: pub(saved).providers?.[providerId]?.models ?? models };
		},
		"providers/upsert": ({ provider: raw }) => {
			const s = config.loadSettings(), f = pickProvider(raw);
			let id = raw?.id;
			if (id !== undefined && (typeof id !== "string" || !ID.test(id))) throw bad("ID 格式错");
			const prev = id ? s.providers?.[id] : undefined;
			if (!prev && (!f.name || !f.protocol || !f.baseURL)) throw bad("缺名称/协议/地址");
			if (!id) id = `p_${auth.rand(4)}`;
			const newKey = cleanKey(raw.apiKey), next = { ...(prev ?? {}), ...f, id };
			delete next.apiKey;
			if (prev?.apiKey && !newKey && raw.clearApiKey !== true && keyScopeChanged(prev, next)) throw bad("修改地址或鉴权方式后须重填密钥");
			if (newKey) next.apiKey = newKey;
			else if (raw.clearApiKey === true) next.clearApiKey = true;
			assertTransport(next);
			const view = pub(save({ ...s, providers: { ...s.providers, [id]: next } }));
			return { provider: view.providers?.[id], providers: view.providers };
		},
		"providers/delete": ({ providerId }) => {
			const s = config.loadSettings();
			pOf(s, providerId);
			const providers = { ...s.providers };
			delete providers[providerId];
			const reassigned = [], profiles = {};
			for (const [pid, prof] of Object.entries(s.profiles ?? {})) {
				const slots = { ...(prof.slots ?? {}) };
				for (const sl of SLOTS) {
					const b = slots[sl];
					if (!isObj(b)) continue;
					if (b.providerId === providerId) {
						slots[sl] = null;
						reassigned.push(`${prof.name ?? pid}/${sl}`);
					} else if (Array.isArray(b.fallback)) slots[sl] = { ...b, fallback: b.fallback.filter(i => i?.providerId !== providerId) };
				}
				profiles[pid] = { ...prof, slots };
			}
			save({ ...s, providers, profiles });
			const ov = { ...(config.loadActive()?.overrides ?? {}) };
			let touched = false;
			for (const sl of Object.keys(ov))
				if (ov[sl]?.providerId === providerId) {
					delete ov[sl];
					touched = true;
				}
			if (touched) patchActive({ overrides: ov }, "web");
			return { deletedId: providerId, reassigned };
		},
		"providers/models": async body => {
			const s = config.loadSettings(), p = draftProvider(s, body);
			try {
				const ids = await llm.listModels(p, { timeoutMs: WAIT.models });
				return { ...classifyModels(Array.isArray(ids) ? ids : []), fetchedAt: now() };
			} catch (e) {
				throw new ApiError("UPSTREAM_ERROR", `拉取失败：${redact(e?.message ?? e, s)}`, 502);
			}
		},
		"providers/test": async body => {
			const s = config.loadSettings(), p = draftProvider(s, body), mid = firstModel(p, body.modelId);
			const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 500) : "";
			const r = await llm.testModel(p, mid, { timeoutMs: WAIT.test, ...(prompt && { prompt }) });
			return { ok: r?.ok === true, statusCode: r?.status ?? null, latencyMs: r?.ms ?? null, resolvedModel: r?.model ?? mid, reply: String(r?.text ?? "").slice(0, 500), ...(r?.ok ? {} : { error: redact(r?.error ?? "测试失败", s) }) };
		},
		"providers/test-image": async body => {
			const s = config.loadSettings(), p = draftProvider(s, body), mid = firstModel(p, body.modelId);
			const prompt = (typeof body.prompt === "string" ? body.prompt.trim().slice(0, 500) : "") || DRAW_PROMPT, t0 = now();
			try {
				const info = image.publishImage(await image.generateImage({ provider: p, modelId: mid }, prompt, { timeoutMs: WAIT.image }));
				return { ok: true, latencyMs: now() - t0, url: info.url, mime: info.mime, width: info.width, height: info.height, sizeBytes: info.sizeBytes, chunks: info.chunks };
			} catch (e) {
				return { ok: false, latencyMs: now() - t0, error: redact(e?.message ?? e, s) };
			}
		},
		"providers/balance": async ({ providerId }) => {
			const p = pOf(config.loadSettings(), providerId);
			let text = null;
			try {
				text = llm.fetchBalance ? await llm.fetchBalance(p, { timeoutMs: WAIT.balance, force: true }) : null;
			} catch {}
			return { supported: text != null, balanceText: text ?? null, updatedAt: now() };
		},
		"profiles/upsert": ({ profile, fromActiveOverrides, name }) => {
			const s = config.loadSettings(), a = config.loadActive() ?? {};
			let id, next;
			if (fromActiveOverrides === true) {
				if (typeof name !== "string" || !name.trim() || name.length > 24) throw bad("名称须 1-24 字");
				const slots = { ...(s.profiles?.[a.activeProfileId]?.slots ?? {}) };
				for (const [sl, t] of Object.entries(a.overrides ?? {})) if (SLOTS.includes(sl) && isObj(t)) slots[sl] = { fallback: [], ...(isObj(slots[sl]) ? slots[sl] : {}), providerId: t.providerId, modelId: t.modelId };
				id = `u_${auth.rand(4)}`;
				next = { id, name: name.trim(), builtin: false, slots };
			} else {
				if (!isObj(profile)) throw bad("预设格式错");
				id = profile.id ?? `u_${auth.rand(4)}`;
				if (typeof id !== "string" || !ID.test(id) || typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 24) throw bad("预设 ID 或名称错");
				next = { ...(s.profiles?.[id] ?? {}), id, name: profile.name.trim(), slots: isObj(profile.slots) ? profile.slots : {} };
			}
			for (const sl of Object.keys(next.slots)) {
				assertSlot(sl);
				const b = next.slots[sl];
				if (b === null) continue;
				if (!isObj(b)) throw bad("槽位格式错");
				assertTarget(s, b.providerId, b.modelId);
				const fb = Array.isArray(b.fallback) ? b.fallback : [];
				if (fb.length > 2) throw bad("最多 2 个备选");
				for (const i of fb) assertTarget(s, i?.providerId, i?.modelId);
			}
			const saved = save({ ...s, profiles: { ...s.profiles, [id]: next } });
			if (fromActiveOverrides === true) patchActive({ activeProfileId: id, overrides: {} }, "web");
			return { profile: saved.profiles?.[id] ?? next, profiles: saved.profiles };
		},
		"profiles/delete": ({ profileId }) => {
			const s = config.loadSettings();
			if (typeof profileId !== "string" || !isObj(s.profiles?.[profileId])) throw miss("无此预设");
			const profiles = { ...s.profiles };
			delete profiles[profileId];
			const rest = Object.keys(profiles);
			if (!rest.length) throw bad("至少留 1 个预设");
			const def = s.defaultProfileId === profileId ? rest[0] : s.defaultProfileId;
			const saved = save({ ...s, profiles, defaultProfileId: def });
			if (config.loadActive()?.activeProfileId === profileId) patchActive({ activeProfileId: def, overrides: {} }, "web");
			return { deletedId: profileId, profiles: saved.profiles };
		},
		"settings/patch": body => {
			const s = config.loadSettings(), next = { ...s };
			for (const sec of ["toggles", "prompts", "global"]) {
				if (body[sec] === undefined) continue;
				if (!isObj(body[sec])) throw bad(`${sec} 须为对象`);
				next[sec] = { ...(s[sec] ?? {}), ...body[sec] };
			}
			if (body.prompts) for (const v of Object.values(body.prompts)) if (typeof v !== "string" || v.length > 8000) throw bad("提示词超 8000 字");
			if (body.global?.timeoutSec !== undefined && (!Number.isInteger(body.global.timeoutSec) || body.global.timeoutSec < 10 || body.global.timeoutSec > 80)) throw bad("超时须 10-80s");
			if (body.routing !== undefined) {
				if (!isObj(body.routing)) throw bad("routing 须为对象");
				const rt = { ...(s.routing ?? {}) };
				for (const [k, v] of Object.entries(body.routing)) rt[k] = isObj(v) && isObj(rt[k]) ? { ...rt[k], ...v } : v;
				next.routing = rt;
			}
			if (body.defaultProfileId !== undefined) {
				if (!isObj(s.profiles?.[body.defaultProfileId])) throw miss("无此预设");
				next.defaultProfileId = body.defaultProfileId;
			}
			return { settings: pub(save(next)) };
		},
		"routing/preview": ({ text, feature = "chat" }) => {
			if (!router?.parseInlineOverride) throw miss("无解析器");
			if (!["chat", "compose", "vision"].includes(feature)) throw bad("无效 feature");
			return { result: router.parseInlineOverride(String(text ?? "").slice(0, 500), feature, config.loadSettings()) ?? null };
		},
		"diagnostics/logs": ({ feature, onlyFailed, onlyFallback, limit = 30 }) => {
			const st = state.loadState();
			let logs = Array.isArray(st.history) ? st.history : [];
			if (feature) logs = logs.filter(e => (feature === "image" ? e.kind === "image" || e.slot === "image" : (e.feature ?? "chat") === feature));
			if (onlyFailed) logs = logs.filter(e => e.ok === false && !e.pass);
			if (onlyFallback) logs = logs.filter(e => e.fallbackUsed);
			return { stats: statsOf(st), logs: logs.slice(0, Math.max(1, Math.min(30, Number(limit) || 30))) };
		},
		"diagnostics/report": ({ recent = 10 }) => {
			const s = config.loadSettings(), a = config.loadActive(), st = state.loadState(), { summary } = describeActive(s, a), stats = statsOf(st);
			const lines = [
				`# Siri LLM Report (${deps.version || "dev"} / ${deps.platform ?? "Shadowrocket"})`,
				`time: ${new Date(now()).toISOString()}`,
				`active: ${summary?.activeProfile?.name ?? a?.activeProfileId ?? "-"}${summary?.tuned ? " (tuned)" : ""}`,
				...SLOTS.map(sl => `slot.${sl}: ${summary?.slots?.[sl] ? `${summary.slots[sl].providerId}/${summary.slots[sl].modelId}` : "-"}`),
				...Object.values(s.providers ?? {}).map(p => `provider.${p.id}: ${p.protocol} ${originOf(p.baseURL)} auth=${p.authType} key=${p.apiKey ? "yes" : "no"} models=${p.models?.length ?? 0}`),
				`stats: ok=${stats.ok} fail=${stats.fail} pass=${stats.passed} fb=${stats.fallback} avgMs=${stats.avgMs ?? "-"}`,
				...(st.history ?? []).slice(0, Math.min(30, Number(recent) || 10)).map(e => `log: ${e.feature ?? "chat"} ${e.pass ? "pass" : e.ok ? "ok" : "err"} ${e.providerId ?? "-"}/${e.modelId ?? e.model ?? "-"} http=${e.statusCode ?? "-"} ${e.latencyMs ?? e.ms ?? "-"}ms ${e.error ?? ""}`),
				`storage: ${JSON.stringify(storageUsage())}`,
			];
			return { markdown: scrub(lines.join("\n"), s), sanitized: true };
		},
		"diagnostics/clear": ({ scope }) => {
			if (scope === "stats") state.clearLogs();
			else if (scope === "sessions") sessions.clearSessions();
			else if (scope === "images") state.clearImages();
			else if (scope === "v1-backup") deps.storage.removeItem(keys.V1_BACKUP);
			else throw bad("无效 scope");
			return { cleared: scope, storageUsage: storageUsage() };
		},
		"config/export": ({ includeSecrets, pin }) => {
			const s = config.loadSettings();
			if (includeSecrets === true) {
				if (!auth.pinEnabled()) throw new ApiError("PIN_REQUIRED", "需先设 PIN", 403);
				const c = auth.verifyPin(pin);
				if (!c.ok) throw new ApiError(c.code, c.code === "PIN_LOCKED" ? `PIN 已锁定 ${c.retryAfter}s` : "PIN 不对", c.code === "PIN_LOCKED" ? 429 : 403);
			}
			return { schemaVersion: 2, includesSecrets: includeSecrets === true, exportedAt: now(), payload: includeSecrets === true ? s : stripSecrets(s) };
		},
		"config/import": ({ payload, dryRun = true, keepExistingSecrets = true }) => {
			let inc = isObj(payload) && isObj(payload.payload) && "includesSecrets" in payload ? payload.payload : payload;
			if (!isObj(inc)) throw bad("非 JSON 对象");
			let migratedFrom;
			if (inc.schemaVersion === undefined && Object.values(inc).every(v => typeof v === "string")) {
				if (!config.migrateV1ToV2) throw bad("不支持 v1");
				const m = config.migrateV1ToV2(inc);
				inc = isObj(m?.settings) ? m.settings : m;
				migratedFrom = 1;
			}
			if (inc.schemaVersion !== 2 || !isObj(inc.providers) || !isObj(inc.profiles)) throw bad("无效 v2 配置");
			const cur = config.loadSettings(), providers = {};
			for (const [id, raw] of Object.entries(inc.providers)) {
				if (!ID.test(id) || !isObj(raw)) throw bad("厂商格式错");
				const p = { ...raw, id };
				delete p.clearApiKey;
				const prev = cur.providers?.[id], key = cleanKey(raw.apiKey);
				if (key) p.apiKey = key;
				else {
					delete p.apiKey;
					if (prev?.apiKey && (!keepExistingSecrets || keyScopeChanged(prev, p))) p.clearApiKey = true;
					else if (prev?.apiKey) p.apiKey = prev.apiKey;
				}
				assertTransport(p);
				providers[id] = p;
			}
			const next = { ...inc, providers }, ids = o => Object.keys(o ?? {});
			const diff = {
				addProviders: ids(providers).filter(i => !cur.providers?.[i]),
				updateProviders: ids(providers).filter(i => cur.providers?.[i]),
				removeProviders: ids(cur.providers).filter(i => !providers[i]),
				addProfiles: ids(next.profiles).filter(i => !cur.profiles?.[i]),
				updateProfiles: ids(next.profiles).filter(i => cur.profiles?.[i]),
				removeProfiles: ids(cur.profiles).filter(i => !next.profiles[i]),
				keysKept: ids(providers).filter(i => providers[i].apiKey && !cleanKey(inc.providers[i].apiKey)),
			};
			if (dryRun !== false) return { valid: true, migratedFrom, diff, applied: false };
			const saved = save(next), a = config.loadActive();
			if (!saved.profiles?.[a?.activeProfileId]) patchActive({ activeProfileId: saved.defaultProfileId ?? ids(saved.profiles)[0], overrides: {} }, "web");
			return { valid: true, migratedFrom, diff, applied: true };
		},
		"config/reset": ({ keepProviders = true }) => {
			if (!config.createDefaultSettings) throw bad("不支持重置");
			const base = config.createDefaultSettings();
			if (keepProviders) base.providers = config.loadSettings().providers ?? {};
			const saved = save(base);
			patchActive({ activeProfileId: saved.defaultProfileId, overrides: {}, toggles: { ...(saved.toggles ?? {}) } }, "web");
			return { settings: pub(saved) };
		},
		"shortcut/token": ({ action, tokenHash, hint }) => {
			if (action === "register") {
				const r = auth.registerShortcut(tokenHash, hint);
				if (!r.ok) throw bad(r.error);
			} else if (action === "revoke") auth.revokeShortcut();
			else if (action !== "status") throw bad("无效 action");
			return auth.shortcutStatus();
		},
		"shortcut/status": () => {
			const s = config.loadSettings(), a = config.loadActive(), { summary, text } = describeActive(s, a);
			return { activeProfileId: a?.activeProfileId ?? null, activeSummary: text, summary, toggles: a?.toggles ?? s.toggles ?? {}, profiles: Object.values(s.profiles ?? {}).map(p => ({ id: p.id, name: p.name })) };
		},
		"shortcut/switch": ({ profileId, slot, providerId, modelId, notify: want = true }) => {
			const s = config.loadSettings();
			let a;
			if (profileId !== undefined) {
				if (typeof profileId !== "string" || !isObj(s.profiles?.[profileId])) throw miss("无此预设");
				a = patchActive({ activeProfileId: profileId, overrides: {} }, "shortcut");
			} else {
				assertSlot(slot);
				assertTarget(s, providerId, modelId);
				a = patchActive({ overrides: { ...(config.loadActive()?.overrides ?? {}), [slot]: { providerId, modelId } } }, "shortcut");
			}
			const { text } = describeActive(s, a);
			let notified = false;
			if (want !== false && deps.notify) {
				try {
					deps.notify("Siri 大模型", `已切至 ${text}`, "");
					notified = true;
				} catch {}
			}
			return { activeSummary: text, notified };
		},
		"shortcut/toggle": ({ feature, enabled, notify: want = true }) => {
			const s = config.loadSettings(), cur = { ...(s.toggles ?? {}), ...(config.loadActive()?.toggles ?? {}) };
			const on = k => cur[k] !== false, next = { ...cur };
			if (feature === "all") {
				const v = typeof enabled === "boolean" ? enabled : !TOGGLES.some(on);
				for (const k of TOGGLES) next[k] = v;
			} else if (TOGGLES.includes(feature)) next[feature] = typeof enabled === "boolean" ? enabled : !on(feature);
			else throw bad("无效 feature");
			const a = patchActive({ toggles: next }, "shortcut");
			let notified = false;
			if (want !== false && deps.notify) {
				try {
					const off = TOGGLES.filter(k => next[k] === false).length;
					deps.notify("Siri 大模型", off === 0 ? "已恢复全部接管" : off === TOGGLES.length ? "已暂停接管" : `已关 ${off} 项接管`, "");
					notified = true;
				} catch {}
			}
			return { toggles: a?.toggles ?? next, notified };
		},
	};

	const actionOf = url => {
		const a = /^https:\/\/[^/?#]+\/siri-llm\/api\/([^?#]*)/.exec(String(url ?? ""))?.[1] ?? "";
		return /^_?[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(a) ? a : "";
	};

	function handle(request) {
		const headers = request?.headers ?? {}, method = String(request?.method ?? "GET").toUpperCase();
		const fail = (status, code, error) => json(status, { ok: false, code, error });
		const action = actionOf(request?.url);
		if (method === "OPTIONS") return fail(403, "FORBIDDEN", "禁止跨域");
		const isGetProbe = method === "GET" && action === "_probe/p4";
		if (method !== "POST" && !isGetProbe) return fail(405, "METHOD_NOT_ALLOWED", "只支持 POST");
		if (!apiMetaAllowed(headers)) return fail(403, "FORBIDDEN", "禁止跨站调用");
		const kind = SHORTCUT_ACTIONS.has(action) ? "shortcut" : action === "auth/unlock" ? "unlock" : "session";
		if (kind === "shortcut" && !auth.checkShortcut(headerOf(headers, "x-shortcut-token"))) return fail(401, "AUTH_REQUIRED", "快捷指令令牌无效");
		if (kind === "unlock" && !auth.checkUnlock(headerOf(headers, "x-siri-unlock"))) return fail(401, "AUTH_EXPIRED", "解锁已过期");
		if (kind === "session" && !auth.checkSession(headerOf(headers, "x-siri-token"))) return fail(401, "AUTH_EXPIRED", "会话已过期");
		if (action.startsWith("_probe/")) {
			const h = tag => ({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Siri-Web": tag });
			if (action === "_probe/p1") { const b = '{"ok":true,"p":"p1-topbody"}'; return { body: b, response: { status: 200, headers: h("p1"), body: b } }; }
			if (action === "_probe/p2") return { status: 200, headers: h("p2"), body: '{"ok":true,"p":"p2-flat"}' };
			if (action === "_probe/p3") { const b = '{"ok":true,"p":"p3-u8"}'; return { response: { status: 200, headers: h("p3"), body: new Uint8Array(Array.from(b, c => c.charCodeAt(0))) } }; }
			if (action === "_probe/p4") return { response: { status: 200, headers: h("p4"), body: '{"ok":true,"p":"p4-get"}' } };
			if (action === "_probe/p5") return { response: { status: 200, headers: h("p5"), body: '{"ok":true,"p":"p5-empty"}' } };
		}
		const handler = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : undefined;
		if (!handler) return fail(404, "NOT_FOUND", "无此操作");
		let body = {};
		const raw = request?.body;
		if (isObj(raw)) body = raw;
		else if (typeof raw === "string" && raw.trim()) {
			try {
				body = JSON.parse(raw);
			} catch {
				return fail(400, "VALIDATION_ERROR", "非 JSON");
			}
			if (!isObj(body)) return fail(400, "VALIDATION_ERROR", "格式错");
		}
		if (kind !== "shortcut" && body._e) auth.mixEntropy(body._e);
		const onErr = e => {
			if (e instanceof ApiError) return fail(e.status, e.code, e.message);
			deps.log?.error?.(`api ${action}: ${redact(e?.message ?? e)}`);
			return fail(500, "INTERNAL", redact(e?.message ?? e));
		};
		try {
			const res = handler(body);
			if (res && typeof res.then === "function") return res.then(d => json(200, { ok: true, data: d, ts: now() }), onErr);
			return json(200, { ok: true, data: res, ts: now() });
		} catch (e) {
			return onErr(e);
		}
	}

	return { handle, actions: Object.keys(ACTIONS) };
}
