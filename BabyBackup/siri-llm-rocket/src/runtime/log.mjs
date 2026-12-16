/**
 * 分级日志：不带 emoji，输出前自动脱敏（API Key、Bearer、URL 里的 key 参数、长 base64）。
 */

const RANK = { OFF: 0, ERROR: 1, WARN: 2, INFO: 3, DEBUG: 4, ALL: 5 };

/** 脱敏规则：[正则, 替换] */
const RULES = [
	// Authorization: Bearer xxx / x-api-key: xxx / api-key: xxx / x-goog-api-key: xxx
	[/((?:authorization|x-api-key|api-key|x-goog-api-key|x-siri-token|x-shortcut-token)["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',;]{4,}/gi, "$1***"],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer ***"],
	// URL 查询参数里的密钥
	[/([?&](?:key|api_key|apikey|token|access_token|t|c)=)[^&#\s"']+/gi, "$1***"],
	// 常见密钥前缀
	[/\b(sk|rk|pk)-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{8,}/g, "$1-***"],
	[/\bAIza[0-9A-Za-z_-]{20,}/g, "AIza***"],
	[/\bxai-[A-Za-z0-9]{8,}/g, "xai-***"],
	// 很长的 base64（图片等），折叠
	[/[A-Za-z0-9+/]{200,}={0,2}/g, "<base64 已省略>"],
];

/**
 * 把一段文字里的敏感信息遮掉。
 * @param {unknown} value 任意值
 * @returns {string} 脱敏后的文字
 */
export function redact(value) {
	let text;
	if (typeof value === "string") text = value;
	else if (value instanceof Error) text = value.message;
	else {
		try {
			text = JSON.stringify(value);
		} catch {
			text = String(value);
		}
	}
	if (text === undefined) text = String(value);
	for (const [pattern, replacement] of RULES) text = text.replace(pattern, replacement);
	return text;
}

/**
 * 规范化日志等级。
 * @param {unknown} level 等级
 * @returns {keyof RANK} 合法等级，默认 WARN
 */
export const normalizeLevel = level => {
	const upper = String(level ?? "").toUpperCase();
	return upper in RANK ? upper : "WARN";
};

/**
 * 创建一个带作用域的日志器。
 * @param {string} scope 作用域，如 "request"
 * @param {() => string} [getLevel] 返回当前日志等级（每次输出时调用，方便读完配置后再生效）
 * @param {(line:string) => void} [sink] 输出函数，默认 console.log
 * @returns {{error:Function,warn:Function,info:Function,debug:Function,enabled:(level:string)=>boolean}} 日志器
 */
export function createLogger(scope, getLevel = () => "WARN", sink) {
	const out = sink ?? (line => globalThis.console?.log?.(line));
	const enabled = level => {
		let current;
		try {
			current = normalizeLevel(getLevel());
		} catch {
			current = "WARN";
		}
		return RANK[current] >= RANK[level];
	};
	const write = (level, parts) => {
		if (!enabled(level)) return;
		try {
			out(`[${level}][${scope}] ${parts.map(redact).join(" ")}`);
		} catch {
			// 忽略
		}
	};
	return {
		error: (...parts) => write("ERROR", parts),
		warn: (...parts) => write("WARN", parts),
		info: (...parts) => write("INFO", parts),
		debug: (...parts) => write("DEBUG", parts),
		enabled,
	};
}
