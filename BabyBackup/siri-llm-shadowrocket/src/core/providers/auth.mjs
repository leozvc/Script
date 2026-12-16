import { USER_AGENT, isObj, mergeHeaders } from "./common.mjs";

/** 7 种鉴权方式 */
export const AUTH_TYPES = ["bearer", "x-api-key", "anthropic-dual", "x-goog-api-key", "query-key", "azure-api-key", "none"];

/** 去掉误粘的 Bearer 前缀与空白 */
export const cleanKey = key =>
	String(key ?? "")
		.trim()
		.replace(/^Bearer\s+/i, "");

/**
 * 按 authType 注入认证信息。
 * @returns {{url:string,headers:Record<string,string>}}
 */
export function applyAuth(authType, key, url, headers = {}) {
	const k = cleanKey(key);
	const h = { ...headers };
	let u = url;
	if (k) {
		if (authType === "x-api-key") h["x-api-key"] = k;
		else if (authType === "anthropic-dual") {
			h["x-api-key"] = k;
			h.Authorization = `Bearer ${k}`;
		} else if (authType === "x-goog-api-key") h["x-goog-api-key"] = k;
		else if (authType === "query-key") u += `${u.includes("?") ? "&" : "?"}key=${encodeURIComponent(k)}`;
		else if (authType === "azure-api-key") h["api-key"] = k;
		else if (authType !== "none") h.Authorization = `Bearer ${k}`;
	}
	return { url: u, headers: h };
}

/**
 * 组装最终请求：默认头 → 认证 → Provider 额外头 → 模型额外头；
 * 请求体：适配器生成 → Provider extraBody → 模型 extraBody → 请求级 extraBody（后者覆盖前者）。
 * @param {object} provider Provider 配置
 * @param {object} model 模型条目
 * @param {{url:string,body?:object,headers?:object,method?:string}} built 适配器生成的请求
 * @param {object} [req] CanonicalRequest
 */
export function finalizeRequest(provider, model, built, req = {}) {
	const defaults = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": provider.userAgent || USER_AGENT, ...built.headers };
	const authed = applyAuth(provider.authType, provider.apiKey, built.url, defaults);
	let headers = mergeHeaders(authed.headers, provider.extraHeaders);
	headers = mergeHeaders(headers, model?.params?.extraHeaders);
	headers = mergeHeaders(headers, req.extraHeaders);
	const body = built.body === undefined ? undefined : JSON.stringify({ ...built.body, ...(isObj(provider.extraBody) ? provider.extraBody : {}), ...(isObj(model?.params?.extraBody) ? model.params.extraBody : {}), ...(isObj(req.extraBody) ? req.extraBody : {}) });
	return { url: authed.url, method: built.method || "POST", headers, ...(body !== undefined && { body }) };
}
