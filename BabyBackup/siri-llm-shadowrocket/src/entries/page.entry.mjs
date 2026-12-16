import { complete, respondHtml } from "../runtime/done.mjs";
import * as storage from "../runtime/storage.mjs";
import { createPageAuth } from "../web/web-auth.mjs";
import { createWebPage, pageHeaders } from "../web/web-page.mjs";

/**
 * Shadowrocket SiriLLM.page 入口：处理入口跳转、manifest 与控制台 HTML，严控 ≤ 35 KB。
 */
export function run() {
	try {
		// eslint-disable-next-line no-undef
		const iconUrl = typeof __SIRI_LLM_ICON__ === "string" ? __SIRI_LLM_ICON__ : "";
		complete(createWebPage({ auth: createPageAuth(storage), iconUrl }).handle(globalThis.$request ?? {}));
	} catch {
		complete(respondHtml(500, "<!doctype html><meta charset=utf-8><p>页面加载出错。</p>", pageHeaders("err")));
	}
}

run();
