import { randomHex } from "./bytes.mjs";

/**
 * Siri（千问协议）的请求解析与伪流式 SSE 响应生成。
 * 严格对齐原版 siri-llm `src/siri.mjs`（格式依据 2026-11-05 的真实抓包样本：对话、看图、画图、撰写、视觉智能）。
 *
 * 内部消息格式：{ role: "user"|"assistant", parts: ({type:"text",text} | {type:"image",mime,data})[] }
 * Shadowrocket 的 http-request 脚本只能一次性返回完整响应，所以 SSE 是「全量缓冲后切片」的伪流式。
 *
 * 注意：源码里的中文都放在字符串里再拼正则（打包后为纯 ASCII 转义），不写在正则字面量里。
 */

/** 响应结束时的 model 字段：沿用真实服务端的值 */
export const SIRI_MODEL_ID = "qwenapp-apple-tqa";
/** 画图响应结束时的 model 字段 */
export const SIRI_IMAGE_MODEL_ID = "zaodian";
/** 视觉智能响应结束时的 model 字段 */
export const SIRI_VISION_MODEL_ID = "qwenapp-apple-vqa-siri";

/** 响应头 */
export const SSE_HEADERS = Object.freeze({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });

/** 图片被剥掉时替换成的说明 */
export const IMAGE_NOTICE = "[图片：当前模型不支持识图，看不到图片内容]";
/** 追问前文里之前发过的图片换成这句 */
export const IMAGE_GONE = "[图片：之前发送过一张图片，现在没有保留]";

/**
 * 判断请求是 Siri 对话还是写作工具「撰写」。两个信号（content_property、response_configuration_group_id）任一指向撰写即算撰写。
 * @param {object} body 请求体 JSON
 * @returns {{mode:"chat"|"compose",contentKey:string}} 种类与放正文的键
 */
export function detectRequest(body) {
	const key = body?.response_format?.json_schema?.content_property;
	const group = String(body?.configuration?.response_configuration_group_id ?? "");
	const compose = /^compose/i.test(group) || (typeof key === "string" && key !== "" && key !== "content");
	return { mode: compose ? "compose" : "chat", contentKey: typeof key === "string" && key ? key : compose ? "body" : "content" };
}

/**
 * 按 User-Agent 开头认出是哪个功能（版本号不管）；认不出时看 response_configuration_group_id；都认不出按 Siri 对话。
 * 抓包：视觉智能 UA 以 VisualIntelligence 开头、group 为 siri.visualIntelligenceCamera；撰写 UA 以 WritingTools 开头、group 为 compose_none。
 * @param {string} ua User-Agent
 * @param {object} body 请求体 JSON
 * @returns {"chat"|"compose"|"vision"} 功能
 */
export function identifyFeature(ua, body) {
	const agent = String(ua ?? "").trim();
	if (/^VisualIntelligence/i.test(agent)) return "vision";
	if (/^WritingTools/i.test(agent)) return "compose";
	const group = String(body?.configuration?.response_configuration_group_id ?? "");
	if (/visualIntelligence/i.test(group)) return "vision";
	if (/^compose/i.test(group)) return "compose";
	if (detectRequest(body).mode === "compose") return "compose";
	return "chat";
}

/**
 * 客户端带回来的「之前的回答」可能是我们返回过的 JSON，还原成正文；只有形状完全对得上的才还原。
 * @param {string} text 之前的回答
 * @returns {string} 正文
 */
function unwrapReply(text) {
	if (!text.trimStart().startsWith("{")) return text;
	try {
		const json = JSON.parse(text);
		const ours = typeof json?.body === "string" ? Array.isArray(json.refinements) : typeof json?.content === "string" && (Array.isArray(json.suggestions) || typeof json.summary === "string");
		return ours ? (json.body ?? json.content) : text;
	} catch {
		return text;
	}
}

const NAMES = ["通义千问", "千问", "Qwen"].join("|");
const WAKE = new RegExp(`^\\s*(?:${["嘿", "hey", "hi"].join("|")})\\s*siri[,，、\\s]*`, "i");
const ROUTE_VERB = new RegExp(
	`^(?:${["帮我", "帮忙", "麻烦", "请", "替我", "给我", "你"].join("|")})?(?:去|来)?(?:${["问问", "问一下", "问下", "问", "请教", "询问", "告诉", "让", "叫", "请", "用", "找", "跟", "对"].join("|")})\\s*(?:${NAMES})(?:大模型)?(?:一下|下|吧|呀|啊)?[,，、:：\\s]*(?:帮我|给我|替我|来|去)?\\s*`,
	"i",
);
const ROUTE_NAME = new RegExp(`^(?:${NAMES})(?:大模型)?(?:[,，、:：]\\s*|(?:帮我|帮忙|给我|替我)\\s*[,，、:：]?\\s*)`, "i");

/**
 * 去掉开头的「嘿 Siri」和「问千问」「让千问」这类唤起说法；把千问当话题的句子不动；去掉后为空则保持原样。
 * @param {string} text 转写出来的原话
 * @returns {string} 清理后的话
 */
export function cleanSpeech(text) {
	const noWake = text.replace(WAKE, "").trimStart();
	const route = ROUTE_VERB.exec(noWake) ?? ROUTE_NAME.exec(noWake);
	return (route ? noWake.slice(route[0].length) : noWake).trim() || noWake.trim() || text.trim();
}

/**
 * 解析 data URL 形式的图片（不复制 base64 内容之外的东西）。
 * @param {string} url data:image/jpeg;base64,...
 * @returns {{type:"image",mime:string,data:string}|null} 不是 base64 data URL 时为 null
 */
function parseDataUrl(url) {
	if (!url.startsWith("data:")) return null;
	const comma = url.indexOf(",");
	if (comma < 0) return null;
	const meta = url.slice(5, comma);
	if (!/;base64$/i.test(meta)) return null;
	let mime = meta.slice(0, -7).toLowerCase() || "image/jpeg";
	if (mime === "image/jpg") mime = "image/jpeg";
	return { type: "image", mime, data: url.slice(comma + 1) };
}

/**
 * 请求体里的 input → 内部消息。
 * @param {object} body 请求体 JSON
 * @param {{clean?:boolean}} [options] clean 为 false 时不清理用户原话（撰写、视觉智能）
 * @returns {{role:string,parts:object[]}[]} 消息
 */
export function parseSiriRequest(body, { clean = true } = {}) {
	const messages = [];
	for (const item of Array.isArray(body?.input) ? body.input : []) {
		if (item?.type !== "message" || !item.message) continue;
		const { role, content } = item.message;
		const parts = [];
		for (const part of typeof content === "string" ? [{ text: content }] : Array.isArray(content) ? content : []) {
			if (part?.type === "image_url") {
				const image = typeof part.image_url?.url === "string" ? parseDataUrl(part.image_url.url) : null;
				if (image) parts.push(image);
			} else if (typeof part?.text === "string" && part.text.trim()) {
				const value = role === "assistant" ? unwrapReply(part.text) : clean ? cleanSpeech(part.text) : part.text;
				if (value.trim()) parts.push({ type: "text", text: value });
			}
		}
		if (parts.length) messages.push({ role: role === "assistant" ? "assistant" : "user", parts });
	}
	return messages;
}

/**
 * 把所有图片换成文字说明。
 * @param {{role:string,parts:object[]}[]} messages 消息
 * @param {string} [notice] 替换文字
 * @returns {{role:string,parts:object[]}[]} 新数组
 */
export function stripImages(messages, notice = IMAGE_NOTICE) {
	return messages.map(m => ({ ...m, parts: m.parts.map(p => (p.type === "image" ? { type: "text", text: notice } : p)) }));
}

/**
 * 追问地址里的会话号。
 * @param {string|undefined} url 请求地址
 * @returns {string} 会话号；首问时为空串
 */
export function sessionIdOf(url) {
	return /\/v1\/sessions\/([^/?#]+)\/responses(?:[?#]|$)/.exec(String(url ?? ""))?.[1] ?? "";
}

/**
 * 最后一条用户消息里的第一行文字（不用 ES2023 的 findLast）。
 * @param {{role:string,parts:object[]}[]} messages 消息
 * @returns {string} 用户说的话
 */
export function userText(messages) {
	let last;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") {
			last = messages[i];
			break;
		}
	}
	const spoken = last?.parts.find(p => p.type === "text" && !p.text.startsWith("[图片："))?.text ?? "";
	return (spoken && cleanSpeech(spoken)).split("\n")[0].trim();
}

/**
 * 响应里的 summary：最后一句用户话的前 20 个字符。
 * @param {{role:string,parts:object[]}[]} messages 消息
 * @returns {string} 标题
 */
export function deriveSummary(messages) {
	return Array.from(userText(messages)).slice(0, 20).join("") || "对话";
}

/**
 * 只看结构的请求体（长字符串折叠），用于 DEBUG 日志。
 * @param {unknown} value 任意 JSON
 * @returns {unknown} 结构相同的副本
 */
export function describeShape(value) {
	if (typeof value === "string") return value.length > 24 ? `${value.slice(0, 12)}…<长度 ${value.length}>` : value;
	if (Array.isArray(value)) return value.map(describeShape);
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, describeShape(v)]));
	return value;
}

/**
 * 按字符（不是 UTF-16 码元）切分文本，避免切坏表情符号。
 * @param {string} text 文本
 * @param {number} size 每段字符数
 * @returns {string[]} 片段
 */
export function splitText(text, size) {
	const chars = Array.from(text);
	const chunks = [];
	for (let i = 0; i < chars.length; i += size) chunks.push(chars.slice(i, i + size).join(""));
	return chunks;
}

const E = {
	sessionCreated: "session.created",
	responseCreated: "session.response.created",
	choiceAdded: "session.response.choices[].added",
	itemAdded: "session.response.choices[].items[].added",
	contentAdded: "session.response.choices[].items[].message.content[].added",
	delta: "session.response.choices[].items[].message.content[].text.value.delta",
	valueDone: "session.response.choices[].items[].message.content[].text.value.done",
	contentDone: "session.response.choices[].items[].message.content[].done",
	itemDone: "session.response.choices[].items[].done",
	choiceCompleted: "session.response.choices[].completed",
	choiceDone: "session.response.choices[].done",
	responseDone: "session.response.done",
	imageInProgress: "session.response.choices[].items[].image_generator_call.in_progress",
	imagePrompt: "session.response.choices[].items[].image_generator_call.prompt.done",
	imageGenerating: "session.response.choices[].items[].image_generator_call.generating",
	imageAdded: "session.response.choices[].items[].image_generator_call.images[].added",
	imageCompleted: "session.response.choices[].items[].image_generator_call.completed",
};

/** 一个 SSE 帧：载荷双重包装 {"<事件名>": 载荷, "type": "<事件名>"} */
const frame = (name, payload) => `event: ${name}\ndata: ${JSON.stringify({ [name]: payload, type: name })}\n\n`;
/** JSON 字符串内部转义（不含两端引号） */
const escapeInner = text => JSON.stringify(text).slice(1, -1);
/** UUID v4 样式的标识符（JSC 不保证有 crypto.randomUUID） */
const randomUUID = () => `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${randomHex(3)}-${randomHex(12)}`;
const text = value => ({ text: { annotations: [], value }, type: "text" });
const messageItem = content => ({ type: "message", message: { role: "assistant", content } });

/**
 * 新会话号。
 * @param {() => string} [uuid] 测试注入
 * @returns {string} sess_ 加 UUID
 */
export const newSessionId = (uuid = randomUUID) => `sess_${uuid()}`;

/**
 * 所有响应共用的外壳。追问（resumed）时开头不发 session.created。
 * @param {{continueUrl:string,now:()=>number,uuid:()=>string,session?:{id:string,resumed:boolean}}} options 参数
 * @returns {{opening:()=>string,closing:(output:object[],model:string)=>string}} 开头与结尾
 */
function envelope({ continueUrl, now, uuid, session }) {
	const sessionId = session?.id ?? newSessionId(uuid);
	const responseId = `resp_${uuid().replace(/-/g, "")}`;
	const choiceId = `choice_${uuid()}`;
	const createdAt = now();
	const created = () =>
		frame(E.sessionCreated, {
			expires_at: createdAt + 600,
			expires_after: { seconds: 600, anchor: "last_active_at" },
			last_active_at: createdAt,
			created_at: createdAt,
			id: sessionId,
			object: "session",
		});
	return {
		opening: () =>
			(session?.resumed ? "" : created()) +
			frame(E.responseCreated, { notices: [], session_id: sessionId, created_at: createdAt, model: SIRI_MODEL_ID, id: responseId, choices: [], object: "session.response" }) +
			frame(E.choiceAdded, { index: 0, choice: { output: [], id: choiceId, continue_url: continueUrl, status: "incomplete" } }),
		closing: (output, model) => {
			const completed = { output, moderation: [], id: choiceId, continue_url: continueUrl, status: "completed" };
			return (
				frame(E.choiceCompleted, { index: 0, choice: completed }) +
				frame(E.choiceDone, { index: 0, choice: completed }) +
				frame(E.responseDone, { notices: [], session_id: sessionId, created_at: now(), model, id: responseId, choices: [completed], object: "session.response" })
			);
		},
	};
}

/**
 * 文字回答的事件生成器。全部 delta 拼起来是 {"content":"…","suggestions":["","",""],"summary":"…"}；
 * 撰写用 contentKey 换掉正文键、rest 换掉其余成员。
 * @param {{continueUrl:string,summary?:string,contentKey?:string,rest?:string,model?:string,session?:{id:string,resumed:boolean},now?:()=>number,uuid?:()=>string}} options 参数
 * @returns {{start:()=>string,delta:(chunk:string)=>string,finish:()=>string}} 生成器
 */
export function createSiriResponse({ continueUrl, summary, contentKey = "content", rest, model = SIRI_MODEL_ID, session, now = () => Math.floor(Date.now() / 1000), uuid = randomUUID }) {
	const shell = envelope({ continueUrl, now, uuid, session });
	const head = `{${JSON.stringify(contentKey)}:"`;
	const members = rest ?? `, "suggestions":["", "", ""], "summary": ${JSON.stringify(summary ?? "")}`;
	let full = "";
	let started = false;
	const deltaFrame = fragment => {
		full += fragment;
		return frame(E.delta, { item_index: 0, choice_index: 0, content_index: 0, delta: fragment });
	};
	return {
		start: () => shell.opening() + frame(E.itemAdded, { choice_index: 0, item: messageItem([]), index: 0 }) + frame(E.contentAdded, { item_index: 0, choice_index: 0, index: 0, content: text("") }),
		delta(chunk) {
			const prefix = started ? "" : head;
			started = true;
			return deltaFrame(prefix + escapeInner(chunk));
		},
		finish() {
			const tail = `${started ? "" : head}"${members}}`;
			started = true;
			const tailFrame = deltaFrame(tail);
			return (
				tailFrame +
				frame(E.valueDone, { item_index: 0, choice_index: 0, content_index: 0, value: full }) +
				frame(E.contentDone, { item_index: 0, choice_index: 0, index: 0, content: text(full) }) +
				frame(E.itemDone, { choice_index: 0, item: messageItem([text(full)]), index: 0 }) +
				shell.closing([messageItem([text(full)])], model)
			);
		},
	};
}

/**
 * 完整的文字响应体（Siri 对话 / 视觉智能 / 错误说明都走它）。
 * @param {{text:string,continueUrl:string,summary:string,model?:string,session?:{id:string,resumed:boolean},chunkSize?:number,now?:()=>number,uuid?:()=>string}} options 参数
 * @returns {string} SSE 文本
 */
export function buildSiriBody({ text: answer, continueUrl, summary, model, session, chunkSize = 40, now, uuid }) {
	const siri = createSiriResponse({ continueUrl, summary, model, session, ...(now && { now }), ...(uuid && { uuid }) });
	return siri.start() + splitText(String(answer ?? ""), chunkSize).map(chunk => siri.delta(chunk)).join("") + siri.finish();
}

/**
 * 写作工具（撰写）的响应体：JSON 是 {"body":"正文","refinements":[三条]}。
 * @param {{text:string,refinements:string[],continueUrl:string,contentKey?:string,session?:{id:string,resumed:boolean},chunkSize?:number,now?:()=>number,uuid?:()=>string}} options 参数
 * @returns {string} SSE 文本
 */
export function buildComposeBody({ text: body, refinements, continueUrl, contentKey = "body", session, chunkSize = 40, now, uuid }) {
	const three = [...(Array.isArray(refinements) ? refinements : []), "", "", ""].slice(0, 3).map(item => String(item ?? ""));
	const rest = `, "refinements":[${three.map(item => JSON.stringify(item)).join(", ")}]`;
	const siri = createSiriResponse({ continueUrl, contentKey, rest, session, ...(now && { now }), ...(uuid && { uuid }) });
	return siri.start() + splitText(String(body ?? ""), chunkSize).map(chunk => siri.delta(chunk)).join("") + siri.finish();
}

/**
 * 画图响应体：item 0 是 image_generator_call（排队 → 生成 → 完成），item 1 是图片 + 文字说明。
 * @param {{url:string,width:number,height:number,prompt:string,caption:string,summary:string,continueUrl:string,session?:{id:string,resumed:boolean},now?:()=>number,uuid?:()=>string}} options 参数
 * @returns {string} SSE 文本
 */
export function buildSiriImageBody({ url, width, height, prompt, caption, summary, continueUrl, session, now = () => Math.floor(Date.now() / 1000), uuid = randomUUID }) {
	const shell = envelope({ continueUrl, now, uuid, session });
	const call = (status, fields) => ({ type: "image_generator_call", image_generator_call: { ...fields, status } });
	const finished = call("completed", { tool_name: "image_generator", images: [{ url }], prompt });
	const image = { type: "image_generator_image", image_generator_image: { width, prompt, url, height } };
	const json = JSON.stringify({ content: caption, suggestions: ["", "", ""], summary });
	const message = messageItem([image, text(json)]);
	return (
		shell.opening() +
		frame(E.itemAdded, { choice_index: 0, item: call("completed", { images: [], prompt: "" }), index: 0 }) +
		frame(E.imageInProgress, { item_index: 0, choice_index: 0, item: call("in_progress", { images: [], prompt: "" }) }) +
		frame(E.imagePrompt, { item_index: 0, choice_index: 0, prompt }) +
		frame(E.imageGenerating, { item_index: 0, choice_index: 0, item: call("generating", { images: [], prompt }) }) +
		frame(E.imageAdded, { item_index: 0, image: { url }, choice_index: 0, index: 0 }) +
		frame(E.imageCompleted, { item_index: 0, choice_index: 0, item: finished }) +
		frame(E.itemDone, { choice_index: 0, item: finished, index: 0 }) +
		frame(E.itemAdded, { choice_index: 0, item: messageItem([]), index: 1 }) +
		frame(E.contentAdded, { item_index: 1, choice_index: 0, index: 0, content: image }) +
		frame(E.contentDone, { item_index: 1, choice_index: 0, index: 0, content: image }) +
		frame(E.contentAdded, { item_index: 1, choice_index: 0, index: 1, content: text("") }) +
		frame(E.delta, { item_index: 1, choice_index: 0, content_index: 1, delta: json }) +
		frame(E.valueDone, { item_index: 1, choice_index: 0, content_index: 1, value: json }) +
		frame(E.contentDone, { item_index: 1, choice_index: 0, index: 1, content: text(json) }) +
		frame(E.itemDone, { choice_index: 0, item: message, index: 1 }) +
		shell.closing([finished, message], SIRI_IMAGE_MODEL_ID)
	);
}

/**
 * 一站式读请求：解析 JSON、认出功能与返回格式、取出消息与会话号。看不懂时返回 null（调用方应原样放行）。
 * @param {string|object|undefined} raw `$request.body`
 * @param {Record<string,string>|undefined} headers `$request.headers`
 * @param {string} [url] `$request.url`
 * @returns {{body:object,messages:object[],mode:"chat"|"compose",contentKey:string,feature:"chat"|"compose"|"vision",sessionId:string}|null} 解析结果
 */
export function readSiriRequest(raw, headers, url) {
	try {
		const body = typeof raw === "string" ? JSON.parse(raw) : raw;
		if (!body || typeof body !== "object") return null;
		let ua = "";
		for (const key of Object.keys(headers ?? {})) if (key.toLowerCase() === "user-agent") ua = String(headers[key] ?? "");
		const { mode, contentKey } = detectRequest(body);
		const feature = identifyFeature(ua, body);
		const messages = parseSiriRequest(body, { clean: feature === "chat" });
		if (!messages.length) return null;
		return { body, messages, mode, contentKey, feature, sessionId: sessionIdOf(url) };
	} catch {
		return null;
	}
}
