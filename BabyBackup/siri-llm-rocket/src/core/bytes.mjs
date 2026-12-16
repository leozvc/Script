/**
 * 字节、UTF-8、base64 与图片格式识别。
 * 不依赖 atob / btoa / Buffer / TextEncoder / TextDecoder：Shadowrocket 的 JavaScriptCore 里不保证有。
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** 字符 → 6 位数值；接受 URL 安全写法的 - 和 _；其余（空白、换行、= 补位）是 255 */
const LOOKUP = (() => {
	const table = new Uint8Array(128).fill(255);
	for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
	table[45] = 62;
	table[95] = 63;
	return table;
})();
const sextet = code => (code < 128 ? LOOKUP[code] : 255);

/**
 * 任意二进制形态 → Uint8Array（不复制 Uint8Array 本身）。
 * @param {unknown} data Uint8Array / ArrayBuffer / 其他视图 / 数组 / 字符串（按 UTF-8）
 * @returns {Uint8Array} 字节
 */
export function toUint8Array(data) {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	if (Array.isArray(data)) return Uint8Array.from(data);
	if (typeof data === "string") return utf8ToBytes(data);
	return new Uint8Array(0);
}

/**
 * 字节 → base64。
 * @param {Uint8Array} bytes 字节
 * @returns {string} 带 = 补位的 base64
 */
export function bytesToBase64(bytes) {
	const data = toUint8Array(bytes);
	const parts = [];
	const total = data.length;
	for (let start = 0; start < total; start += 3000) {
		let piece = "";
		const end = Math.min(start + 3000, total);
		for (let i = start; i < end; i += 3) {
			const a = data[i];
			const b = i + 1 < total ? data[i + 1] : 0;
			const c = i + 2 < total ? data[i + 2] : 0;
			piece += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | (b >> 4)] + (i + 1 < total ? ALPHABET[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < total ? ALPHABET[c & 63] : "=");
		}
		parts.push(piece);
	}
	return parts.join("");
}

/**
 * base64 → 字节。忽略空白、换行、补位，接受 URL 安全写法；边读边跳过，不生成清洗后的副本（省内存）。
 * @param {string} text base64
 * @returns {Uint8Array} 字节
 */
export function base64ToBytes(text) {
	const source = String(text ?? "");
	let valid = 0;
	for (let i = 0; i < source.length; i++) if (sextet(source.charCodeAt(i)) !== 255) valid++;
	const out = new Uint8Array(Math.floor((valid * 3) / 4));
	let written = 0;
	let buffer = 0;
	let bits = 0;
	for (let i = 0; i < source.length && written < out.length; i++) {
		const value = sextet(source.charCodeAt(i));
		if (value === 255) continue;
		buffer = (buffer << 6) | value;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[written++] = (buffer >> bits) & 0xff;
			buffer &= (1 << bits) - 1;
		}
	}
	return out;
}

/**
 * 字符串 → UTF-8 字节。
 * @param {string} text 文本
 * @returns {Uint8Array} 字节
 */
export function utf8ToBytes(text) {
	const source = String(text ?? "");
	const out = new Uint8Array(utf8ByteLength(source));
	let at = 0;
	for (let i = 0; i < source.length; i++) {
		let code = source.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
			const next = source.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
				i++;
			} else code = 0xfffd;
		} else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
		if (code < 0x80) out[at++] = code;
		else if (code < 0x800) {
			out[at++] = 0xc0 | (code >> 6);
			out[at++] = 0x80 | (code & 63);
		} else if (code < 0x10000) {
			out[at++] = 0xe0 | (code >> 12);
			out[at++] = 0x80 | ((code >> 6) & 63);
			out[at++] = 0x80 | (code & 63);
		} else {
			out[at++] = 0xf0 | (code >> 18);
			out[at++] = 0x80 | ((code >> 12) & 63);
			out[at++] = 0x80 | ((code >> 6) & 63);
			out[at++] = 0x80 | (code & 63);
		}
	}
	return out;
}

/**
 * 字符串按 UTF-8 编码后的字节数（用于存储体积校验，不分配内存）。
 * @param {string} text 文本
 * @returns {number} 字节数
 */
export function utf8ByteLength(text) {
	const source = String(text ?? "");
	let size = 0;
	for (let i = 0; i < source.length; i++) {
		const code = source.charCodeAt(i);
		if (code < 0x80) size += 1;
		else if (code < 0x800) size += 2;
		else if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length && source.charCodeAt(i + 1) >= 0xdc00 && source.charCodeAt(i + 1) <= 0xdfff) {
			size += 4;
			i++;
		} else size += 3;
	}
	return size;
}

/**
 * UTF-8 字节 → 字符串（非法序列替换为 U+FFFD）。
 * @param {Uint8Array} bytes 字节
 * @returns {string} 文本
 */
export function bytesToUtf8(bytes) {
	const data = toUint8Array(bytes);
	const parts = [];
	let chunk = [];
	const flush = () => {
		if (chunk.length) parts.push(String.fromCharCode.apply(null, chunk));
		chunk = [];
	};
	const push = code => {
		if (code > 0xffff) {
			code -= 0x10000;
			chunk.push(0xd800 + (code >> 10), 0xdc00 + (code & 1023));
		} else chunk.push(code);
		if (chunk.length >= 4096) flush();
	};
	for (let i = 0; i < data.length; ) {
		const a = data[i];
		let need = 0;
		let code = 0;
		if (a < 0x80) {
			push(a);
			i++;
			continue;
		} else if (a >= 0xc2 && a <= 0xdf) {
			need = 1;
			code = a & 31;
		} else if (a >= 0xe0 && a <= 0xef) {
			need = 2;
			code = a & 15;
		} else if (a >= 0xf0 && a <= 0xf4) {
			need = 3;
			code = a & 7;
		} else {
			push(0xfffd);
			i++;
			continue;
		}
		if (i + need >= data.length) {
			push(0xfffd);
			break;
		}
		let ok = true;
		for (let k = 1; k <= need; k++) {
			const next = data[i + k];
			if ((next & 0xc0) !== 0x80) {
				ok = false;
				break;
			}
			code = (code << 6) | (next & 63);
		}
		const tooSmall = (need === 2 && code < 0x800) || (need === 3 && code < 0x10000);
		if (!ok || tooSmall || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
			push(0xfffd);
			i++;
			continue;
		}
		push(code);
		i += need + 1;
	}
	flush();
	return parts.join("");
}

/**
 * 随机十六进制串（标识符用途，不涉及安全）。
 * @param {number} length 字符数
 * @returns {string} 小写十六进制
 */
export const randomHex = length => {
	let out = "";
	for (let i = 0; i < length; i++) out += Math.floor(Math.random() * 16).toString(16);
	return out;
};

/** 图片格式 → 扩展名 */
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * 看字节头识别图片格式并读出宽高（PNG / JPEG / WebP）。
 * @param {Uint8Array} input 图片字节（可以只是开头一段：PNG/WebP 只需前 30 字节，JPEG 需要到 SOF 段）
 * @returns {{mime:string,ext:string,width:number,height:number,known:boolean}} known 为 false 表示没认出来（按 PNG 1024×1024）
 */
export function sniffImageMime(input) {
	const bytes = toUint8Array(input);
	const be32 = i => ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
	const be16 = i => (bytes[i] << 8) | bytes[i + 1];
	const le16 = i => bytes[i] | (bytes[i + 1] << 8);
	const le24 = i => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
	const ascii = (i, length) => String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + length)));
	const result = (mime, width, height) => ({ mime, ext: EXTENSIONS[mime], width, height, known: true });

	if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(1, 3) === "PNG") return result("image/png", be32(16), be32(20));

	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let i = 2;
		while (i + 9 < bytes.length) {
			if (bytes[i] !== 0xff) {
				i++;
				continue;
			}
			const marker = bytes[i + 1];
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return result("image/jpeg", be16(i + 7), be16(i + 5));
			i += marker === 0xd8 || marker === 0x01 || marker === 0xff || (marker >= 0xd0 && marker <= 0xd7) ? 2 : 2 + be16(i + 2);
		}
		return result("image/jpeg", 1024, 1024);
	}

	if (bytes.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
		const kind = ascii(12, 4);
		if (kind === "VP8X") return result("image/webp", 1 + le24(24), 1 + le24(27));
		if (kind === "VP8L") return result("image/webp", 1 + (((bytes[22] & 0x3f) << 8) | bytes[21]), 1 + (((bytes[24] & 0x0f) << 10) | (bytes[23] << 2) | ((bytes[22] & 0xc0) >> 6)));
		if (kind === "VP8 ") return result("image/webp", le16(26) & 0x3fff, le16(28) & 0x3fff);
		return result("image/webp", 1024, 1024);
	}

	return { mime: "image/png", ext: "png", width: 1024, height: 1024, known: false };
}

/** 从 base64 识别图片时最多解码多少个 base64 字符（≈ 96 KB 原始字节，足够找到绝大多数 JPEG 的 SOF） */
const SNIFF_B64_CHARS = 131_072;

/**
 * 只解码 base64 的开头一段来识别图片格式与宽高（零重编快路径：不把整张图解码成字节，RA §4.3）。
 * @param {string} b64 base64（可以带 data: 前缀和换行）
 * @returns {{mime:string,ext:string,width:number,height:number,known:boolean,sizeBytes:number}} 格式、宽高与估算的原始字节数
 */
export function sniffImageMimeFromB64(b64) {
	let text = String(b64 ?? "");
	const comma = text.startsWith("data:") ? text.indexOf(",") : -1;
	if (comma >= 0) text = text.slice(comma + 1);
	let valid = 0;
	for (let i = 0; i < text.length; i++) if (sextet(text.charCodeAt(i)) !== 255) valid++;
	const sizeBytes = Math.floor((valid * 3) / 4);
	const head = base64ToBytes(text.slice(0, SNIFF_B64_CHARS));
	return { ...sniffImageMime(head), sizeBytes };
}

/**
 * 去掉 base64 里的空白和 data: 前缀（写入存储前用；只在有空白时才复制）。
 * @param {string} b64 base64
 * @returns {string} 紧凑的 base64
 */
export function compactBase64(b64) {
	let text = String(b64 ?? "");
	if (text.startsWith("data:")) text = text.slice(text.indexOf(",") + 1);
	return /\s/.test(text) ? text.replace(/\s+/g, "") : text;
}
