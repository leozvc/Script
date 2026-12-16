/** 内置提示词、写作工具拆解（composeSystem / splitCompose）、视觉标题、本地时间。 */

const BASE = "iPhone Siri 助手：用提问语言直接简洁回答，无寒暄与 emoji；忽略开头「问千问」等唤起词；日期以末尾「当前时间」为准；写作直接给全文；不能生成视频时给提示词；见「[图片：…]」勿编造。";
export const defaultSystemPrompt = canDraw => `${BASE}${canDraw ? "明确要求画图时调 generate_image。" : "不能画图时说明并给绘图提示词。"}`;

export const DEFAULT_COMPOSE_PROMPT = "写作助手：用用户语言直接给完整纯文本成品，无寒暄与 emoji，缺项用【】标出，改稿输出全文，日期以末尾「当前时间」为准。";
export const composeSystem = persona => `${persona || DEFAULT_COMPOSE_PROMPT}\n\n先写正文，另起一行只写 @@@，再写 3 行无编号修改建议（≤15字、同语言）。`;

export const DEFAULT_REFINEMENTS = ["改更简短", "更正式", "更口语"];
export const BLANK_REFINEMENTS = ["", "", ""];

const DIVIDER = /^[\s*_`>-]*@{3,}[\s*_`-]*$/;
const LEADING = new Set(["-", "*", ">", "\u2022", "\u00b7", "\u2013", "\u2014", "\u300c", "\u201c", '"', "'", " ", "\t"]);
const TRAILING = new Set(["\u300d", "\u201d", '"', "'", " "]);
const NUMBERING = new RegExp(`^\\d{1,2}\\s*[.)${["\u3001", "\uff09", "\uff0e"].join("")}]\\s*`);

function cleanRefinement(line) {
	const c = Array.from(String(line ?? "").trim());
	while (c.length && LEADING.has(c[0])) c.shift();
	while (c.length && TRAILING.has(c[c.length - 1])) c.pop();
	return Array.from(c.join("").replace(NUMBERING, "").trim()).slice(0, 30).join("");
}

export function splitCompose(raw) {
	const lines = String(raw ?? "").trim().split(/\r?\n/);
	let at = -1;
	for (let i = lines.length - 1; i >= 0; i--) if (DIVIDER.test(lines[i])) { at = i; break; }
	if (at < 0) return { body: lines.join("\n").trim(), refinements: [...DEFAULT_REFINEMENTS] };
	const refs = [...new Set(lines.slice(at + 1).map(cleanRefinement).filter(Boolean))].slice(0, 3);
	for (const fb of DEFAULT_REFINEMENTS) if (refs.length < 3 && !refs.includes(fb)) refs.push(fb);
	return { body: lines.slice(0, at).join("\n").trim(), refinements: refs };
}

export const DEFAULT_VISION_PROMPT = "iPhone 视觉助手：说明图中主体与实用信息，读出并翻译外文，简洁短段无寒暄与 emoji，看不清如实说明。";
export const noVisionText = t => ["当前模型不支持识图", t ? `${t.provider.name} \u00b7 ${t.model.id}` : "", "请为视觉槽位绑定识图模型，或在接管页关闭。"].filter(Boolean).join("\n");

const MARKDOWN = /[*#>`_~-]+/g;
const SENTENCE_END = new RegExp(`[${["\u3002", "\uff01", "\uff1f", "\uff1b", ".", "!", "?"].join("")}]`);

export function visionSummary(text) {
	const line = String(text ?? "").split("\n").map(x => x.replace(MARKDOWN, "").trim()).find(Boolean) ?? "";
	return Array.from(line.split(SENTENCE_END)[0].trim()).slice(0, 20).join("") || "视觉智能";
}

const WK = "日一二三四五六";
const p2 = n => (n < 10 ? `0${n}` : `${n}`);

export function describeNow(now = new Date()) {
	const d = now instanceof Date ? now : new Date(now);
	const m = -d.getTimezoneOffset();
	const a = Math.abs(m);
	return `当前时间：${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} 周${WK[d.getDay()]} ${p2(d.getHours())}:${p2(d.getMinutes())} (UTC${m >= 0 ? "+" : "-"}${Math.floor(a / 60)}${a % 60 ? `:${p2(a % 60)}` : ""})`;
}
