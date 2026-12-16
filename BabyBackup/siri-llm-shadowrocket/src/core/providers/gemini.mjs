import { UpstreamError, str, throwIfError } from "./common.mjs";

export const GEMINI_ROOT = "https://generativelanguage.googleapis.com/v1beta";
const BUDGET = { low: 1024, medium: 4096, high: 8192 };

export const modelPath = model => encodeURIComponent(String(model).replace(/^models\//, ""));
export const geminiBase = provider => String(provider.baseURL || GEMINI_ROOT).replace(/\/+$/, "");

const part = p => (p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.mime, data: p.data } });

export function build(req, { provider, model }) {
	const body = { contents: req.messages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: m.parts.map(part) })) };
	if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
	const gc = {};
	if (req.maxTokens) gc.maxOutputTokens = req.maxTokens;
	if (typeof req.temperature === "number") gc.temperature = req.temperature;
	const mode = req.reasoning?.mode;
	if (BUDGET[mode]) gc.thinkingConfig = { thinkingBudget: req.reasoning.budgetTokens || BUDGET[mode] };
	else if (mode === "off" && model?.params?.thinkingBudget === 0) gc.thinkingConfig = { thinkingBudget: 0 };
	if (Object.keys(gc).length) body.generationConfig = gc;
	if (req.webSearch?.enabled) body.tools = [{ google_search: {} }];
	else if (req.tools?.length) body.tools = [{ functionDeclarations: req.tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
	return { url: `${geminiBase(provider)}/models/${modelPath(req.model)}:generateContent`, body };
}

function readCandidate(json, acc) {
	throwIfError(json);
	const blocked = json?.promptFeedback?.blockReason;
	if (blocked) throw new UpstreamError(`Blocked (${blocked})`, undefined, "BLOCKED");
	const cand = json?.candidates?.[0];
	for (const p of cand?.content?.parts ?? []) {
		if (p.thought === true) acc.thinking += str(p.text);
		else if (typeof p.text === "string") acc.text += p.text;
		else if (p.functionCall) acc.toolCalls.push({ name: p.functionCall.name, arguments: p.functionCall.args ?? {} });
	}
	for (const c of cand?.groundingMetadata?.groundingChunks ?? []) if (c.web?.uri) acc.citations.push({ title: c.web.title, url: c.web.uri });
	if (cand?.finishReason) acc.finishReason = cand.finishReason;
}

export function parse({ json, events }) {
	const acc = { text: "", thinking: "", toolCalls: [], citations: [], finishReason: undefined };
	for (const j of events ?? [json]) readCandidate(j, acc);
	if (!acc.text && !acc.toolCalls.length && acc.finishReason && acc.finishReason !== "STOP") {
		throw new UpstreamError(`No reply (${acc.finishReason})`, undefined, acc.finishReason === "SAFETY" || acc.finishReason === "RECITATION" ? "BLOCKED" : "EMPTY");
	}
	return acc;
}
