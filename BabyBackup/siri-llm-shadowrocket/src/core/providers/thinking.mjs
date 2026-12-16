/** 回答开头一整段思考：<think>…</think>（也认 thinking / thought / reasoning） */
const THINK_BLOCK = /^\s*<(think|thinking|thought|reasoning)>([\s\S]*?)<\/\1>\s*/i;

/**
 * 第二层过滤：去掉正文开头的思考标签块。只认开头；未闭合的不动，免得吞内容。
 * @param {string} text 模型正文
 * @returns {{text:string,thinking:string}} 去掉思考后的正文与被剥下来的思考
 */
export function stripThinking(text) {
	let rest = String(text ?? "");
	let thinking = "";
	let match = THINK_BLOCK.exec(rest);
	while (match) {
		thinking += match[2];
		rest = rest.slice(match[0].length);
		match = THINK_BLOCK.exec(rest);
	}
	return { text: rest, thinking };
}

/**
 * 合并两层过滤的结果：结构化思考（第一层）+ 标签思考（第二层，可关）。
 * @param {{text:string,thinking?:string}} reply 适配器解析结果
 * @param {boolean} [strip] 是否做第二层过滤（global.stripThinking，默认开）
 */
export function separateThinking(reply, strip = true) {
	const layered = strip ? stripThinking(reply.text) : { text: String(reply.text ?? ""), thinking: "" };
	const thinking = [reply.thinking, layered.thinking].filter(Boolean).join("\n");
	return { ...reply, text: layered.text, thinking };
}
