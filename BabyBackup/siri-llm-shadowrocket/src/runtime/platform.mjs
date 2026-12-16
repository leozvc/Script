/**
 * 宿主识别。本项目只为 Shadowrocket 设计，其余宿主只用于本地测试 / 预览时的兜底。
 * 用 `"key" in globalThis` 判断，避免不可枚举的全局变量漏检（与 @nsnanocat/util 的识别顺序一致）。
 */

/**
 * 当前运行在哪个宿主里。
 * @param {object} [g] 全局对象（测试时注入）
 * @returns {"Shadowrocket"|"Surge"|"Loon"|"Stash"|"Quantumult X"|"Egern"|"Node.js"|"Unknown"} 宿主名
 */
export function detectApp(g = globalThis) {
	const has = key => key in g;
	if (has("$task")) return "Quantumult X";
	if (has("$loon")) return "Loon";
	if (has("$rocket")) return "Shadowrocket";
	if (has("Egern")) return "Egern";
	if (g.$environment?.["surge-version"]) return "Surge";
	if (g.$environment?.["stash-version"]) return "Stash";
	if (g.process?.versions?.node) return "Node.js";
	return "Unknown";
}

/**
 * 是否运行在 Shadowrocket 里。
 * @param {object} [g] 全局对象（测试时注入）
 * @returns {boolean} 是 Shadowrocket 返回 true
 */
export const isShadowrocket = (g = globalThis) => detectApp(g) === "Shadowrocket";

/** 配置缺失时告诉用户去哪里补 */
export const FIX_HINT = "请打开设置面板补上：iOS 设置 > 千问 > 反馈与申诉（或主屏幕上的 Siri 大模型图标）。";
