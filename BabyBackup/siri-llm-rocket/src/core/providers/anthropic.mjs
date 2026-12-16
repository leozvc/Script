import { endpoint, str, throwIfError, toolArgs } from "./common.mjs";

export const ANTHROPIC_VERSION = "2023-06-01";
/** 推理强度 → 思考预算 */
const BUDGET = { low: 2048, medium: 6144, high: 12000 };

const block = p => (p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "base64", media_type: p.mime, data: p.data } });

/**
 * CanonicalRequest → Claude Messages。
 * max_tokens 必填；开 thinking 时保证 max_tokens ≥ budget + 2048，并去掉 temperature（否则 400）。
 */
export function build(req, { provider, model }) {
	const mode = req.reasoning?.mode;
	const budget = BUDGET[mode] ? req.reasoning.budgetTokens || model?.params?.thinkingBudget || BUDGET[mode] : 0;
	let max = req.maxTokens || (budget ? 16000 : 8192);
	if (budget && max < budget + 2048) max = budget + 2048;
	const body = { model: req.model, max_tokens: max, messages: req.messages.map(m => ({ role: m.role, content: m.parts.map(block) })) };
	if (req.system) body.system = req.system;
	if (budget) body.thinking = { type: "enabled", budget_tokens: budget };
	else {
		if (mode === "off") body.thinking = { type: "disabled" };
		if (typeof req.temperature === "number") body.temperature = req.temperature;
	}
	const tools = (req.tools ?? []).map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
	if (req.webSearch?.enabled) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: req.webSearch.maxUses || 3 });
	if (tools.length) body.tools = tools;
	return { url: endpoint(provider.baseURL, "/messages"), headers: { "anthropic-version": ANTHROPIC_VERSION }, body };
}

/** Claude 响应 → CanonicalResponse（thinking block 不进正文） */
export function parse({ json, events }) {
	if (events) {
		let text = "";
		let thinking = "";
		for (const e of events) {
			throwIfError(e);
			if (e.type === "content_block_delta") {
				if (e.delta?.type === "text_delta") text += str(e.delta.text);
				else if (e.delta?.type === "thinking_delta") thinking += str(e.delta.thinking);
			}
		}
		return { text, thinking, toolCalls: [] };
	}
	throwIfError(json);
	let text = "";
	let thinking = "";
	const citations = [];
	const toolCalls = [];
	for (const b of Array.isArray(json?.content) ? json.content : []) {
		if (b.type === "thinking") thinking += str(b.thinking);
		else if (b.type === "text") {
			text += str(b.text);
			for (const c of b.citations ?? []) if (c.url) citations.push({ title: c.title, url: c.url });
		} else if (b.type === "tool_use") toolCalls.push({ id: b.id, name: b.name, arguments: toolArgs(b.input) });
	}
	return { text, thinking, toolCalls, citations, finishReason: json?.stop_reason, usage: json?.usage ? { inputTokens: json.usage.input_tokens, outputTokens: json.usage.output_tokens } : undefined };
}
