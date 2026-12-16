import { capsOf, resolveTarget } from "./config-store.mjs";
import { callModel, UpstreamError } from "./providers/index.mjs";
import { isCircuitOpen, recordCircuitFailure, recordCircuitSuccess } from "./state-store.mjs";

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TOPIC_GUARD = new RegExp(`^(?:${["是什么", "是谁", "怎么样", "好不好", "好用吗", "和", "与", "跟", "怎么用", "官网", "价格", "多少钱", "的区别", "对比"].join("|")})`);
const SWITCH_DEFAULT_RE = new RegExp(`^(?:${["切换默认", "默认切到", "默认用"].join("|")})\\s*(?:${["到", "为", "成"].join("|")})?\\s*([^\\s${"\u3002.\uff01!\uff1f?,\uff0c"}]{1,24})[${"\u3002.\uff01!"}]?$`);
const COLON_PREFIX = /^[/!]?([^\s:\uff1a/!]{1,16})\s*[:\uff1a]\s*([\s\S]+)$/;
const SLASH_PREFIX = /^\/([A-Za-z0-9_-]{1,16})\s+([\s\S]+)$/;
const VOICE_VERB = new RegExp(`^(?:${["用", "让", "换", "切到", "切换成", "问一下", "请"].join("|")})\\s*`);
const VOICE_TAIL = new RegExp(`^(?:模型)?(?:(?:${["来", "帮我", "给我", "回答", "查一下", "查", "问一下", "问"].join("|")})[,${"\uff0c\u3001"}\\s]*|[,${"\uff0c\u3001"}\\s]+)([\\s\\S]+)$`);

function buildAliasMap(s) {
	const map = new Map();
	const put = (k, v) => {
		const key = String(k ?? "").trim().toLowerCase();
		if (key && !map.has(key)) map.set(key, v);
	};
	for (const [a, ref] of Object.entries(s?.routing?.inlineOverride?.aliases ?? {})) {
		if (ref?.type === "profile" && s.profiles?.[ref.profileId]) put(a, { kind: "profile", profileId: ref.profileId });
		else if (ref?.type === "model" && resolveTarget(s, ref)) put(a, { kind: "model", providerId: ref.providerId, modelId: ref.modelId });
	}
	for (const p of Object.values(s?.providers ?? {})) {
		if (p.enabled === false) continue;
		for (const m of p.models ?? []) if (m.alias) put(m.alias, { kind: "model", providerId: p.id, modelId: m.id });
	}
	const mk = s?.routing?.inlineOverride?.modeKeywords;
	for (const kw of mk?.think ?? []) put(kw, { kind: "mode", mode: "think" });
	for (const kw of mk?.webSearch ?? []) put(kw, { kind: "mode", mode: "webSearch" });
	return map;
}

function findProfile(s, name) {
	const k = String(name ?? "").trim().toLowerCase();
	if (!k) return "";
	for (const [id, p] of Object.entries(s?.profiles ?? {})) if (id.toLowerCase() === k || String(p?.name ?? "").trim().toLowerCase() === k) return id;
	const ref = s?.routing?.inlineOverride?.aliases?.[name] ?? s?.routing?.inlineOverride?.aliases?.[k];
	return ref?.type === "profile" && s?.profiles?.[ref.profileId] ? ref.profileId : "";
}

export function parseInlineOverride(rawText, feature, settings) {
	const text = String(rawText ?? "").trim();
	const none = { text, override: null };
	const cfg = settings?.routing?.inlineOverride;
	if (!text || cfg?.enabled === false || feature === "vision") return none;

	if (feature === "chat") {
		const sw = SWITCH_DEFAULT_RE.exec(text);
		if (sw) {
			const pid = findProfile(settings, sw[1]);
			if (pid) return { text: "", override: { kind: "switchDefault", profileId: pid, via: sw[0] } };
		}
	}

	const aliases = buildAliasMap(settings);
	if (feature === "chat" || cfg?.enablePrefixInCompose !== false) {
		const m = COLON_PREFIX.exec(text) || SLASH_PREFIX.exec(text);
		if (m) {
			const hit = aliases.get(m[1].toLowerCase());
			const rest = m[2].trim();
			if (hit && rest && !TOPIC_GUARD.test(rest)) return { text: rest, override: { ...hit, via: m[1] } };
		}
	}

	if (feature !== "chat" || cfg?.enableNaturalInChat === false) return none;

	const mks = [...(cfg?.modeKeywords?.think ?? []).map(k => [k, "think"]), ...(cfg?.modeKeywords?.webSearch ?? []).map(k => [k, "webSearch"])].sort((a, b) => b[0].length - a[0].length);
	for (const [k, mode] of mks) {
		if (!k) continue;
		const m = new RegExp(`^${esc(k)}[,${"\uff0c\u3001:\uff1a"}\\s]+([\\s\\S]+)$`, "i").exec(text);
		const rest = m?.[1]?.trim() ?? "";
		if (rest && !TOPIC_GUARD.test(rest)) return { text: rest, override: { kind: "mode", mode, via: k } };
	}

	const verb = VOICE_VERB.exec(text);
	if (verb) {
		const after = text.slice(verb[0].length);
		const low = after.toLowerCase();
		for (const k of [...aliases.keys()].sort((a, b) => b.length - a.length)) {
			const hit = aliases.get(k);
			if (hit.kind === "mode" || !low.startsWith(k)) continue;
			const rest = VOICE_TAIL.exec(after.slice(k.length))?.[1]?.trim() ?? "";
			if (rest && !TOPIC_GUARD.test(rest)) return { text: rest, override: { ...hit, via: after.slice(0, k.length) } };
		}
	}
	return none;
}

const hasImg = msgs => msgs.some(m => (m.parts ?? []).some(p => p.type === "image"));

function mergeParams(s, t, so = {}, ro = {}) {
	const mp = t.model?.params ?? {};
	return {
		timeoutSec: ro.timeoutSec ?? so.timeoutSec ?? mp.timeoutSec ?? s.global.timeoutSec,
		temperature: ro.temperature ?? so.temperature ?? mp.temperature,
		maxTokens: ro.maxTokens ?? so.maxTokens ?? mp.maxTokens ?? s.global.maxTokens ?? undefined,
		reasoning: { mode: ro.reasoningMode ?? so.reasoningMode ?? mp.reasoningMode ?? "inherit", ...(mp.thinkingBudget !== undefined && { budgetTokens: mp.thinkingBudget }) },
		webSearch: { enabled: !!(ro.webSearch ?? so.webSearch) },
	};
}

export function planRoute({ feature, messages, effective, override = null, pinnedTarget = null, now = Date.now() }) {
	const { settings: s, slots } = effective;
	let slot = feature === "compose" ? "compose" : feature === "vision" ? "vision" : "chat";
	let primary = null;
	let fallback = [];
	let so = {};
	const ro = {};

	if (override?.kind === "model") {
		primary = resolveTarget(s, override);
		fallback = slots[slot]?.fallback ?? slots.chat?.fallback ?? [];
	} else if (override?.kind === "profile") {
		const prof = s.profiles?.[override.profileId];
		const b = prof?.slots?.[slot] ?? prof?.slots?.chat;
		primary = b && resolveTarget(s, b);
		so = b?.paramsOverride ?? {};
		fallback = (b?.fallback ?? []).map(r => resolveTarget(s, r)).filter(Boolean);
	} else if (override?.kind === "mode") {
		if (override.mode === "webSearch") {
			slot = "webSearch";
			ro.webSearch = true;
		} else if (override.mode === "think") {
			ro.reasoningMode = "high";
			const d = s.profiles?.["deep-think"]?.slots?.[slot] ?? s.profiles?.["deep-think"]?.slots?.chat;
			if (d) primary = resolveTarget(s, d);
		}
	} else if (pinnedTarget && s.routing?.sessionPinning !== false) {
		primary = resolveTarget(s, pinnedTarget);
		if (pinnedTarget.slot) slot = pinnedTarget.slot;
	}

	if (!primary) {
		const c = slots[slot] ?? slots.chat;
		if (c) {
			primary = { provider: c.provider, model: c.model };
			so = c.paramsOverride ?? {};
			fallback = c.fallback ?? [];
		}
	}

	if (primary && feature === "chat" && hasImg(messages) && !capsOf(primary).vision && s.routing?.autoRouteChatWithImageToVision !== false && slots.vision && capsOf(slots.vision).vision) {
		slot = "vision";
		primary = { provider: slots.vision.provider, model: slots.vision.model };
		so = slots.vision.paramsOverride ?? {};
		fallback = slots.vision.fallback ?? [];
	}

	if (!primary) return { ok: false, error: "未配置模型，请到设置→千问→反馈与申诉配置" };

	const maxHops = s.routing?.fallback?.enabled === false ? 1 : Math.max(1, Math.min(3, s.routing?.fallback?.maxHops ?? 3));
	const seen = new Set();
	const dedup = [];
	for (const item of [primary, ...fallback]) {
		const k = `${item.provider.id}::${item.model.id}`;
		if (seen.has(k)) continue;
		seen.add(k);
		dedup.push({ ...item, params: mergeParams(s, item, so, ro) });
		if (dedup.length >= maxHops) break;
	}

	const ok = dedup.filter(c => !isCircuitOpen(c.provider.id, now));
	const targets = ok.length ? [...ok, ...dedup.filter(c => isCircuitOpen(c.provider.id, now))] : dedup;
	return { ok: true, slot, targets, webSearch: !!ro.webSearch || slot === "webSearch", pinned: { providerId: primary.provider.id, modelId: primary.model.id, slot }, override };
}

const TOOLS_RE = new RegExp(`tool|function|${"\u5de5\u5177"}`, "i");
const IMAGE_RE = new RegExp(`image|vision|multimodal|multi-modal|input_image|${"\u56fe"}`, "i");

export const toolsRejected = e => e instanceof UpstreamError && [400, 404, 422].includes(e.status) && TOOLS_RE.test(e.message);
export const imageRejected = e => e instanceof UpstreamError && [400, 415, 422].includes(e.status) && IMAGE_RE.test(e.message);

export function classifyError(err, settings) {
	if (toolsRejected(err)) return { action: "STRIP_TOOLS", circuit: false };
	if (imageRejected(err)) return { action: "IMAGE_REJECTED", circuit: false };
	const fb = settings?.routing?.fallback;
	if (err?.code === "BLOCKED") return { action: fb?.fallbackOnContentPolicy ? "FALLBACK_DIFF_PROVIDER" : "FAIL_FAST", circuit: false };
	if (err?.code === "CONFIG") return { action: "FAIL_FAST", circuit: false };
	if (err?.code === "TIMEOUT" || err?.code === "NETWORK" || err?.code === "NOT_JSON") return { action: "FALLBACK_ANY", circuit: true };
	const st = err?.status;
	if (st === 401 || st === 403) return { action: fb?.fallbackOnAuthErrorAcrossProviders === false ? "FAIL_FAST" : "FALLBACK_DIFF_PROVIDER", circuit: true };
	if (st === 402 || st === 408 || st === 429 || (st >= 500 && st <= 599)) return { action: "FALLBACK_ANY", circuit: true };
	return { action: st === 404 ? "FALLBACK_ANY" : "FAIL_FAST", circuit: false };
}

export async function executePlan({ plan, baseReq, budget, settings, fetchFn, now = Date.now, log }) {
	const fb = settings?.routing?.fallback ?? {};
	const threshold = fb.circuitBreakerThreshold ?? 3;
	const cooldownSec = fb.circuitBreakerCooldownSec ?? 120;
	let lastError = null;
	let lastTarget = plan.targets[0];
	let attempts = 0;

	for (let i = 0; i < plan.targets.length; i++) {
		const target = plan.targets[i];
		if (i > 0 && !budget.canFallback()) break;
		const hasNext = i < plan.targets.length - 1;
		const req = { ...baseReq, maxTokens: target.params.maxTokens, temperature: target.params.temperature, reasoning: target.params.reasoning, webSearch: target.params.webSearch, stripThinking: settings?.global?.stripThinking !== false };
		if (target.provider.protocol === "gemini-generateContent" && req.webSearch?.enabled) delete req.tools;

		attempts++;
		lastTarget = target;
		try {
			const reply = await callModel(target, req, { timeoutMs: budget.hopTimeoutMs(hasNext, target.params.timeoutSec), fetchFn, now });
			recordCircuitSuccess(target.provider.id);
			if (!reply.text.trim() && !reply.toolCalls.length && reply.thinking?.trim()) {
				return { ok: false, error: new UpstreamError("思考耗尽额度，请调大 MaxTokens 或降推理强度", reply.status, "EMPTY"), usedTarget: target, attempts };
			}
			return { ok: true, reply, usedTarget: target, fellBackFrom: i > 0 ? plan.targets[0] : null, attempts };
		} catch (err) {
			lastError = err;
			const cls = classifyError(err, settings);
			if (cls.action === "STRIP_TOOLS" && req.tools?.length && budget.canStripTools()) {
				log?.warn?.("strip tools retry");
				try {
					const noTools = { ...req };
					delete noTools.tools;
					const reply = await callModel(target, noTools, { timeoutMs: budget.hopTimeoutMs(hasNext, target.params.timeoutSec), fetchFn, now });
					recordCircuitSuccess(target.provider.id);
					return { ok: true, reply, usedTarget: target, fellBackFrom: i > 0 ? plan.targets[0] : null, attempts: attempts + 1 };
				} catch (e2) {
					lastError = e2;
				}
			}
			if (cls.circuit) recordCircuitFailure(target.provider.id, now(), { threshold, cooldownSec, status: err.status, error: err.message, settings });
			if (cls.action === "FAIL_FAST" || cls.action === "IMAGE_REJECTED") break;
			if (cls.action === "FALLBACK_DIFF_PROVIDER") while (i + 1 < plan.targets.length && plan.targets[i + 1].provider.id === target.provider.id) i++;
		}
	}
	return { ok: false, error: lastError ?? new UpstreamError("Request failed"), usedTarget: lastTarget, attempts };
}
