import { bytesToUtf8, toUint8Array } from "../core/bytes.mjs";

/**
 * 发 HTTP 请求（Shadowrocket 的 $httpClient；本地 Node 预览时退回标准 fetch）。
 *
 * 与原版 util fetch 的差异（RA §3 R3）：
 * - 绝不注入 `X-Surge-Proxy` / `X-Surge-Policy`（小火箭是否消费该头未验证，可能把策略名泄露给上游）；调用方传进来的也会被删掉。
 * - 原生 timeout 之外再挂一个 JS 软超时（timeout + 2.5 秒），防止底层回调丢失导致脚本悬挂到被系统强杀。
 * - binary 模式下把响应统一转成 Uint8Array（兼容宿主返回 ArrayBuffer / Uint8Array / 其他视图）。
 * - 状态码统一从 status / statusCode 取，取不到为 0。
 */

/** 不允许发出去的请求头：由底层自动生成，或是 Surge 专有的策略头 */
const DROP_HEADERS = /^(?:host|:authority|content-length|connection|x-surge-proxy|x-surge-policy|x-stash-selected-proxy)$/i;
/** 原生超时之外多等多久再由 JS 兜底（毫秒） */
const SOFT_TIMEOUT_GRACE_MS = 2500;

/**
 * 读请求头（名字不分大小写）。
 * @param {Record<string, string>|undefined} headers 请求头
 * @param {string} name 头的名字
 * @returns {string} 值；没有时是空字符串
 */
export function headerOf(headers, name) {
	const lower = name.toLowerCase();
	for (const key of Object.keys(headers ?? {})) if (key.toLowerCase() === lower) return String(headers[key] ?? "");
	return "";
}

/**
 * 过滤请求头。
 * @param {Record<string, string>|undefined} headers 原始请求头
 * @returns {Record<string, string>} 过滤后的请求头
 */
export function sanitizeHeaders(headers) {
	const result = {};
	for (const [key, value] of Object.entries(headers ?? {})) {
		if (DROP_HEADERS.test(key) || value === undefined || value === null) continue;
		result[key] = String(value);
	}
	return result;
}

/**
 * 把错误统一成 Error（$httpClient 回调的错误可能是字符串）。
 * @param {unknown} error 原始错误
 * @returns {Error} 错误对象
 */
const toError = error => (error instanceof Error ? error : new Error(typeof error === "string" ? error : (error?.error ?? error?.message ?? String(error))));

/**
 * 整理请求体：对象转 JSON（并补 Content-Type），字节原样。
 * @param {unknown} body 请求体
 * @param {Record<string, string>} headers 请求头（可能被补 Content-Type）
 * @returns {string|Uint8Array|undefined} 交给宿主的请求体
 */
function prepareBody(body, headers) {
	if (body === undefined || body === null) return undefined;
	if (typeof body === "string" || body instanceof Uint8Array) return body;
	if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return toUint8Array(body);
	if (!headerOf(headers, "content-type")) headers["Content-Type"] = "application/json";
	return JSON.stringify(body);
}

/**
 * 发请求。
 * @param {string} url 地址
 * @param {{method?:string,headers?:Record<string,string>,body?:unknown,timeoutMs?:number,binary?:boolean}} [options]
 *   timeoutMs 默认 30 秒；binary 为 true 时 body 返回 Uint8Array
 * @returns {Promise<{status:number,headers:Record<string,string>,body:string|Uint8Array,rawBody:unknown}>} 响应；网络失败时 reject
 */
export function httpFetch(url, { method = "GET", headers = {}, body, timeoutMs = 30000, binary = false } = {}) {
	const finalHeaders = sanitizeHeaders(headers);
	const payload = prepareBody(body, finalHeaders);
	const verb = String(method).toLowerCase();
	const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
	const client = globalThis.$httpClient;
	if (client) return viaHttpClient(client, verb, { url, headers: finalHeaders, payload, timeoutSec, timeoutMs, binary });
	if (typeof globalThis.fetch === "function") return viaFetch({ url, verb, headers: finalHeaders, payload, timeoutMs, binary });
	return Promise.reject(new Error("当前环境没有可用的网络接口"));
}

/**
 * 走 $httpClient。
 * @param {object} client $httpClient
 * @param {string} verb 小写方法名
 * @param {{url:string,headers:object,payload:unknown,timeoutSec:number,timeoutMs:number,binary:boolean}} request 请求
 * @returns {Promise<object>} 响应
 */
function viaHttpClient(client, verb, { url, headers, payload, timeoutSec, timeoutMs, binary }) {
	return new Promise((resolve, reject) => {
		let settled = false;
		let timer;
		const settle = (fn, value) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined && typeof clearTimeout === "function") clearTimeout(timer);
			fn(value);
		};
		if (typeof setTimeout === "function") timer = setTimeout(() => settle(reject, new Error(`请求超时（${timeoutSec} 秒）`)), timeoutMs + SOFT_TIMEOUT_GRACE_MS);
		const request = { url, headers, timeout: timeoutSec, ...(payload !== undefined && { body: payload }), ...(binary && { "binary-mode": true }) };
		const send = typeof client[verb] === "function" ? client[verb].bind(client) : null;
		if (!send) return settle(reject, new Error(`不支持的请求方法：${verb.toUpperCase()}`));
		try {
			send(request, (error, response, data) => {
				if (error) return settle(reject, toError(error));
				const status = Number(response?.status ?? response?.statusCode ?? 0) || 0;
				const raw = data ?? response?.body;
				let text;
				if (binary) text = toUint8Array(raw);
				else if (typeof raw === "string") text = raw;
				else if (raw === undefined || raw === null) text = "";
				else text = bytesToUtf8(toUint8Array(raw));
				settle(resolve, { status, headers: response?.headers ?? {}, body: text, rawBody: raw });
			});
		} catch (error) {
			settle(reject, toError(error));
		}
	});
}

/**
 * 走标准 fetch（本地 Node 预览 / 测试）。
 * @param {{url:string,verb:string,headers:object,payload:unknown,timeoutMs:number,binary:boolean}} request 请求
 * @returns {Promise<object>} 响应
 */
async function viaFetch({ url, verb, headers, payload, timeoutMs, binary }) {
	const controller = typeof AbortController === "function" ? new AbortController() : null;
	const timer = setTimeout(() => controller?.abort(), timeoutMs);
	try {
		const response = await globalThis.fetch(url, { method: verb.toUpperCase(), headers, body: payload, signal: controller?.signal, redirect: "follow" });
		const bytes = new Uint8Array(await response.arrayBuffer());
		const outHeaders = {};
		response.headers.forEach((value, key) => {
			outHeaders[key] = value;
		});
		return { status: response.status, headers: outHeaders, body: binary ? bytes : bytesToUtf8(bytes), rawBody: bytes };
	} catch (error) {
		throw error?.name === "AbortError" ? new Error(`请求超时（${Math.ceil(timeoutMs / 1000)} 秒）`) : toError(error);
	} finally {
		clearTimeout(timer);
	}
}
