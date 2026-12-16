import { httpFetch } from "../../runtime/fetch.mjs";
import { getBalanceCache, setBalanceCache } from "../state-store.mjs";
import * as anthropic from "./anthropic.mjs";
import { applyAuth, cleanKey, finalizeRequest } from "./auth.mjs";
import { DROPPED, UpstreamError, apiRoot, failureText, headerOf, networkError, readJson } from "./common.mjs";
import * as gemini from "./gemini.mjs";
import * as openaiChat from "./openai-chat.mjs";
import * as responses from "./openai-responses.mjs";
import { separateThinking } from "./thinking.mjs";

export { UpstreamError } from "./common.mjs";

export const ADAPTERS = { "openai-chat": openaiChat, "openai-responses": responses, "anthropic-messages": anthropic, "gemini-generateContent": gemini };
const MIN_RETRY_MS = 10000;
export const asModel = m => (typeof m === "string" ? { id: m } : m);

async function send(req, timeoutMs, fetchFn, now) {
	const t0 = now();
	const go = ms => fetchFn(req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs: ms });
	try {
		return await go(timeoutMs);
	} catch (err) {
		const left = timeoutMs - (now() - t0);
		if (!DROPPED.test(failureText(err)) || left < MIN_RETRY_MS) throw networkError(err);
		try {
			return await go(left);
		} catch (e2) {
			throw networkError(e2);
		}
	}
}

export async function callModel(target, req, { timeoutMs, fetchFn = httpFetch, now = Date.now } = {}) {
	const provider = target.provider;
	const model = asModel(target.model);
	const adapter = ADAPTERS[provider.protocol];
	if (!adapter) throw new UpstreamError(`Bad protocol: ${provider.protocol}`, undefined, "CONFIG");
	if (!provider.baseURL && provider.protocol !== "gemini-generateContent") throw new UpstreamError(`Missing baseURL: ${provider.id}`, undefined, "CONFIG");
	const built = adapter.build({ ...req, model: model.id }, { provider, model });
	const res = await send(finalizeRequest(provider, model, built, req), timeoutMs, fetchFn, now);
	const parsed = adapter.parse(readJson(res.status, res.body, headerOf(res.headers, "content-type")), { provider, model });
	return { ...separateThinking(parsed, req.stripThinking !== false), status: res.status };
}

const NON_CHAT = /embed|rerank|whisper|tts|speech|audio|moderation|dall-e|image|imagen|veo|video|sora|banana/i;
export const isChatModel = id => !NON_CHAT.test(id);

export async function listModels(provider, { timeoutMs = 15000, fetchFn = httpFetch, now = Date.now } = {}) {
	if (provider.authType === "azure-api-key") throw new UpstreamError("Azure requires manual deployment name", undefined, "CONFIG");
	const base = provider.protocol === "gemini-generateContent" ? gemini.geminiBase(provider) : apiRoot(provider.baseURL);
	const built = { url: `${base}/models${provider.protocol === "gemini-generateContent" ? "?pageSize=1000" : ""}`, method: "GET", headers: provider.protocol === "anthropic-messages" ? { "anthropic-version": anthropic.ANTHROPIC_VERSION } : {} };
	const res = await send(finalizeRequest(provider, null, built), timeoutMs, fetchFn, now);
	const { json } = readJson(res.status, res.body, headerOf(res.headers, "content-type"));
	const list = json?.data ?? json?.models ?? (Array.isArray(json) ? json : []);
	return [...new Set(list.map(m => String(typeof m === "string" ? m : (m.id ?? m.name ?? "")).replace(/^models\//, "")).filter(Boolean))].sort();
}

export async function testModel(provider, modelId, { timeoutMs = 30000, prompt = "", fetchFn = httpFetch, now = Date.now, redact = s => s } = {}) {
	const t0 = now();
	try {
		const res = await callModel({ provider, model: modelId }, { system: "Reply briefly.", messages: [{ role: "user", parts: [{ type: "text", text: prompt || "ping" }] }] }, { timeoutMs, fetchFn, now });
		return { ok: true, ms: now() - t0, status: res.status, text: res.text.slice(0, 500) };
	} catch (err) {
		return { ok: false, ms: now() - t0, status: err.status, error: redact(failureText(err)).slice(0, 200) };
	}
}

const BALANCE_TTL = 300_000;
const keyHint = key => {
	const k = cleanKey(key);
	return k.length > 12 ? `${k.slice(0, 4)}${k.slice(-4)}` : k ? "set" : "";
};

export async function fetchBalance(provider, { timeoutMs = 8000, force = false, fetchFn = httpFetch, now = Date.now } = {}) {
	if (!provider || provider.presetId !== "deepseek") return null;
	const hint = keyHint(provider.apiKey);
	const cached = getBalanceCache();
	const same = cached && cached.providerId === provider.id && cached.keyHint === hint;
	if (same && !force && now() - cached.t < BALANCE_TTL) return cached.text;
	try {
		const { url, headers } = applyAuth(provider.authType, provider.apiKey, `${apiRoot(provider.baseURL).replace(/\/v1$/, "")}/user/balance`, { Accept: "application/json" });
		const res = await fetchFn(url, { method: "GET", headers, timeoutMs });
		const info = readJson(res.status, res.body).json?.balance_infos?.[0];
		if (!info) return same ? cached.text : null;
		const text = `${info.currency === "CNY" ? "\u00a5" : "$"}${info.total_balance}`;
		setBalanceCache({ providerId: provider.id, keyHint: hint, text, t: now() });
		return text;
	} catch {
		return same ? cached.text : null;
	}
}
