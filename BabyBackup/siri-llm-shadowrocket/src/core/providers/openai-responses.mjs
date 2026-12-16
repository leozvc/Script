import { dataUrl, endpoint, str, throwIfError, toolArgs } from "./common.mjs";

const EFFORT = { low: "low", medium: "medium", high: "high" };

const part = (role, p) => (p.type === "text" ? { type: role === "assistant" ? "output_text" : "input_text", text: p.text } : { type: "input_image", image_url: dataUrl(p) });

/** CanonicalRequest → OpenAI Responses（固定 store:false，不让上游留存对话） */
export function build(req, { provider }) {
	const body = { model: req.model, stream: false, store: false, input: req.messages.map(m => ({ role: m.role, content: m.parts.map(p => part(m.role, p)) })) };
	if (req.system) body.instructions = req.system;
	if (req.maxTokens) body.max_output_tokens = req.maxTokens;
	if (typeof req.temperature === "number") body.temperature = req.temperature;
	const effort = EFFORT[req.reasoning?.mode];
	if (effort) body.reasoning = { effort };
	const tools = [];
	if (req.webSearch?.enabled) tools.push({ type: "web_search_preview" });
	for (const t of req.tools ?? []) tools.push({ type: "function", name: t.name, description: t.description, parameters: t.parameters });
	if (tools.length) body.tools = tools;
	return { url: endpoint(provider.baseURL, "/responses"), body };
}

/** Responses 响应 → CanonicalResponse */
export function parse({ json, events }) {
	if (events) {
		let text = "";
		for (const e of events) {
			throwIfError(e);
			if (e.type === "response.output_text.delta") text += str(e.delta);
		}
		return { text, thinking: "", toolCalls: [] };
	}
	throwIfError(json);
	const output = Array.isArray(json?.output) ? json.output : [];
	let text = "";
	let refusal = "";
	let thinking = "";
	const citations = [];
	const toolCalls = [];
	for (const item of output) {
		if (item.type === "message") {
			const parts = typeof item.content === "string" ? [{ type: "output_text", text: item.content }] : Array.isArray(item.content) ? item.content : [];
			for (const p of parts) {
				if (p.type === "output_text" || p.type === "text") text += str(p.text);
				else if (p.type === "refusal") refusal += str(p.refusal);
				for (const a of p.annotations ?? []) if (a.type === "url_citation" && a.url) citations.push({ title: a.title, url: a.url });
			}
		} else if (item.type === "reasoning") thinking += (item.summary ?? []).map(s => str(s?.text)).join("\n");
		else if (item.type === "function_call") toolCalls.push({ id: item.call_id ?? item.id, name: item.name, arguments: toolArgs(item.arguments) });
	}
	return { text: text || refusal || str(json?.output_text), thinking, toolCalls, citations, finishReason: json?.status };
}
