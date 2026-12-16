/**
 * 全局常量：存储键、拦截域名与路径、内存 / 体积 / 超时上限。
 * 取值与设计文档的统一裁定表逐字一致（RA §5.1、PM §4、audit-review 第一节）。
 */

/** 版本号（构建时由 esbuild define 注入；本地直接跑源码时为 dev） */
// eslint-disable-next-line no-undef
export const VERSION = typeof __SIRI_LLM_VERSION__ === "string" ? __SIRI_LLM_VERSION__ : "dev";

/** 发给模型服务商的默认 User-Agent */
export const USER_AGENT = `SiriLLM-Rocket/${VERSION} (Shadowrocket)`;

/** $persistentStore 键名 */
export const KEYS = Object.freeze({
	SETTINGS: "SiriLLMSettings",
	ACTIVE: "SiriLLMActive",
	STATE: "SiriLLMState",
	SESSIONS: "SiriLLMSessions",
	AUTH: "SiriLLMAuth",
	IMAGE_PREFIX: "SiriLLMImage_",
	V1_BACKUP: "SiriLLMSettings_v1_backup",
	V1_STATE: "SiriLLM",
	V1_PANEL_TOKEN: "SiriLLMPanelToken",
	V1_SESSIONS: "SiriLLMSessions",
});

/** 需要 MITM 的三个主机名（不引入任何虚构域名） */
export const DOMAINS = Object.freeze({
	SIRI_HOST: "prod-yabuli.qianwen.com",
	OAUTH_HOST: "oauth2-open.qianwen.com",
	IMAGE_HOST: "yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com",
});

/** 拦截的路径 */
export const PATHS = Object.freeze({
	ACCOUNT_PATH: "/gateway/oauth2/me",
	ENTRY_PATH: "/gateway/oauth/banned",
	PANEL_PATH: "/siri-llm/",
	MANIFEST_PATH: "/siri-llm/manifest.json",
	API_PREFIX: "/siri-llm/api/",
	IMAGE_PATH: "/yabuli/image-generation/prod/final/siri-llm/",
});

/** 本地生成图片的地址前缀：后面接 `<32 位 hex>.<png|jpg|webp>` */
export const IMAGE_URL_PREFIX = `https://${DOMAINS.IMAGE_HOST}${PATHS.IMAGE_PATH}`;

/** 设置面板地址 */
export const PANEL_URL = `https://${DOMAINS.OAUTH_HOST}${PATHS.PANEL_PATH}`;

/** 五个脚本入口的 pattern（正则源码，写进 .sgmodule；page 与 web 互斥） */
export const PATTERNS = Object.freeze({
	request: "^https:\\/\\/prod-yabuli\\.qianwen\\.com\\/v1\\/sessions\\/(?:[\\w-]+\\/)?responses(?:\\?.*)?$",
	account: "^https:\\/\\/oauth2-open\\.qianwen\\.com\\/gateway\\/oauth2\\/me(?:\\?.*)?$",
	image: "^https:\\/\\/yabuli-sh-prod\\.oss-cn-shanghai\\.aliyuncs\\.com\\/yabuli\\/image-generation\\/prod\\/final\\/siri-llm\\/[0-9a-f]+\\.(?:png|jpg|webp)(?:\\?.*)?$",
	page: "^https:\\/\\/oauth2-open\\.qianwen\\.com(?:\\/gateway\\/oauth\\/banned|\\/siri-llm\\/(?:manifest\\.json)?)(?:\\?.*)?$",
	web: "^https:\\/\\/oauth2-open\\.qianwen\\.com\\/siri-llm\\/api\\/.*$",
});

/** 各类上限 */
export const LIMITS = Object.freeze({
	// 图片分片（单次写入峰值 ~1 MB）
	MAX_IMAGE_BYTES: 3_000_000,
	CHUNK_CHARS: 1_000_000,
	MAX_CHUNKS: 4,
	KEEP_IMAGES: 2,
	KEEP_CHUNKS: 4,
	// 会话
	SESSIONS_MAX_BYTES: 65_536,
	SESSIONS_MAX: 6,
	SESSION_MAX_MESSAGES: 24,
	SESSION_MAX_CHARS: 8000,
	SESSION_TTL_MS: 15 * 60 * 1000,
	// 状态与配置
	STATE_MAX_BYTES: 32_768,
	STATE_MAX_LOGS: 30,
	LOG_ERROR_MAX_CHARS: 200,
	SETTINGS_MAX_BYTES: 61_440,
	ACTIVE_MAX_BYTES: 2048,
	AUTH_MAX_BYTES: 4096,
	// 钩子
	REQUEST_MAX_BODY: 2_097_152,
	WEB_MAX_BODY: 262_144,
	HOOK_TIMEOUT_SEC: Object.freeze({ request: 90, account: 15, image: 20, page: 15, web: 60 }),
	// 总预算与阈值（秒）
	TIMEOUT_DEFAULT_SEC: 45,
	TIMEOUT_MIN_SEC: 10,
	TIMEOUT_MAX_SEC: 80,
	EOF_RETRY_MIN_SEC: 10,
	STRIP_TOOLS_MIN_SEC: 5,
	FALLBACK_MIN_SEC: 8,
	IMAGE_START_MIN_SEC: 15,
	IMAGE_FALLBACK_MIN_SEC: 12,
	HOP_MIN_SEC: 12,
	HOP_RATIO: 0.6,
	// Web 单动作超时（秒）
	WEB_ACTION_TIMEOUT_SEC: Object.freeze({ models: 15, test: 30, "test-image": 45, balance: 8 }),
	// 设置页账号名
	BALANCE_TIMEOUT_SEC: 8,
	BALANCE_CACHE_MS: 5 * 60 * 1000,
	// Mode B1 网关探活
	GATEWAY_PROBE_TTL_MS: 60_000,
	GATEWAY_PROBE_TIMEOUT_MS: 2500,
	// 鉴权
	PANEL_TOKEN_TTL_MS: 2 * 60 * 60 * 1000,
	BOOTSTRAP_TTL_MS: 60_000,
});
