import { httpFetch } from "../runtime/fetch.mjs";
import { base64ToBytes, bytesToBase64, compactBase64, randomHex, sniffImageMime, sniffImageMimeFromB64, toUint8Array } from "./bytes.mjs";
import { IMAGE_URL_PREFIX, LIMITS } from "./constants.mjs";
import { finalizeRequest } from "./providers/auth.mjs";
import { DROPPED, UpstreamError, endpoint, errorMessage, failureText, headerOf, networkError, readJson } from "./providers/common.mjs";
import { geminiBase, modelPath } from "./providers/gemini.mjs";
import { saveImageChunks } from "./state-store.mjs";

export const IMAGE_TOOL = {
	name: "generate_image",
	description: "Draw an image only when user explicitly asks to draw/generate a picture.",
	parameters: {
		type: "object",
		properties: {
			prompt: { type: "string", description: "Detailed English image prompt." },
			caption: { type: "string", description: "Short caption in user language." },
		},
		required: ["prompt", "caption"],
	},
};

const isGeminiImg = p => p.protocol === "gemini-generateContent" || /generativelanguage\.googleapis\.com/i.test(String(p.baseURL ?? ""));
const mb = n => (Math.ceil(n / 1e5) / 10).toFixed(1);

export function buildImageRequest(target, prompt) {
	const p = target.provider;
	const modelId = target.modelId || target.model?.id || "";
	if (!modelId) throw new UpstreamError("Image model empty", undefined, "CONFIG");
	if (isGeminiImg(p)) {
		if (/^(?:models\/)?imagen/i.test(modelId)) throw new UpstreamError("Imagen deprecated, use gemini-nano-banana-3", undefined, "CONFIG");
		return finalizeRequest(p, target.model, {
			url: `${geminiBase(p)}/models/${modelPath(modelId)}:generateContent`,
			body: { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["IMAGE"] } },
		});
	}
	return finalizeRequest(p, target.model, {
		url: endpoint(p.baseURL, "/images/generations"),
		body: { model: modelId, prompt, ...(modelId.startsWith("gpt-image") ? { output_format: "jpeg" } : {}) },
	});
}

function parseGeminiImage(json) {
	const cand = json.candidates?.[0];
	const parts = cand?.content?.parts ?? [];
	for (const p of parts) {
		const blob = p.inlineData ?? p.inline_data;
		if (!p.thought && blob?.data) return { b64: blob.data };
	}
	if (json.promptFeedback?.blockReason) throw new UpstreamError(`Blocked (${json.promptFeedback.blockReason})`, undefined, "BLOCKED");
	const said = parts.filter(p => !p.thought && typeof p.text === "string").map(p => p.text).join(" ").trim().slice(0, 120);
	if (cand?.finishReason && cand.finishReason !== "STOP") throw new UpstreamError(`No image (${cand.finishReason})${said ? `: ${said}` : ""}`, undefined, "BLOCKED");
	throw new UpstreamError(said || "No image returned", undefined, "EMPTY");
}

export function parseImageResponse(status, body, contentType = "") {
	const { json } = readJson(status, body, contentType);
	if (!json) throw new UpstreamError("Invalid JSON", undefined, "NOT_JSON");
	if (json.error) throw new UpstreamError(errorMessage(JSON.stringify(json)), undefined, "HTTP");
	if (Array.isArray(json.candidates) || json.promptFeedback) return parseGeminiImage(json);
	const item = json.data?.[0] ?? json.images?.[0];
	if (item?.b64_json || item?.b64) return { b64: item.b64_json ?? item.b64 };
	if (typeof item?.url === "string") return { url: item.url };
	throw new UpstreamError("No image returned", undefined, "EMPTY");
}

async function fetchRetry(req, timeoutMs, fetchFn, now) {
	const t0 = now();
	try {
		return await fetchFn(req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs, binary: req.binary });
	} catch (err) {
		const left = timeoutMs - (now() - t0);
		if (!DROPPED.test(failureText(err)) || left < LIMITS.EOF_RETRY_MIN_SEC * 1000) throw networkError(err);
		try {
			return await fetchFn(req.url, { method: req.method, headers: req.headers, body: req.body, timeoutMs: left, binary: req.binary });
		} catch (e2) {
			throw networkError(e2);
		}
	}
}

export async function generateImage(target, prompt, { timeoutMs = 45000, fetchFn = httpFetch, now = Date.now } = {}) {
	const t0 = now();
	const res = await fetchRetry(buildImageRequest(target, prompt), timeoutMs, fetchFn, now);
	const parsed = parseImageResponse(res.status, res.body, headerOf(res.headers, "content-type"));
	if (parsed.b64) {
		const u8 = base64ToBytes(parsed.b64);
		if (!u8.length) throw new UpstreamError("Empty image", undefined, "EMPTY");
		return u8;
	}
	const r2 = await fetchRetry({ url: parsed.url, method: "GET", headers: { Accept: "image/*" }, binary: true }, Math.max(1000, timeoutMs - (now() - t0)), fetchFn, now);
	if (r2.status < 200 || r2.status >= 300) throw new UpstreamError(`Image HTTP ${r2.status}`, r2.status, "HTTP");
	const u8 = toUint8Array(r2.rawBody ?? r2.body);
	if (!u8.length) throw new UpstreamError("Empty image", undefined, "EMPTY");
	return u8;
}

function checkInfo(info) {
	if (info.sizeBytes > LIMITS.MAX_IMAGE_BYTES) throw new UpstreamError(`Image ${mb(info.sizeBytes)}MB > ${mb(LIMITS.MAX_IMAGE_BYTES)}MB`, undefined, "TOO_LARGE");
	if (!info.known) throw new UpstreamError("Only PNG/JPEG/WebP supported", undefined, "UNSUPPORTED");
	return info;
}

export const inspectImage = bytes => {
	const d = toUint8Array(bytes);
	return checkInfo({ ...sniffImageMime(d), sizeBytes: d.length });
};

export function publishImage(input) {
	const fast = input && typeof input === "object" && typeof input.b64 === "string" && !ArrayBuffer.isView(input);
	const b64 = fast ? compactBase64(input.b64) : bytesToBase64(toUint8Array(input));
	const info = fast ? checkInfo(sniffImageMimeFromB64(b64)) : inspectImage(input);
	const id = randomHex(32);
	const { chunks } = saveImageChunks(id, info.mime, b64);
	return { id, url: `${IMAGE_URL_PREFIX}${id}.${info.ext}`, mime: info.mime, width: info.width, height: info.height, sizeBytes: info.sizeBytes, chunks };
}
