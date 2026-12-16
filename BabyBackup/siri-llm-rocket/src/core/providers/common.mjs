/**
 * 协议适配层公共工具：错误类型、地址拼接、响应体解析。
 */

export class UpstreamError extends Error {
	constructor(message, status, code) {
		super(message);
		this.name = "UpstreamError";
		this.status = status;
		this.code = code || (status ? "HTTP" : "NETWORK");
	}
}

export const USER_AGENT = "SiriLLM/2.0 (Shadowrocket)";
export const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
export const str = v => (typeof v === "string" ? v : "");
export const failureText = e => (typeof e === "string" ? e : (e?.message ?? String(e)));
export const DROPPED = /\bEOF\b|connection reset|broken pipe|socket hang up|stream closed|unexpected end/i;
const TIMEOUT_RE = /time(?:d)?\s*out|timeout/i;

export function endpoint(baseURL, path) {
	const base = String(baseURL ?? "").trim().replace(/\/+$/, "");
	return base.endsWith(path) ? base : base + path;
}

export const apiRoot = baseURL => String(baseURL ?? "").trim().replace(/\/+$/, "").replace(/\/(?:chat\/completions|messages|responses)$/, "");

export function mergeHeaders(base, extra) {
	const out = { ...base };
	for (const [name, value] of Object.entries(extra ?? {})) {
		for (const k of Object.keys(out)) if (k.toLowerCase() === name.toLowerCase()) delete out[k];
		out[name] = String(value);
	}
	return out;
}

export function headerOf(headers, name) {
	for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() === name) return String(v);
	return "";
}

export function errorMessage(body) {
	let m = String(body ?? "").trim();
	try {
		const j = JSON.parse(m);
		const e = j.error ?? j.message ?? j.detail ?? j;
		m = typeof e === "string" ? e : (e.message ?? JSON.stringify(e));
	} catch {}
	return m.replace(/\s+/g, " ").slice(0, 200) || "(empty)";
}

export function throwIfError(json) {
	if (!isObj(json)) return;
	if (json.type === "error" || json.error || json.type === "response.failed") {
		const err = json.error ?? json.response?.error ?? json;
		const code = Number(err?.code ?? err?.status);
		throw new UpstreamError(errorMessage(JSON.stringify(err)), code >= 400 && code < 600 ? code : undefined, "HTTP");
	}
}

export function readJson(status, body, contentType = "") {
	const text = typeof body === "string" ? body : "";
	if (status < 200 || status >= 300) throw new UpstreamError(`HTTP ${status}: ${errorMessage(text)}`, status, "HTTP");
	if (/^\s*(data|event):/.test(text)) {
		const events = [];
		for (const line of text.split(/\r?\n/)) {
			if (!line.startsWith("data:")) continue;
			const data = line.slice(5).trim();
			if (!data || data === "[DONE]") continue;
			try {
				events.push(JSON.parse(data));
			} catch {}
		}
		return { events };
	}
	try {
		return { json: JSON.parse(text) };
	} catch {
		throw new UpstreamError(text.trim() ? `Non-JSON: ${errorMessage(text)}` : `Empty HTTP ${status}${contentType ? ` (${contentType})` : ""}`, undefined, "NOT_JSON");
	}
}

export const networkError = e => new UpstreamError(failureText(e), undefined, TIMEOUT_RE.test(failureText(e)) ? "TIMEOUT" : "NETWORK");

export function toolArgs(raw) {
	if (isObj(raw)) return raw;
	try {
		const v = JSON.parse(String(raw));
		return isObj(v) ? v : {};
	} catch {
		return {};
	}
}

export const dataUrl = part => `data:${part.mime};base64,${part.data}`;
