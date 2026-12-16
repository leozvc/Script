/**
 * 结束脚本与构造本地响应。
 *
 * 约定（与原版一致，Shadowrocket 直接认 Surge 的形状）：
 * - 本地回复：`{ response: { status, headers, body } }`，body 可以是字符串或 Uint8Array（binary-body-mode）。
 * - 原样放行：`{}`。
 * respondJson / respondHtml / respondRedirect 只构造 payload，不调用 $done；用法：complete(respondJson(200, data))。
 */

let finished = false;

/**
 * 交出结果。整个脚本生命周期只生效一次，之后的调用被忽略（防止悬挂或重复 $done）。
 * @param {object} [payload] `{response:{…}}` 或 `{}`
 * @returns {boolean} 这一次是否真正交出了结果
 */
export function complete(payload = {}) {
	if (finished) return false;
	finished = true;
	const done = globalThis.$done;
	if (typeof done === "function") {
		try {
			const b = payload?.response?.body;
			done(b !== undefined && payload.body === undefined ? { body: b, ...payload } : (payload ?? {}));
		} catch {}
	}
	return true;
}

/** 是否已经交出结果 */
export const isCompleted = () => finished;

/** 仅供测试：重置单次守卫 */
export function _resetDoneGuard() {
	finished = false;
}

/**
 * 合并响应头：后面的覆盖前面的，名字不分大小写。
 * @param {Record<string,string>} base 默认头
 * @param {Record<string,string>|undefined} extra 调用方的头
 * @returns {Record<string,string>} 合并结果
 */
export function mergeHeaders(base, extra) {
	const result = { ...base };
	for (const [name, value] of Object.entries(extra ?? {})) {
		for (const existing of Object.keys(result)) if (existing.toLowerCase() === name.toLowerCase()) delete result[existing];
		result[name] = value;
	}
	return result;
}

/**
 * 构造任意本地响应。
 * @param {number} status 状态码
 * @param {Record<string,string>} headers 响应头
 * @param {string|Uint8Array} body 响应体
 * @returns {{response:{status:number,headers:Record<string,string>,body:string|Uint8Array}}} payload
 */
export const respond = (status, headers, body) => ({ body, response: { status, headers, body } });

/**
 * JSON 响应。
 * @param {number} status 状态码
 * @param {unknown} data 数据
 * @param {Record<string,string>} [extraHeaders] 额外的头（覆盖默认）
 * @returns {object} payload
 */
export const respondJson = (status, data, extraHeaders) =>
	respond(status, mergeHeaders({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, extraHeaders), JSON.stringify(data));

/**
 * HTML 响应。CSP 由调用方通过 extraHeaders 传入，这里不设也不覆盖。
 * @param {number} status 状态码
 * @param {string} html 页面
 * @param {Record<string,string>} [extraHeaders] 额外的头（覆盖默认）
 * @returns {object} payload
 */
export const respondHtml = (status, html, extraHeaders) =>
	respond(status, mergeHeaders({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }, extraHeaders), html);

/**
 * 302 跳转。
 * @param {string} location 目标地址
 * @param {Record<string,string>} [extraHeaders] 额外的头（覆盖默认）
 * @returns {object} payload
 */
export const respondRedirect = (location, extraHeaders) => respond(302, mergeHeaders({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }, extraHeaders), "");

/**
 * 纯文本响应。
 * @param {number} status 状态码
 * @param {string} text 文本
 * @param {Record<string,string>} [extraHeaders] 额外的头
 * @returns {object} payload
 */
export const respondText = (status, text, extraHeaders) => respond(status, mergeHeaders({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, extraHeaders), text);
