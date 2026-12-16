import { sha256Hex, sameText } from "./sha256.mjs";

/**
 * 控制台与快捷指令的鉴权（page 与 web 两个入口共用）。
 *
 * 所有状态都在单键 `SiriLLMAuth`（≤ 4 KB，严禁导出）：
 * { panel:{token,t}, bootstrap:{code,t}, unlock:{ticket,t},
 *   shortcut:{hash,hint,enabled,createdAt,lastUsedAt,failCount},
 *   pin:{enabled,salt,hash,failCount,lockedUntil}, pool }
 * 写入规则：写前重读、只改自己负责的子字段。
 *
 * 威胁模型：Fetch Metadata（Sec-Fetch-* / Origin）只防浏览器里的恶意网页；
 * 本机 App 与局域网代理客户端可以伪造这些头，能挡住它们的只有 PIN（以及关闭小火箭「允许局域网连接」）。
 */

export const ORIGIN = "https://oauth2-open.qianwen.com";
export const AUTH_KEY = "SiriLLMAuth";
export const TTL = { session: 2 * 60 * 60 * 1000, renew: 5 * 60 * 1000, bootstrap: 60 * 1000, unlock: 5 * 60 * 1000, pinLock: 5 * 60 * 1000 };
export const PIN_MAX_FAILS = 5;
const PIN_ROUNDS = 2000;
const HEX = /^[0-9a-f]+$/;

/**
 * 读请求头（大小写不敏感）。
 * @param {Record<string,string>|undefined} headers 请求头
 * @param {string} name 头名
 * @returns {string} 值，没有时为空串
 */
export const headerOf = (headers, name) => {
	const lower = name.toLowerCase();
	for (const key of Object.keys(headers ?? {})) if (key.toLowerCase() === lower) return String(headers[key] ?? "");
	return "";
};

/**
 * 页面导航是否满足「条件 (b)」：Sec-Fetch-Mode 为 navigate，且 Sec-Fetch-Site 为 none 或 same-origin。
 * @param {Record<string,string>} headers 请求头
 * @returns {boolean} 满足返回 true
 */
export function isTrustedNavigation(headers) {
	const site = headerOf(headers, "sec-fetch-site").toLowerCase();
	return headerOf(headers, "sec-fetch-mode").toLowerCase() === "navigate" && (site === "none" || site === "same-origin");
}

/** 是否明确来自别的网站 */
export const isCrossSite = headers => headerOf(headers, "sec-fetch-site").toLowerCase() === "cross-site";

/**
 * API 请求的 Fetch Metadata 检查：有 Sec-Fetch-Site 时必须 same-origin；有 Origin 时必须正好是控制台源。
 * 快捷指令（URLSession）两者都不带，可以通过。
 * @param {Record<string,string>} headers 请求头
 * @returns {boolean} 通过返回 true
 */
export function apiMetaAllowed(headers) {
	const site = headerOf(headers, "sec-fetch-site").toLowerCase();
	if (site && site !== "same-origin") return false;
	const origin = headerOf(headers, "origin");
	return !origin || origin === ORIGIN;
}

/**
 * 供 page 入口使用的精简鉴权器（不包含 PIN 校验与 Shortcut 逻辑，缩小 SiriLLM.page.js 体积）。
 * 与 createAuth 共用同一套 SiriLLMAuth 存储结构与熵池。
 */
export function createPageAuth(storage, { now = () => Date.now(), random = globalThis.crypto } = {}) {
	let counter = 0;
	const read = () => {
		const v = storage.getItem(AUTH_KEY, null);
		return v && typeof v === "object" && !Array.isArray(v) ? v : {};
	};
	const writeField = (f, v) => {
		const next = { ...read() };
		if (v === undefined) delete next[f];
		else next[f] = v;
		storage.setItem(AUTH_KEY, next);
	};
	const alive = (e, ttl) => Boolean(e && typeof e.t === "number" && now() - e.t >= 0 && now() - e.t < ttl);
	function rand(bytes = 16) {
		let nat = "";
		try {
			if (typeof random?.getRandomValues === "function") nat = Array.from(random.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
		} catch {}
		const pool = read().pool ?? "";
		const out = sha256Hex(`${pool}|${++counter}|${now()}|${Math.random()}|${Math.random()}|${nat}`);
		writeField("pool", sha256Hex(`${out}|${pool}|roll`));
		return out.slice(0, Math.min(64, bytes * 2));
	}
	return {
		rand,
		pinEnabled: () => read().pin?.enabled === true,
		issueBootstrap() {
			const code = rand(16);
			writeField("bootstrap", { code, t: now() });
			return code;
		},
		consumeBootstrap(code) {
			const saved = read().bootstrap;
			if (!saved) return false;
			const ok = typeof code === "string" && alive(saved, TTL.bootstrap) && sameText(code, saved.code);
			if (ok) writeField("bootstrap", undefined);
			return ok;
		},
		issueSession() {
			const saved = read().panel;
			if (alive(saved, TTL.session) && typeof saved.token === "string") {
				writeField("panel", { token: saved.token, t: now() });
				return saved.token;
			}
			const token = rand(16);
			writeField("panel", { token, t: now() });
			return token;
		},
		issueUnlock() {
			const ticket = rand(16);
			writeField("unlock", { ticket, t: now() });
			return ticket;
		},
	};
}

/**
 * 创建鉴权器。
 * @param {{getItem:Function,setItem:Function}} storage 存储（RA 的 runtime/storage）
 * @param {{now?:()=>number,random?:{getRandomValues?:Function}}} [options] now 与原生随机源（测试可注入）
 * @returns {object} 鉴权方法集合
 */
export function createAuth(storage, { now = () => Date.now(), random = globalThis.crypto } = {}) {
	let counter = 0;
	const read = () => {
		const value = storage.getItem(AUTH_KEY, null);
		return value && typeof value === "object" && !Array.isArray(value) ? value : {};
	};
	/** 写前重读，只改 field 这一个子字段 */
	const writeField = (field, value) => {
		const next = { ...read() };
		if (value === undefined) delete next[field];
		else next[field] = value;
		storage.setItem(AUTH_KEY, next);
	};

	/** 把外部熵（浏览器带来的 32 字节 hex）混进熵池 */
	function mixEntropy(hex) {
		if (typeof hex !== "string" || hex.length < 16 || hex.length > 128 || !HEX.test(hex)) return;
		writeField("pool", sha256Hex(`${read().pool ?? ""}|${hex}|${now()}`));
	}

	/**
	 * 生成随机十六进制串：SHA-256(熵池 | 计数器 | 时间 | Math.random | 原生随机数)。
	 * @param {number} [bytes] 字节数（≤ 32）
	 * @returns {string} 十六进制
	 */
	function rand(bytes = 16) {
		let native = "";
		try {
			if (typeof random?.getRandomValues === "function") native = Array.from(random.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
		} catch {}
		const pool = read().pool ?? "";
		const out = sha256Hex(`${pool}|${++counter}|${now()}|${Math.random()}|${Math.random()}|${native}`);
		// 熵池向前滚动，不重复用同一状态
		writeField("pool", sha256Hex(`${out}|${pool}|roll`));
		return out.slice(0, Math.min(64, bytes * 2));
	}

	const alive = (entry, ttl) => Boolean(entry && typeof entry.t === "number" && now() - entry.t >= 0 && now() - entry.t < ttl);

	// ---- 一次性 bootstrap code（/gateway/oauth/banned 签发，60 秒单次） ----
	function issueBootstrap() {
		const code = rand(16);
		writeField("bootstrap", { code, t: now() });
		return code;
	}
	function consumeBootstrap(code) {
		const saved = read().bootstrap;
		if (!saved) return false;
		const ok = typeof code === "string" && alive(saved, TTL.bootstrap) && sameText(code, saved.code);
		if (ok) writeField("bootstrap", undefined);
		return ok;
	}

	// ---- 会话 Token（2 小时滑动，只内联在 nonce 脚本里） ----
	function issueSession() {
		const saved = read().panel;
		if (alive(saved, TTL.session) && typeof saved.token === "string") {
			writeField("panel", { token: saved.token, t: now() });
			return saved.token;
		}
		const token = rand(16);
		writeField("panel", { token, t: now() });
		return token;
	}
	function checkSession(token) {
		const saved = read().panel;
		if (!alive(saved, TTL.session) || !sameText(token, saved.token)) return false;
		if (now() - saved.t > TTL.renew) writeField("panel", { token: saved.token, t: now() });
		return true;
	}
	const revokeSession = () => writeField("panel", undefined);

	// ---- unlock 票据（启用 PIN 时代替会话下发，只能调用 auth/unlock） ----
	function issueUnlock() {
		const ticket = rand(16);
		writeField("unlock", { ticket, t: now() });
		return ticket;
	}
	const checkUnlock = ticket => {
		const saved = read().unlock;
		return alive(saved, TTL.unlock) && sameText(ticket, saved.ticket);
	};
	const clearUnlock = () => writeField("unlock", undefined);

	// ---- PIN（唯一能挡住本机/局域网攻击者的因素；限流锁定只用于 PIN） ----
	const pinHash = (salt, pin) => {
		let h = sha256Hex(`${salt}|${pin}`);
		for (let i = 0; i < PIN_ROUNDS; i++) h = sha256Hex(`${h}${salt}`);
		return h;
	};
	const validPin = pin => typeof pin === "string" && /^\d{4,6}$/.test(pin);
	const pinEnabled = () => read().pin?.enabled === true;

	/**
	 * 校验 PIN。连续 5 次失败锁 5 分钟。
	 * @param {unknown} pin 用户输入
	 * @returns {{ok:true}|{ok:false,code:"PIN_LOCKED"|"PIN_INVALID",retryAfter?:number}} 结果
	 */
	function verifyPin(pin) {
		const saved = read().pin;
		if (!saved?.enabled) return { ok: false, code: "PIN_INVALID" };
		if (typeof saved.lockedUntil === "number" && now() < saved.lockedUntil) return { ok: false, code: "PIN_LOCKED", retryAfter: Math.ceil((saved.lockedUntil - now()) / 1000) };
		if (validPin(pin) && sameText(pinHash(saved.salt, pin), saved.hash)) {
			if (saved.failCount) writeField("pin", { ...saved, failCount: 0, lockedUntil: 0 });
			return { ok: true };
		}
		const fails = (saved.failCount ?? 0) + 1;
		const locked = fails >= PIN_MAX_FAILS;
		writeField("pin", { ...saved, failCount: locked ? 0 : fails, lockedUntil: locked ? now() + TTL.pinLock : 0 });
		return locked ? { ok: false, code: "PIN_LOCKED", retryAfter: TTL.pinLock / 1000 } : { ok: false, code: "PIN_INVALID" };
	}

	/**
	 * 设置或修改 PIN。已启用时必须先通过旧 PIN 校验。
	 * @param {string} newPin 4–6 位数字
	 * @param {string} [oldPin] 旧 PIN
	 * @returns {{ok:boolean,code?:string,error?:string}} 结果
	 */
	function setPin(newPin, oldPin) {
		if (!validPin(newPin)) return { ok: false, code: "VALIDATION_ERROR", error: "PIN 需为 4 到 6 位数字。" };
		if (pinEnabled()) {
			const check = verifyPin(oldPin);
			if (!check.ok) return { ok: false, code: check.code, error: check.code === "PIN_LOCKED" ? "PIN 已锁定，请稍后再试。" : "原 PIN 不对。" };
		}
		const salt = rand(16);
		writeField("pin", { enabled: true, salt, hash: pinHash(salt, newPin), failCount: 0, lockedUntil: 0 });
		return { ok: true };
	}
	function clearPin(pin) {
		const check = verifyPin(pin);
		if (!check.ok) return { ok: false, code: check.code, error: check.code === "PIN_LOCKED" ? "PIN 已锁定，请稍后再试。" : "PIN 不对。" };
		writeField("pin", { enabled: false });
		return { ok: true };
	}

	// ---- Shortcut Token（浏览器生成，服务端只存 SHA-256；失败只计数不锁定） ----
	function registerShortcut(tokenHash, hint) {
		if (typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) return { ok: false, error: "tokenHash 必须是 64 位十六进制。" };
		const safeHint = typeof hint === "string" && /^[0-9a-f]{4}\u2026[0-9a-f]{4}$/.test(hint) ? hint : "";
		writeField("shortcut", { hash: tokenHash, hint: safeHint, enabled: true, createdAt: now(), lastUsedAt: 0, failCount: 0 });
		return { ok: true };
	}
	const revokeShortcut = () => writeField("shortcut", { enabled: false, failCount: 0 });
	function shortcutStatus() {
		const s = read().shortcut ?? {};
		return { enabled: s.enabled === true, hint: s.hint ?? "", createdAt: s.createdAt ?? 0, lastUsedAt: s.lastUsedAt ?? 0, failCount: s.failCount ?? 0 };
	}
	/**
	 * 校验快捷指令带来的 Token。
	 * @param {unknown} token X-Shortcut-Token 的值
	 * @returns {boolean} 通过返回 true
	 */
	function checkShortcut(token) {
		const s = read().shortcut;
		if (!s?.enabled || typeof s.hash !== "string") return false;
		const ok = typeof token === "string" && token.length >= 32 && token.length <= 128 && sameText(sha256Hex(token), s.hash);
		writeField("shortcut", ok ? { ...s, lastUsedAt: now() } : { ...s, failCount: (s.failCount ?? 0) + 1 });
		return ok;
	}

	return { read, rand, mixEntropy, issueBootstrap, consumeBootstrap, issueSession, checkSession, revokeSession, issueUnlock, checkUnlock, clearUnlock, pinEnabled, verifyPin, setPin, clearPin, registerShortcut, revokeShortcut, shortcutStatus, checkShortcut };
}
