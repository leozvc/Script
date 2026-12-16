import { getItem, removeItem, setItem } from "../runtime/storage.mjs";
import { utf8ByteLength } from "./bytes.mjs";
import { KEYS, LIMITS } from "./constants.mjs";

const IMAGE_GONE = "[图片：之前发送过一张图片，现在没有保留]";
const stripImages = msgs => msgs.map(m => ({ ...m, parts: (m.parts ?? []).map(p => (p.type === "image" ? { type: "text", text: IMAGE_GONE } : p)) }));

/**
 * 多轮会话缓存（SiriLLMSessions，≤64KB，最多 6 段，每段 ≤24 条 / ≤8000 字，TTL 15 分钟）。
 * 写入方：仅 request 脚本。图片在落盘前替换为文字占位，绝不存二进制。
 */

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

const msgChars = msg => (msg?.parts ?? []).reduce((n, p) => n + (typeof p.text === "string" ? p.text.length : 0), 0);
const totalChars = list => list.reduce((n, m) => n + msgChars(m), 0);

function readAll(now) {
	const raw = getItem(KEYS.SESSIONS, null);
	const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
	return list.filter(item => isObj(item) && typeof item.id === "string" && typeof item.updatedAt === "number" && now - item.updatedAt < LIMITS.SESSION_TTL_MS);
}

/** 裁剪单段消息至条数与字数上限 */
function trimMessages(messages) {
	const clean = stripImages(messages, IMAGE_GONE);
	let list = clean.slice(-LIMITS.SESSION_MAX_MESSAGES);
	while (list.length > 2 && totalChars(list) > LIMITS.SESSION_MAX_CHARS) list.shift();
	if (list.length > 0 && totalChars(list) > LIMITS.SESSION_MAX_CHARS) {
		const last = list[list.length - 1];
		list = [{ role: last.role, parts: [{ type: "text", text: (last.parts.map(p => p.text ?? "").join("\n")).slice(0, LIMITS.SESSION_MAX_CHARS) }] }];
	}
	return list;
}

/**
 * 按 sessionId 读取未过期的会话（含 messages 和 pinnedTarget）。
 * @returns {{id:string,updatedAt:number,pinnedTarget:object|null,messages:object[]}|null}
 */
export function getSession(sessionId, now = Date.now()) {
	if (!sessionId) return null;
	const found = readAll(now).find(item => item.id === sessionId);
	return found ? { id: found.id, updatedAt: found.updatedAt, pinnedTarget: found.pinnedTarget ?? null, messages: Array.isArray(found.messages) ? found.messages : [] } : null;
}

/**
 * 写入一轮成功对话；按条数、字数、段数和整键 64KB 上限自动淘汰旧数据。
 * @param {string} sessionId 会话编号
 * @param {object[]} messages 完整消息数组（或本轮消息）
 * @param {{providerId:string,modelId:string,slot?:string}|null} [pinnedTarget] 会话粘性目标
 */
export function saveSessionTurn(sessionId, messages, pinnedTarget = null, now = Date.now()) {
	if (!sessionId || !Array.isArray(messages) || messages.length === 0) return;
	const rest = readAll(now).filter(item => item.id !== sessionId);
	const entry = {
		id: sessionId,
		updatedAt: now,
		...(pinnedTarget ? { pinnedTarget } : {}),
		messages: trimMessages(messages),
	};
	const next = [entry, ...rest].slice(0, LIMITS.SESSIONS_MAX);
	while (next.length > 1 && utf8ByteLength(JSON.stringify({ sessions: next })) > LIMITS.SESSIONS_MAX_BYTES) next.pop();
	if (utf8ByteLength(JSON.stringify({ sessions: next })) <= LIMITS.SESSIONS_MAX_BYTES) setItem(KEYS.SESSIONS, { sessions: next });
}

/** 清空全部多轮对话缓存 */
export function clearSessions() {
	removeItem(KEYS.SESSIONS);
}
