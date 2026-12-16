import { getItem, setItem } from "../runtime/storage.mjs";
import { utf8ByteLength as bytes } from "./bytes.mjs";
import { KEYS } from "./constants.mjs";
import { AUTH_TYPES, cleanKey } from "./providers/auth.mjs";
import { PRESETS, PROTOCOLS, presetHas } from "./providers/presets.mjs";

/** 权威配置（SiriLLMSettings v2）与高频切换小键（SiriLLMActive）读写与校验。 */

export const PROVIDER_TEMPLATES = PRESETS;
export const SLOTS = ["chat", "vision", "compose", "webSearch", "image"];
export const FEATURES = ["chat", "compose", "vision", "account"];
export const REASONING_MODES = ["inherit", "off", "low", "medium", "high"];
export const CONFIG_LIMITS = { settingsBytes: 61440, activeBytes: 2048, providers: 24, models: 30, profiles: 12, fallback: 2, prompt: 8000, extraBody: 4096, extraHeaders: 16, timeoutMin: 10, timeoutMax: 80, timeoutDefault: 45 };

export const DEFAULT_PROFILES = [
	{ id: "fast-daily", name: "极速日常", params: { reasoningMode: "off", timeoutSec: 25 } },
	{ id: "deep-think", name: "深度推理", params: { reasoningMode: "medium", timeoutSec: 50 } },
	{ id: "budget-saver", name: "省钱模式", params: { maxTokens: 1024 }, noImage: true },
	{ id: "multimodal-pro", name: "全能多模态", params: {} },
];

const clone = v => JSON.parse(JSON.stringify(v));
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

export function createDefaultSettings() {
	return {
		schemaVersion: 2,
		updatedAt: 0,
		defaultProfileId: "",
		providers: {},
		profiles: {},
		routing: {
			autoRouteChatWithImageToVision: true,
			sessionPinning: true,
			inlineOverride: {
				enabled: true,
				enableNaturalInChat: true,
				enablePrefixInCompose: true,
				aliases: {},
				modeKeywords: { think: ["深度思考", "仔细想想", "think"], webSearch: ["联网搜索", "联网查", "搜一下", "search", "web"] },
			},
			fallback: { enabled: true, maxHops: 3, minAttemptSec: 8, circuitBreakerThreshold: 3, circuitBreakerCooldownSec: 120, fallbackOnAuthErrorAcrossProviders: true, fallbackOnContentPolicy: false },
		},
		toggles: { chat: true, compose: true, vision: true, account: true },
		prompts: { chat: "", compose: "", vision: "" },
		global: { timeoutSec: 45, maxTokens: null, accountText: "{profile} \u00b7 {model} \u00b7 {balance}", logLevel: "WARN", stripThinking: true, includeThinkingInDebug: false, webSearchCitationStyle: "none" },
	};
}

function fill(def, saved) {
	if (!isObj(saved)) return clone(def);
	const out = { ...saved };
	for (const [k, v] of Object.entries(def)) {
		if (isObj(v) && Object.keys(v).length) out[k] = fill(v, saved[k]);
		else if (!(k in saved)) out[k] = clone(v);
	}
	return out;
}

function normModel(m) {
	const e = typeof m === "string" ? { id: m } : { ...m };
	e.id = String(e.id ?? "").trim();
	e.capabilities = isObj(e.capabilities) ? e.capabilities : {};
	e.params = isObj(e.params) ? e.params : {};
	return e;
}

function normProvider(id, p) {
	return {
		...p,
		id,
		name: p.name || id,
		presetId: p.presetId || "custom",
		protocol: p.protocol || "openai-chat",
		baseURL: String(p.baseURL ?? "").trim(),
		authType: p.authType || "bearer",
		apiKey: cleanKey(p.apiKey),
		extraHeaders: isObj(p.extraHeaders) ? p.extraHeaders : {},
		extraBody: isObj(p.extraBody) ? p.extraBody : {},
		enabled: p.enabled !== false,
		models: (Array.isArray(p.models) ? p.models : []).map(normModel).filter(m => m.id),
	};
}

export function normalizeSettings(raw) {
	const s = fill(createDefaultSettings(), raw);
	s.schemaVersion = 2;
	const providers = {};
	for (const [id, p] of Object.entries(isObj(s.providers) ? s.providers : {})) if (isObj(p)) providers[id] = normProvider(id, p);
	s.providers = providers;
	s.profiles = isObj(s.profiles) ? s.profiles : {};
	return s;
}

/* ---------------- v1 → v2 迁移 ---------------- */

const V1_DEF = {
	grok: ["Grok", "xai", "Grok", "openai-chat", "bearer", "https://api.x.ai/v1", "https://grok.com/", "grok-4.7", "grok-imagine-image-2.0"],
	claude: ["Claude", "anthropic", "Claude", "anthropic-messages", "x-api-key", "https://api.anthropic.com/v1", "https://claude.ai/", "claude-sonnet-5-5", ""],
	openai: ["OpenAI", "openai", "OpenAI", "openai-chat", "bearer", "https://api.openai.com/v1", "https://chatgpt.com/", "gpt-6-luna", "gpt-image-2.6-flare"],
	gemini: ["Gemini", "gemini", "Gemini", "gemini-generateContent", "x-goog-api-key", "https://generativelanguage.googleapis.com/v1beta", "https://gemini.google.com/", "gemini-3.5-flash-lite", "gemini-nano-banana-3"],
	deepseek: ["DeepSeek", "deepseek", "DeepSeek", "openai-chat", "bearer", "https://api.deepseek.com/v1", "https://chat.deepseek.com/", "deepseek-flash", ""],
	relay: ["Relay", "oneapi", "Relay", "openai-chat", "bearer", "", "", "", ""],
};
const V1_ALIAS = { xai: "grok", anthropic: "claude", gpt: "openai", chatgpt: "openai", google: "gemini", custom: "relay" };
const V1_FMT = { openai: ["openai-chat", "bearer"], responses: ["openai-responses", "bearer"], anthropic: ["anthropic-messages", "anthropic-dual"], azure: ["openai-chat", "azure-api-key"] };

function relayURL(raw) {
	const u = String(raw ?? "").trim().replace(/\/+$/, "");
	return /^https?:\/\//i.test(u) ? (/^https?:\/\/[^/]+$/i.test(u) ? `${u}/v1` : u) : "";
}
function parseKv(raw) {
	const o = {};
	for (const l of String(raw ?? "").split(/\r?\n/)) {
		const i = l.indexOf(":");
		if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim();
	}
	return o;
}
function parseJsonObj(raw) {
	try {
		const v = JSON.parse(String(raw ?? ""));
		return isObj(v) ? v : {};
	} catch {
		return {};
	}
}
const v1Name = r => {
	const n = String(r ?? "").trim().toLowerCase();
	return !n || n.startsWith("custom:") ? n : (V1_ALIAS[n] ?? n);
};

export function migrateV1ToV2(v1) {
	const a = isObj(v1) ? v1 : {};
	const t = k => String(a[k] ?? "").trim();
	const s = createDefaultSettings();
	const notes = [];
	const chatName = v1Name(t("Provider")) || "grok";
	const imageName = v1Name(t("ImageProvider"));
	const refs = {};

	for (const [name, [arg, preset, label, defProto, defAuth, defUrl, defSite, defModel, defImg]] of Object.entries(V1_DEF)) {
		const key = t(`${arg}Key`);
		const url = name === "relay" ? relayURL(t("RelayURL")) : defUrl;
		if (!key && !(name === "relay" && url) && chatName !== name && imageName !== name) continue;
		const modelId = t(`${arg}Model`) || defModel;
		const id = `builtin_${name}`;
		const [protocol, authType] = name === "relay" ? (/^(anthropic|claude)$/i.test(t("RelayFormat")) ? V1_FMT.anthropic : V1_FMT.openai) : [defProto, defAuth];
		const params = {};
		if (name === "deepseek") params.extraBody = { thinking: { type: "disabled" } };
		else if (name === "grok" && /^grok-4\.[3-7]$/i.test(modelId)) params.extraBody = { reasoning_effort: "low" };
		else if (name === "openai" && /^gpt-6-luna$/i.test(modelId)) params.extraBody = { reasoning_effort: "none" };
		if (name === "grok" || name === "openai") params.maxTokensField = "max_completion_tokens";
		const models = modelId ? [{ id: modelId, capabilities: { vision: !(name === "deepseek" && /^deepseek-v4-pro/i.test(modelId)), tools: true }, params }] : [];
		const imgM = imageName === name ? t("ImageModel") || defImg : "";
		if (imgM && imgM !== modelId) models.push({ id: imgM, capabilities: { imageGen: true }, params: imgM.startsWith("gpt-image") ? { extraBody: { output_format: "jpeg" } } : {} });
		s.providers[id] = normProvider(id, { name: label, presetId: preset, protocol, baseURL: url, authType, apiKey: key, siteUrl: name === "relay" ? (/^https?:\/\/[^/]+/i.exec(url)?.[0] ?? "") : defSite, models });
		refs[name] = { providerId: id, modelId, imageModel: imgM };
	}

	const ids = [...new Set(t("CustomIds").split(",").map(x => x.trim()).filter(x => /^[a-z0-9]{3,12}$/.test(x)))].slice(0, 20);
	for (const cid of ids) {
		const f = k => t(`Custom_${cid}_${k}`);
		const [protocol, authType] = V1_FMT[f("Format")] ?? V1_FMT.openai;
		const azure = f("Format") === "azure";
		const modelId = f("Model");
		const id = `custom_${cid}`;
		const models = modelId ? [{ id: modelId, capabilities: { vision: f("Vision") !== "no", tools: true }, params: f("TokensField") ? { maxTokensField: f("TokensField") } : {} }] : [];
		const ref = `custom:${cid}`;
		const imgM = imageName === ref ? t("ImageModel") : "";
		if (imgM && imgM !== modelId) models.push({ id: imgM, capabilities: { imageGen: true }, params: {} });
		const url = azure ? f("URL") : relayURL(f("URL"));
		s.providers[id] = normProvider(id, { name: f("Name") || cid, presetId: azure ? "azure-openai" : "custom", protocol, baseURL: url, authType, apiKey: f("Key"), userAgent: f("UserAgent"), extraHeaders: parseKv(f("Headers")), extraBody: parseJsonObj(f("Body")), siteUrl: /^https?:\/\/[^/]+/i.exec(url)?.[0] ?? "", models });
		refs[ref] = { providerId: id, modelId, imageModel: imgM };
	}

	const chat = refs[chatName];
	const img = imageName ? refs[imageName] : null;
	const prof = { id: "migrated-default", name: "Default", builtin: false, slots: { chat: null, vision: null, compose: null, webSearch: null, image: null } };
	if (chat?.modelId) prof.slots.chat = { providerId: chat.providerId, modelId: chat.modelId, fallback: [] };
	if (img) prof.slots.image = { providerId: img.providerId, modelId: img.imageModel || img.modelId, fallback: [] };
	s.profiles[prof.id] = prof;
	s.defaultProfileId = prof.id;

	const toggles = { chat: t("EnableChat") !== "0", compose: t("EnableCompose") !== "0", vision: t("EnableVision") !== "0", account: t("EnableAccount") !== "0" };
	s.toggles = { ...toggles };
	s.prompts = { chat: t("SystemPrompt"), compose: t("ComposePrompt"), vision: t("VisionPrompt") };
	const to = Number.parseInt(t("Timeout"), 10);
	s.global.timeoutSec = Number.isFinite(to) ? Math.min(80, Math.max(10, to)) : 45;
	const mt = Number.parseInt(t("MaxTokens"), 10);
	s.global.maxTokens = mt > 0 ? mt : null;
	if (t("AccountText")) s.global.accountText = t("AccountText");
	if (t("LogLevel")) s.global.logLevel = t("LogLevel").toUpperCase();
	if (t("Policy")) notes.push("Policy ignored");
	return { settings: s, active: { v: 1, activeProfileId: prof.id, overrides: {}, toggles, updatedAt: 0, by: "web" }, notes };
}

const isV1 = raw => isObj(raw) && raw.schemaVersion === undefined && Object.keys(raw).length > 0;

export function loadSettings() {
	const raw = getItem(KEYS.SETTINGS, null);
	if (isV1(raw)) return migrateV1ToV2(raw).settings;
	return normalizeSettings(isObj(raw) ? raw : null);
}

export function migrateV1ToV2IfNeeded(persist = false) {
	const raw = getItem(KEYS.SETTINGS, null);
	if (!isV1(raw)) return { migrated: false, settings: loadSettings() };
	const { settings, active, notes } = migrateV1ToV2(raw);
	if (persist) {
		if (!getItem(KEYS.V1_BACKUP, null)) setItem(KEYS.V1_BACKUP, raw);
		settings.updatedAt = Date.now();
		setItem(KEYS.SETTINGS, settings);
		if (!getItem(KEYS.ACTIVE, null)) setItem(KEYS.ACTIVE, active);
	}
	return { migrated: true, settings, notes };
}

/* ---------------- 校验与保存 ---------------- */

const parseAuth = url => {
	const m = /^(https?):\/\/([^/?#]+)/i.exec(String(url ?? "").trim());
	if (!m) return null;
	const scheme = m[1].toLowerCase();
	const raw = m[2];
	const at = raw.lastIndexOf("@");
	const hostPort = (at >= 0 ? raw.slice(at + 1) : raw).toLowerCase();
	const norm = hostPort.replace(scheme === "https" ? /:443$/ : /:80$/, "");
	const host = /^(\[[^\]]+\]|[^:]+)/.exec(norm)?.[1] ?? "";
	return { scheme, host, origin: `${scheme}://${norm}`, hasUserInfo: at >= 0 };
};
const originOf = url => parseAuth(url)?.origin ?? "";
const PRIVATE_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|[^/:]+\.local)$/i;

export const isInsecureKeyURL = (url, authType) => {
	if (authType === "none") return false;
	const a = parseAuth(url);
	return !!a && (a.hasUserInfo || (a.scheme === "http" && !PRIVATE_HOST.test(a.host)));
};

export function validateOriginAuthKeyGuard(prev, draft) {
	const fresh = cleanKey(draft?.apiKey);
	if (fresh) return { ok: true, apiKey: fresh };
	if (!prev) return { ok: true, apiKey: "" };
	const changed = originOf(draft?.baseURL ?? prev.baseURL) !== originOf(prev.baseURL) || (draft?.authType ?? prev.authType) !== prev.authType;
	if (changed && prev.apiKey) return { ok: false, error: "VALIDATION_ERROR: 修改地址后需要重新填写密钥" };
	return { ok: true, apiKey: draft?.clearApiKey ? "" : prev.apiKey || "" };
}

function mergeKey(prev, next) {
	const out = { ...next };
	const fresh = cleanKey(next.apiKey);
	if (next.clearApiKey) out.apiKey = "";
	else if (fresh) out.apiKey = fresh;
	else if (prev && originOf(next.baseURL) === originOf(prev.baseURL) && next.authType === prev.authType) out.apiKey = prev.apiKey || "";
	else out.apiKey = "";
	delete out.clearApiKey;
	delete out.hasKey;
	delete out.keyHint;
	return out;
}

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const H_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const inRange = (v, lo, hi) => v == null || (typeof v === "number" && v >= lo && v <= hi);

export function validateSettings(s) {
	const L = CONFIG_LIMITS;
	const errs = [];
	const chk = (ok, path, error) => !ok && errs.push({ path, error });
	const ps = Object.values(s.providers);
	chk(ps.length <= L.providers, "providers", `max ${L.providers}`);
	for (const p of ps) {
		const at = `providers.${p.id}`;
		chk(ID_RE.test(p.id), at, "bad id");
		chk(PROTOCOLS.includes(p.protocol), `${at}.protocol`, "bad protocol");
		chk(AUTH_TYPES.includes(p.authType), `${at}.authType`, "bad auth");
		chk(!p.baseURL ? p.protocol === "gemini-generateContent" : !!parseAuth(p.baseURL) && !parseAuth(p.baseURL).hasUserInfo, `${at}.baseURL`, "bad url");
		chk(!isInsecureKeyURL(p.baseURL, p.authType), `${at}.baseURL`, "http+key");
		chk(p.models.length <= L.models, `${at}.models`, `max ${L.models}`);
		const hs = Object.entries(p.extraHeaders);
		chk(hs.length <= L.extraHeaders, `${at}.extraHeaders`, `max ${L.extraHeaders}`);
		for (const [k, v] of hs) chk(H_NAME.test(k) && /^[\x20-\x7e]*$/.test(String(v)), `${at}.extraHeaders`, k);
		chk(bytes(JSON.stringify(p.extraBody)) <= L.extraBody, `${at}.extraBody`, "too large");
		for (const m of p.models) {
			const mp = m.params;
			const ma = `${at}.models.${m.id}`;
			chk(inRange(mp.timeoutSec, L.timeoutMin, L.timeoutMax), ma, "timeout");
			chk(inRange(mp.temperature, 0, 2), ma, "temp");
			chk(!mp.reasoningMode || REASONING_MODES.includes(mp.reasoningMode), ma, "reasoning");
			chk(!mp.extraBody || bytes(JSON.stringify(mp.extraBody)) <= L.extraBody, ma, "body");
		}
	}
	const profs = Object.entries(s.profiles);
	chk(profs.length <= L.profiles, "profiles", `max ${L.profiles}`);
	for (const [pid, prof] of profs) {
		chk(ID_RE.test(pid), `profiles.${pid}`, "bad id");
		for (const [slot, b] of Object.entries(prof?.slots ?? {})) {
			chk(SLOTS.includes(slot), `profiles.${pid}.slots`, slot);
			if (!b) continue;
			for (const r of [b, ...(b.fallback ?? [])]) chk(!!s.providers[r.providerId], `profiles.${pid}.slots.${slot}`, r.providerId);
			chk((b.fallback ?? []).length <= L.fallback, `profiles.${pid}.slots.${slot}`, `max ${L.fallback}`);
		}
	}
	chk(!s.defaultProfileId || !!s.profiles[s.defaultProfileId], "defaultProfileId", "missing");
	chk(inRange(s.global.timeoutSec, L.timeoutMin, L.timeoutMax), "global.timeoutSec", "timeout");
	for (const k of ["chat", "compose", "vision"]) chk(String(s.prompts[k] ?? "").length <= L.prompt, `prompts.${k}`, "too long");
	return errs;
}

export function saveSettings(next) {
	const prev = loadSettings();
	const draft = isObj(next) ? clone(next) : {};
	const merged = {};
	for (const [id, p] of Object.entries(isObj(draft.providers) ? draft.providers : {})) if (isObj(p)) merged[id] = mergeKey(prev.providers[id], { ...p, authType: p.authType || "bearer" });
	draft.providers = merged;
	const s = normalizeSettings(draft);
	const errors = validateSettings(s);
	if (errors.length) return { ok: false, status: 400, errors };
	s.updatedAt = Date.now();
	if (bytes(JSON.stringify(s)) > CONFIG_LIMITS.settingsBytes) return { ok: false, status: 413, errors: [{ path: "", error: "settings > 60KB" }] };
	if (setItem(KEYS.SETTINGS, s) === false) return { ok: false, status: 500, errors: [{ path: "", error: "storage write failed" }] };
	return { ok: true, settings: s };
}

/* ---------------- 脱敏 ---------------- */

export const maskApiKey = key => {
	const k = cleanKey(key);
	return k.length > 12 ? `${k.slice(0, 4)}\u2026${k.slice(-4)}` : k ? "***" : "";
};

const SENS_H = /authorization|api-key|x-api-key|x-goog-api-key|cookie|token|secret/i;

export function toPublicSettings(s) {
	const out = clone(s);
	for (const p of Object.values(out.providers)) {
		p.hasKey = !!p.apiKey;
		p.keyHint = maskApiKey(p.apiKey);
		delete p.apiKey;
		for (const k of Object.keys(p.extraHeaders ?? {})) if (SENS_H.test(k)) p.extraHeaders[k] = maskApiKey(p.extraHeaders[k]) || "***";
	}
	return out;
}

const SECRET_RE = [/Bearer\s+[^\s"',]+/gi, /([?&]key=)[^&\s"']+/gi, /sk-[A-Za-z0-9_-]{10,}/g, /AIza[A-Za-z0-9_-]{10,}/g];

export function redactSecrets(text, settings) {
	let out = String(text ?? "");
	for (const p of Object.values(settings?.providers ?? {})) {
		const k = cleanKey(p.apiKey);
		if (k.length >= 6) out = out.split(k).join("***");
		for (const [n, v] of Object.entries(p.extraHeaders ?? {})) if (SENS_H.test(n) && String(v).length >= 6) out = out.split(String(v)).join("***");
	}
	return out.replace(SECRET_RE[0], "Bearer ***").replace(SECRET_RE[1], "$1***").replace(SECRET_RE[2], "sk-***").replace(SECRET_RE[3], "AIza***");
}

/* ---------------- Active & 生效配置 ---------------- */

export function loadActive() {
	const raw = getItem(KEYS.ACTIVE, null);
	return isObj(raw) ? { v: 1, ...raw, overrides: isObj(raw.overrides) ? raw.overrides : {} } : { v: 1, activeProfileId: "", overrides: {}, toggles: null, updatedAt: 0, by: "" };
}

export function patchActive(patch, by = "web") {
	const cur = loadActive();
	const next = { ...cur, ...patch, v: 1, updatedAt: Date.now(), by };
	if (patch.activeProfileId !== undefined && patch.overrides === undefined && patch.activeProfileId !== cur.activeProfileId) next.overrides = {};
	if (bytes(JSON.stringify(next)) > CONFIG_LIMITS.activeBytes) return { ok: false, error: "active > 2KB" };
	setItem(KEYS.ACTIVE, next);
	return { ok: true, active: next };
}

export function resolveTarget(settings, ref) {
	const provider = ref && settings.providers[ref.providerId];
	if (!provider || provider.enabled === false || !ref.modelId) return null;
	const model = provider.models.find(m => m.id === ref.modelId) ?? normModel({ id: ref.modelId });
	return { provider, model };
}

export function capsOf(target) {
	const c = target?.model?.capabilities ?? {};
	const pr = target?.provider?.presetId;
	return {
		vision: c.vision ?? (pr === "custom" || pr === "oneapi" || pr === "ollama" ? true : presetHas(pr, "V")),
		tools: c.tools ?? true,
		webSearch: c.webSearch ?? presetHas(pr, "W"),
		imageGen: c.imageGen ?? /image|banana|imagine|flux|kolors|dall-e/i.test(target?.model?.id ?? ""),
		reasoning: c.reasoning ?? false,
	};
}

export function getEffectiveConfig(settings = loadSettings(), active = loadActive()) {
	const pid = settings.profiles[active.activeProfileId] ? active.activeProfileId : settings.profiles[settings.defaultProfileId] ? settings.defaultProfileId : Object.keys(settings.profiles)[0];
	const profile = pid ? settings.profiles[pid] : null;
	const toggles = { ...settings.toggles, ...(isObj(active.toggles) ? active.toggles : {}) };
	const slots = {};
	let tuned = false;
	for (const slot of SLOTS) {
		const b = profile?.slots?.[slot] ?? null;
		const ov = !active.activeProfileId || pid === active.activeProfileId ? active.overrides?.[slot] : null;
		const ovT = ov && resolveTarget(settings, ov);
		if (ovT) tuned = true;
		const primary = ovT ?? (b && resolveTarget(settings, b));
		slots[slot] = primary ? { ...primary, paramsOverride: b?.paramsOverride ?? {}, fallback: (b?.fallback ?? []).map(r => resolveTarget(settings, r)).filter(Boolean) } : null;
	}
	return { settings, active, profile, toggles, tuned, slots };
}

export function profileFromTemplate(templateId, ref) {
	const tpl = DEFAULT_PROFILES.find(p => p.id === templateId) ?? DEFAULT_PROFILES[3];
	const bind = () => (ref ? { providerId: ref.providerId, modelId: ref.modelId, paramsOverride: { ...tpl.params }, fallback: [] } : null);
	return { id: tpl.id, name: tpl.name, builtin: true, slots: { chat: bind(), vision: bind(), compose: bind(), webSearch: null, image: null } };
}
