import { respond, respondHtml, respondRedirect } from "../runtime/done.mjs";
import { isCrossSite, isTrustedNavigation } from "./web-auth.mjs";
import { UI_CSS, UI_SCRIPT } from "./web-ui.mjs";

/**
 * 控制台页面与入口处理器（SiriLLM.page 入口，不引入后端 API / 协议适配层 / constants，严控 ≤ 35 KB）。
 */

const OAUTH_HOST = "oauth2-open.qianwen.com";
const IMAGE_ORIGIN = "https://yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com";
const ENTRY_PATH = "/gateway/oauth/banned";
const PANEL_PATH = "/siri-llm/";
const MANIFEST_PATH = "/siri-llm/manifest.json";
// eslint-disable-next-line no-undef
const DEFAULT_VERSION = typeof __SIRI_LLM_VERSION__ === "string" ? __SIRI_LLM_VERSION__ : "dev";

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeJson = obj => JSON.stringify(obj).replace(/</g, "\\u003c");
const originOf = url => (/^(https:\/\/[^/?#\s]+)/i.exec(String(url ?? ""))?.[1] ?? "");

export function pageHeaders(nonce, { script = false, iconOrigin = "" } = {}) {
	const imgSrc = ["'self'", "data:", IMAGE_ORIGIN, ...(iconOrigin ? [iconOrigin] : [])].join(" ");
	const csp = ["default-src 'none'", `style-src 'nonce-${nonce}'`, ...(script ? [`script-src 'nonce-${nonce}'`] : []), `img-src ${imgSrc}`, "manifest-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"].join("; ");
	return { "Content-Security-Policy": csp, "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" };
}

function renderNotice({ heading, lines, nonce }) {
	const body = lines.map(l => `<p>${esc(l)}</p>`).join("");
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title><style nonce="${nonce}">body{margin:0;padding:36px 20px;font:15px/1.6 -apple-system,sans-serif;background:#f2f2f7;color:#1c1c1e}@media(prefers-color-scheme:dark){body{background:#000;color:#f2f2f7}}.b{max-width:420px;margin:0 auto;padding:18px;border-radius:14px;background:rgba(128,128,128,.12)}h1{font-size:18px;margin:0 0 8px}</style></head><body><div class="b"><h1>${esc(heading)}</h1>${body}</div></body></html>`;
}

function renderApp({ nonce, boot, iconUrl = "" }) {
	const iconTag = iconUrl ? `<link rel="apple-touch-icon" href="${esc(iconUrl)}">` : "";
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="Siri LLM"><link rel="manifest" href="${MANIFEST_PATH}">${iconTag}<title>Siri 大模型</title><style nonce="${nonce}">${UI_CSS}</style></head><body><div id="app"></div><script nonce="${nonce}">window.__BOOT__=${safeJson(boot)};${UI_SCRIPT}</script></body></html>`;
}

export function routePage(url) {
	const m = /^https:\/\/[^/?#]+(\/[^?#]*)(?:\?([^#]*))?/.exec(String(url ?? ""));
	if (!m) return { kind: "missing" };
	const [, path, query = ""] = m;
	if (path === ENTRY_PATH) return { kind: "entry" };
	if (path === MANIFEST_PATH) return { kind: "manifest" };
	if (path === PANEL_PATH || path === "/siri-llm") return { kind: "page", code: /(?:^|&)c=([0-9a-f]+)(?:&|$)/.exec(query)?.[1] ?? "" };
	return { kind: "missing" };
}

export function createWebPage({ auth, iconUrl = "", version = DEFAULT_VERSION }) {
	const safeIcon = originOf(iconUrl) ? iconUrl : "";
	const iconOrigin = originOf(safeIcon);
	return {
		handle(request) {
			const method = String(request?.method ?? "GET").toUpperCase();
			const headers = request?.headers ?? {};
			if (method !== "GET") return respond(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, "Method Not Allowed");
			const target = routePage(request?.url);
			if (target.kind === "entry") return respondRedirect(`https://${OAUTH_HOST}${PANEL_PATH}?c=${auth.issueBootstrap()}`);
			if (target.kind === "manifest") {
				const mf = { name: "Siri 大模型", short_name: "Siri LLM", start_url: PANEL_PATH, scope: PANEL_PATH, display: "standalone", background_color: "#f2f2f7", theme_color: "#007aff", ...(safeIcon ? { icons: [{ src: safeIcon, sizes: "192x192", type: "image/png" }] } : {}) };
				return respond(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, JSON.stringify(mf));
			}
			const nonce = auth.rand(16);
			if (target.kind !== "page") return respondHtml(404, renderNotice({ heading: "页面不存在", lines: ["请从主屏幕图标或系统设置进入。"], nonce }), pageHeaders(nonce));
			if (isCrossSite(headers)) return respondHtml(403, renderNotice({ heading: "已拦截跨站访问", lines: ["请直接点主屏幕图标，或从「设置 > 千问 > 反馈与申诉」进入。"], nonce }), pageHeaders(nonce));
			const fromCode = Boolean(target.code) && auth.consumeBootstrap(target.code);
			if (!fromCode && !isTrustedNavigation(headers)) return respondHtml(403, renderNotice({ heading: "链接已过期", lines: ["请点主屏幕图标，或回到「设置 > 千问 > 反馈与申诉」重开。"], nonce }), pageHeaders(nonce));
			const needPin = auth.pinEnabled();
			const boot = { mode: needPin ? "unlock" : "session", token: needPin ? auth.issueUnlock() : auth.issueSession(), fromEntry: fromCode, version };
			return respondHtml(200, renderApp({ nonce, boot, iconUrl: safeIcon }), pageHeaders(nonce, { script: true, iconOrigin }));
		},
	};
}
