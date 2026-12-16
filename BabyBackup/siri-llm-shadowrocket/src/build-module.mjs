import { DOMAINS, LIMITS, PATTERNS } from "./core/constants.mjs";

/**
 * 生成 Shadowrocket 专属模块（Siri.LLM.shadowrocket.sgmodule）。
 *
 * 严格遵守 RA §2 规范：
 * - 仅 3 个真实 MITM 域名，无虚构域名；
 * - 5 个 http-request 脚本入口（request / account / image / page / web），page 与 web 正则互斥；
 * - 彻底剥离 Surge 专有语法：无 [Panel]、无 engine=webview、无 #!arguments / {{{...}}}、无自定义策略组硬编码。
 */

const NAME = "Siri 大模型 (Shadowrocket)";
const DESC = "专为 Shadowrocket 优化的 Siri / Apple Intelligence 多厂商自定义 LLM 代理。支持对话、追问、写作工具、视觉智能与轻量生图，通过 Web 控制台无缝切换厂商与模型（入口：iOS 设置 > 千问 > 反馈与申诉）。安装前请禁用原版 Siri 大模型模块。";
const AUTHOR = "siri-llm-shadowrocket";
const HOSTS = [DOMAINS.SIRI_HOST, DOMAINS.OAUTH_HOST, DOMAINS.IMAGE_HOST];

/** 五个脚本入口定义 */
export const SHADOWROCKET_HOOKS = Object.freeze([
	{ name: "request", pattern: PATTERNS.request, requiresBody: true, maxSize: LIMITS.REQUEST_MAX_BODY, timeout: LIMITS.HOOK_TIMEOUT_SEC.request },
	{ name: "account", pattern: PATTERNS.account, timeout: LIMITS.HOOK_TIMEOUT_SEC.account },
	{ name: "image", pattern: PATTERNS.image, binaryBodyMode: true, timeout: LIMITS.HOOK_TIMEOUT_SEC.image },
	{ name: "page", pattern: PATTERNS.page, timeout: LIMITS.HOOK_TIMEOUT_SEC.page },
	{ name: "web", pattern: PATTERNS.web, requiresBody: true, maxSize: LIMITS.WEB_MAX_BODY, timeout: LIMITS.HOOK_TIMEOUT_SEC.web },
]);

/**
 * 拼接脚本地址。
 * @param {string} scriptBase 网址前缀（为空时返回文件名）
 * @param {string} cacheBust 可选缓存破坏参数（如局域网调试时间戳）
 * @returns {(name:string) => string} 地址函数
 */
const scriptUrl = (scriptBase, cacheBust) => name => {
	const file = `SiriLLM.${name}.js`;
	const base = scriptBase ? `${scriptBase.replace(/\/+$/, "")}/${file}` : file;
	return cacheBust ? `${base}?v=${encodeURIComponent(cacheBust)}` : base;
};

/**
 * 图标地址：脚本前缀以 /dist 结尾时换成 /docs/icon.png，否则省略。
 * @param {string} scriptBase 网址前缀
 * @returns {string} 图标地址或空串
 */
const iconUrl = scriptBase => (/\/dist\/*$/.test(scriptBase) ? scriptBase.replace(/\/dist\/*$/, "/docs/icon.png") : "");

/**
 * 生成 Shadowrocket `.sgmodule` 文本。
 * @param {{version:string,date:string,scriptBase?:string,cacheBust?:string}} options 构建参数
 * @returns {string} 模块文件内容
 */
export function renderShadowrocket({ version, date, scriptBase = "", cacheBust = "" }) {
	const at = scriptUrl(scriptBase, cacheBust);
	const icon = iconUrl(scriptBase);
	const scripts = SHADOWROCKET_HOOKS.map(hook => {
		const parts = [
			"type=http-request",
			`pattern=${hook.pattern}`,
			`script-path=${at(hook.name)}`,
			...(hook.requiresBody ? ["requires-body=true", `max-size=${hook.maxSize}`] : []),
			...(hook.binaryBodyMode ? ["binary-body-mode=1"] : []),
			`timeout=${hook.timeout}`,
		];
		return `SiriLLM.${hook.name} = ${parts.join(",")}`;
	});

	return [
		`#!name=${NAME}`,
		`#!desc=${DESC}`,
		`#!author=${AUTHOR}`,
		"#!system=ios",
		"#!category=AI",
		`#!version=${version}`,
		`#!date=${date}`,
		...(icon ? [`#!icon=${icon}`] : []),
		"",
		"[Script]",
		...scripts,
		"",
		"[MITM]",
		`hostname = %APPEND% ${HOSTS.join(", ")}`,
		"",
	].join("\n");
}
