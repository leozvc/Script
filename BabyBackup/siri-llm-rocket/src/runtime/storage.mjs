/**
 * $persistentStore 的薄封装（Shadowrocket 专用语义）。
 *
 * 修补原版 @nsnanocat/util 的两个缺陷（RA §3 R1）：
 * 1. 原版 Storage.removeItem 在 Shadowrocket 上直接返回 false，删不掉键；这里统一写入空串 "" 作为「逻辑删除」。
 * 2. 原版 getItem 用 `keyValue ?? defaultValue`，读到 "" 时不会回退默认值；这里把 ""、null、undefined 一律视为不存在。
 *
 * 所有读写都不抛错：存储接口不存在或写入失败时，读返回默认值，写返回 false。
 */

const store = () => globalThis.$persistentStore;

/**
 * 读原始字符串。
 * @param {string} key 键名
 * @returns {string|null} 值；不存在（含空串）时为 null
 */
export function getRaw(key) {
	const backend = store();
	if (!backend || typeof backend.read !== "function") return null;
	let value;
	try {
		value = backend.read(key);
	} catch {
		return null;
	}
	if (value === undefined || value === null || value === "") return null;
	return String(value);
}

/**
 * 写原始字符串。
 * @param {string} key 键名
 * @param {string} text 值
 * @returns {boolean} 写入成功返回 true
 */
export function setRaw(key, text) {
	const backend = store();
	if (!backend || typeof backend.write !== "function") return false;
	try {
		return backend.write(String(text), key) !== false;
	} catch {
		return false;
	}
}

/**
 * 读取并尝试 JSON 解析。
 * @param {string} key 键名
 * @param {*} [def] 不存在或为空时的默认值
 * @returns {*} 解析后的值；不是 JSON 时返回原字符串
 */
export function getItem(key, def = null) {
	const raw = getRaw(key);
	if (raw === null) return def;
	try {
		const value = JSON.parse(raw);
		return value === null || value === undefined ? def : value;
	} catch {
		return raw;
	}
}

/**
 * 写入：字符串原样写，其余 JSON.stringify。
 * @param {string} key 键名
 * @param {*} value 值
 * @returns {boolean} 写入成功返回 true
 */
export function setItem(key, value) {
	if (value === undefined || value === null) return removeItem(key);
	return setRaw(key, typeof value === "string" ? value : JSON.stringify(value));
}

/**
 * 删除：Shadowrocket 无法真正删除键，写入空串；读取侧把空串视为不存在。
 * @param {string} key 键名
 * @returns {boolean} 成功返回 true
 */
export function removeItem(key) {
	const backend = store();
	if (!backend || typeof backend.write !== "function") return false;
	try {
		return backend.write("", key) !== false;
	} catch {
		return false;
	}
}

/**
 * 写前重读、只改目标字段：读出当前值交给 mutator，把它的返回值写回。
 * mutator 返回 undefined 表示不写。没有事务，只能把竞态窗口缩到最小。
 * @param {string} key 键名
 * @param {(current:*) => *} mutator 计算新值
 * @param {*} [def] 当前不存在时交给 mutator 的默认值
 * @returns {{ok:boolean,value:*}} 是否写入成功，以及新值
 */
export function updateItem(key, mutator, def = null) {
	const current = getItem(key, def);
	const next = mutator(current);
	if (next === undefined) return { ok: true, value: current };
	return { ok: setItem(key, next), value: next };
}
