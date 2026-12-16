import { dataUrl, endpoint, str, throwIfError, toolArgs } from "./common.mjs";

const EFFORT = { low: "low", medium: "medium", high: "high" };
const DEFAULT_AZURE_VERSION = "2024-10-21";

/** 全是文字时压成字符串，兼容面最广 */
function content(parts) {
	if (parts.every(p => p.type === "text")) return parts.map(p => p.text).join("\n");
	return parts.map(p => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: dataUrl(p) } }));
}

const isAzure = provider => provider.authType === "azure-api-key" || provider.presetId === "azure-openai";

/** Azure：{资源}/openai/deployments/{部署}/chat/completions?api-version=… */
function azureUrl(provider, model) {
	const [base, query = ""] = String(provider.baseURL).split("?");
	const m = /(?:^|&)api-version=([^&]+)/.exec(query);
	const version = (m ? decodeURIComponent(m[1]) : "") || provider.apiVersion || DEFAULT_AZURE_VERSION;
	return `${base.replace(/\/+$/, "")}/openai/deployments/${encodeURIComponent(model)}/chat/completions?api-version=${encodeURIComponent(version)}`;
}

/** 各家对推理 / 联网的私有参数 */
function applyQuirks(body, req, preset) {
	const mode = req.reasoning?.mode;
	const effort = EFFORT[mode];
	const web = req.webSearch?.enabled;
	if (preset === "deepseek") {
		if (mode === "off") body.thinking = { type: "disabled" };
		else if (effort) body.thinking = { type: "enabled" };
	} else if (preset === "dashscope") {
		if (mode === "off") body.enable_thinking = false;
		else if (effort) body.enable_thinking = true;
		if (web) body.enable_search = true;
	} else if (preset === "openrouter") {
		if (effort) body.reasoning = { effort };
		if (web) body.plugins = [{ id: "web", max_results: req.webSearch.maxUses || 3 }];
	} else if (preset === "xai") {
		if (effort) body.reasoning_effort = effort;
		if (web) body.search_parameters = { mode: "on" };
	} else if (effort) body.reasoning_effort = effort;
}

/**
 * CanonicalRequest → OpenAI Chat Completions 请求。
 * @param {object} req CanonicalRequest（model 已是模型 ID）
 * @param {{provider:object,model:object}} target 目标
 */
export function build(req, { provider, model }) {
	const body = {
		model: req.model,
		stream: false,
		messages: [...(req.system ? [{ role: "system", content: req.system }] : []), ...req.messages.map(m => ({ role: m.role, content: content(m.parts) }))],
	};
	if (req.maxTokens) body[model?.params?.maxTokensField || "max_tokens"] = req.maxTokens;
	if (typeof req.temperature === "number") body.temperature = req.temperature;
	if (req.tools?.length) body.tools = req.tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
	applyQuirks(body, req, provider.presetId);
	return { url: isAzure(provider) ? azureUrl(provider, req.model) : endpoint(provider.baseURL, "/chat/completions"), body };
}

/** OpenAI Chat 响应 → CanonicalResponse（推理内容单独放 thinking） */
export function parse({ json, events }) {
	if (events) {
		let text = "";
		let thinking = "";
		for (const e of events) {
			throwIfError(e);
			const d = e.choices?.[0]?.delta;
			text += str(d?.content);
			thinking += str(d?.reasoning_content ?? d?.reasoning);
		}
		return { text, thinking, toolCalls: [] };
	}
	throwIfError(json);
	const choice = json?.choices?.[0];
	const msg = choice?.message;
	const c = msg?.content;
	return {
		text: Array.isArray(c) ? c.map(p => p?.text ?? "").join("") : typeof c === "string" ? c : str(msg?.refusal),
		thinking: str(msg?.reasoning_content ?? msg?.reasoning),
		toolCalls: (msg?.tool_calls ?? []).map(t => ({ id: t.id, name: t.function?.name, arguments: toolArgs(t.function?.arguments) })),
		finishReason: choice?.finish_reason,
		usage: json?.usage ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens } : undefined,
	};
}
