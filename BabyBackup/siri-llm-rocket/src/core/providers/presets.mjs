/**
 * 预置厂商模板（17 套）。使用纯字面量数组（无顶层函数调用），保证 request/account/image 彻底 tree-shake。
 */
export const PRESET_CAPS = {
	openai: "CVWIM",
	anthropic: "CVWM",
	gemini: "CVWIM",
	deepseek: "CMB",
	xai: "CVWIM",
	dashscope: "CVWM",
	openrouter: "CVWM",
	siliconflow: "CVIM",
	volcengine: "CVM",
	zhipu: "CVWM",
	moonshot: "CVM",
	minimax: "CM",
	groq: "CVM",
	oneapi: "CVIM",
	"azure-openai": "CV",
	ollama: "CVM",
	custom: "",
};

export const PROTOCOLS = ["openai-chat", "openai-responses", "anthropic-messages", "gemini-generateContent"];
export const presetHas = (id, cap) => (PRESET_CAPS[id] ?? "").includes(cap);

/** 压缩格式：[id, name, protocol, baseURL, authType, site, models, extra?] */
const RAW = [
	["openai", "OpenAI", "openai-responses", "https://api.openai.com/v1", "bearer", "https://chatgpt.com/", ["gpt-6-luna", "gpt-6.2-sol", "gpt-image-2.6-flare"]],
	["anthropic", "Claude", "anthropic-messages", "https://api.anthropic.com/v1", "x-api-key", "https://claude.ai/", ["claude-sonnet-5-5", "claude-opus-5-5"]],
	["gemini", "Gemini", "gemini-generateContent", "https://generativelanguage.googleapis.com/v1beta", "x-goog-api-key", "https://gemini.google.com/", ["gemini-3.8-flash", "gemini-3.5-pro", "gemini-nano-banana-3"]],
	["deepseek", "DeepSeek", "openai-chat", "https://api.deepseek.com/v1", "bearer", "https://chat.deepseek.com/", ["deepseek-flash", "deepseek-v4-pro"]],
	["xai", "Grok", "openai-chat", "https://api.x.ai/v1", "bearer", "https://grok.com/", ["grok-4.7", "grok-imagine-image-2.0"]],
	["dashscope", "百炼", "openai-chat", "https://dashscope.aliyuncs.com/compatible-mode/v1", "bearer", "https://tongyi.aliyun.com/", ["qwen-plus", "qwen-max", "qwen-vl-max"]],
	["openrouter", "OpenRouter", "openai-chat", "https://openrouter.ai/api/v1", "bearer", "https://openrouter.ai/", [], { headers: { "X-Title": "SiriLLM" } }],
	["siliconflow", "硅基流动", "openai-chat", "https://api.siliconflow.cn/v1", "bearer", "https://cloud.siliconflow.cn/", []],
	["volcengine", "火山方舟", "openai-chat", "https://ark.cn-beijing.volces.com/api/v3", "bearer", "https://www.volcengine.com/", []],
	["zhipu", "智谱", "openai-chat", "https://open.bigmodel.cn/api/paas/v4", "bearer", "https://chatglm.cn/", []],
	["moonshot", "Kimi", "openai-chat", "https://api.moonshot.cn/v1", "bearer", "https://kimi.com/", []],
	["minimax", "MiniMax", "anthropic-messages", "https://api.minimaxi.com/anthropic/v1", "x-api-key", "https://www.minimaxi.com/", []],
	["groq", "Groq", "openai-chat", "https://api.groq.com/openai/v1", "bearer", "https://groq.com/", []],
	["oneapi", "OneAPI", "openai-chat", "https://your-relay.example.com/v1", "bearer", "", []],
	["azure-openai", "Azure", "openai-chat", "https://RESOURCE.openai.azure.com", "azure-api-key", "", [], { apiVersion: "2024-10-21" }],
	["ollama", "Ollama", "openai-chat", "http://192.168.1.2:11434/v1", "none", "", []],
	["custom", "自定义", "openai-chat", "", "bearer", "", []],
];

const expand = ([id, name, protocol, baseURL, authType, site, models, extra]) => ({ id, name, protocol, baseURL, authType, caps: PRESET_CAPS[id] ?? "", site, models, ...extra });

export const PRESETS = /*#__PURE__*/ (() => RAW.map(expand))();
export const PRESET_MAP = /*#__PURE__*/ (() => Object.fromEntries(PRESETS.map(p => [p.id, p])))();
