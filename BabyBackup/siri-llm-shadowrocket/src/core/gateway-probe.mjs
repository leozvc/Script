import { LIMITS } from "./constants.mjs";

/**
 * Mode B1：Go 网关（OpenAI 兼容 Provider）的可达性探测。
 * 外出时局域网网关不可达，为了不让每次提问都白等，探测结果按 origin 缓存 60 秒（存在 SiriLLMState.gatewayProbe）。
 * 缓存读写由调用方注入（state-store 的 getGatewayProbe / setGatewayProbe），本模块不直接碰存储。
 */

/**
 * 网关健康检查地址：去掉末尾的 /v1 及之后的接口路径，再接 /healthz。
 * @param {string} baseURL 网关 Provider 的 baseURL（如 http://192.168.31.9:18765/v1）
 * @returns {string} 健康检查地址；baseURL 不合法时为空串
 */
export function healthzUrl(baseURL) {
	const match = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/i.exec(String(baseURL ?? "").trim());
	if (!match) return "";
	const path = (match[2] ?? "").replace(/\/+$/, "").replace(/\/v1(?:\/.*)?$/i, "");
	return `${match[1]}${path}/healthz`;
}

/**
 * baseURL 的 origin（缓存键）。
 * @param {string} baseURL 地址
 * @returns {string} scheme://host[:port]，不合法时为空串
 */
export const originOf = baseURL => /^(https?:\/\/[^/?#]+)/i.exec(String(baseURL ?? "").trim())?.[1]?.toLowerCase() ?? "";

/**
 * 创建探测器。
 * @param {{getCache:()=>({origin:string,ok:boolean,t:number}|null|undefined),setCache:(entry:{origin:string,ok:boolean,t:number,ms:number})=>void,fetch:Function,now?:()=>number,ttlMs?:number,timeoutMs?:number}} deps 依赖
 * @returns {{isReachable:(baseURL:string,options?:{force?:boolean})=>Promise<boolean>,cached:(baseURL:string)=>boolean|null}} 探测器
 */
export function createGatewayProbe({ getCache, setCache, fetch, now = Date.now, ttlMs = LIMITS.GATEWAY_PROBE_TTL_MS, timeoutMs = LIMITS.GATEWAY_PROBE_TIMEOUT_MS }) {
	/**
	 * 读缓存：同一 origin 且未过期时返回 ok，否则 null。
	 * @param {string} baseURL 地址
	 * @returns {boolean|null} 缓存结果
	 */
	const cached = baseURL => {
		let entry;
		try {
			entry = getCache?.();
		} catch {
			entry = null;
		}
		if (!entry || typeof entry !== "object" || entry.origin !== originOf(baseURL) || typeof entry.t !== "number") return null;
		const age = now() - entry.t;
		return age >= 0 && age < ttlMs ? entry.ok === true : null;
	};

	/**
	 * 网关是否可达（有缓存用缓存，过期后用 ≤2.5s 的短超时探测一次）。
	 * @param {string} baseURL 网关 baseURL
	 * @param {{force?:boolean}} [options] force 为 true 时忽略缓存
	 * @returns {Promise<boolean>} 可达返回 true
	 */
	const isReachable = async (baseURL, { force = false } = {}) => {
		const url = healthzUrl(baseURL);
		if (!url) return false;
		if (!force) {
			const hit = cached(baseURL);
			if (hit !== null) return hit;
		}
		const started = now();
		let ok = false;
		try {
			const response = await fetch(url, { method: "GET", headers: { Accept: "application/json" }, timeoutMs });
			ok = response.status >= 200 && response.status < 300;
		} catch {
			ok = false;
		}
		try {
			setCache?.({ origin: originOf(baseURL), ok, t: now(), ms: now() - started });
		} catch {
			// 缓存写失败不影响结果
		}
		return ok;
	};

	return { isReachable, cached };
}
