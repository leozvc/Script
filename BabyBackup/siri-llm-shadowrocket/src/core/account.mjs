import { base64ToBytes } from "./bytes.mjs";
import { LIMITS } from "./constants.mjs";

/**
 * 设置页账号名（拦截 oauth2-open.qianwen.com/gateway/oauth2/me）：把账号名换成「预设 · 模型 · 余额」。
 * 不请求千问；出任何问题都原样放行。依赖由入口注入（PM 的 config-store / state-store / providers），便于单测。
 */

const FALLBACK_ID = "0";
const SEPARATOR = " · ";
export const DEFAULT_ACCOUNT_TEXT = "{profile} · {model} · {balance}";

/**
 * 从 Authorization: Bearer <JWT> 里读出账号 ID（JWT 的 sub）。
 * @param {Record<string,string>|undefined} headers 请求头
 * @returns {string} 账号 ID；读不出时为 "0"
 */
export function accountId(headers) {
	try {
		const entry = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "authorization");
		const payload = String(entry?.[1] ?? "").split(" ").pop().split(".")[1];
		if (!payload) return FALLBACK_ID;
		const bytes = base64ToBytes(payload);
		let json = "";
		for (let i = 0; i < bytes.length; i++) json += String.fromCharCode(bytes[i]);
		const sub = JSON.parse(json).sub;
		return sub ? String(sub) : FALLBACK_ID;
	} catch {
		return FALLBACK_ID;
	}
}

/**
 * 按模板生成账号名：用「 · 」分段，任一占位符为空的段整段省略。
 * @param {string} template 模板，可用 {profile} {provider} {model} {balance}
 * @param {Record<string,string|undefined|null>} values 占位符的值
 * @returns {string} 账号名；全部为空时为空串
 */
export function renderAccountName(template, values) {
	return String(template || DEFAULT_ACCOUNT_TEXT)
		.split(SEPARATOR)
		.map(segment => {
			let empty = false;
			const out = segment.replace(/\{(\w+)\}/g, (_, name) => {
				const value = values[name] ?? "";
				if (!value) empty = true;
				return String(value);
			});
			return empty ? "" : out.trim();
		})
		.filter(Boolean)
		.join(SEPARATOR);
}

/**
 * 创建 account 脚本的处理函数。
 * @param {{loadSettings:()=>object,loadActive:()=>object,getSafeSummary:(settings:object,active:object)=>object,getEffectiveConfig:()=>object,fetchBalance:(provider:object,options:{timeoutMs:number})=>Promise<string|null>,complete:(payload:object)=>void,respondJson:Function,createLogger?:Function}} deps 依赖
 * @returns {(request:{url?:string,headers?:Record<string,string>}) => Promise<void>} 处理函数（保证恰好调用一次 complete）
 */
export function createAccountHandler(deps) {
	return async function handle(request = {}) {
		let log = { info() {}, warn() {}, error() {} };
		try {
			const settings = deps.loadSettings() ?? {};
			log = deps.createLogger ? deps.createLogger("account", () => settings?.global?.logLevel) : log;
			const active = deps.loadActive() ?? {};
			const summary = deps.getSafeSummary(settings, active) ?? {};
			const toggles = summary.toggles ?? active.toggles ?? settings.toggles ?? {};
			if (toggles.account === false) {
				log.info("设置页账号名已关闭，原样放行");
				return deps.complete({});
			}
			const chat = summary.slots?.chat ?? null;
			let name;
			if (!chat) name = `Siri 大模型${SEPARATOR}未配置`;
			else {
				let balance = null;
				try {
					const provider = deps.getEffectiveConfig()?.slots?.chat?.provider;
					if (provider) balance = await deps.fetchBalance(provider, { timeoutMs: LIMITS.BALANCE_TIMEOUT_SEC * 1000 });
				} catch (error) {
					log.warn("查询余额失败：", error);
				}
				name =
					renderAccountName(settings?.global?.accountText, {
						profile: summary.activeProfile?.name,
						provider: chat.providerName,
						model: chat.alias || chat.modelId,
						balance,
					}) ||
					chat.providerName ||
					"Siri 大模型";
			}
			log.info("账号名：", name);
			deps.complete(deps.respondJson(200, { id: accountId(request.headers), name }));
		} catch (error) {
			log.error("账号名脚本出错，原样放行：", error);
			deps.complete({});
		}
	};
}
