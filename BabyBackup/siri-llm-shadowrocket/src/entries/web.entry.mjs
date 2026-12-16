import * as config from "../core/config-store.mjs";
import { KEYS, VERSION } from "../core/constants.mjs";
import * as image from "../core/image-gen.mjs";
import * as llm from "../core/providers/index.mjs";
import { parseInlineOverride } from "../core/router.mjs";
import * as sessions from "../core/session-store.mjs";
import * as state from "../core/state-store.mjs";
import { complete, respondJson } from "../runtime/done.mjs";
import { createLogger } from "../runtime/log.mjs";
import { notify } from "../runtime/notify.mjs";
import { detectApp } from "../runtime/platform.mjs";
import * as storage from "../runtime/storage.mjs";
import { createWebApi } from "../web/web-api.mjs";
import { createAuth } from "../web/web-auth.mjs";

/**
 * Shadowrocket SiriLLM.web 入口：只处理 /siri-llm/api/* 全部 JSON API 与快捷指令接口。
 */
export function run() {
	const log = createLogger("web", () => config.loadSettings()?.global?.logLevel ?? "WARN");
	const onErr = error => {
		log.error(error?.message ?? error);
		complete(respondJson(500, { ok: false, code: "INTERNAL", error: "接口处理出错。" }));
	};
	try {
		const auth = createAuth(storage);
		const api = createWebApi({
			storage,
			auth,
			config,
			state,
			sessions,
			llm,
			image,
			router: { parseInlineOverride },
			notify,
			log,
			keys: KEYS,
			version: VERSION,
			platform: detectApp(),
		});
		const out = api.handle(globalThis.$request ?? {});
		if (out && typeof out.then === "function") return out.then(complete, onErr);
		complete(out);
	} catch (error) {
		onErr(error);
	}
}

run();
