import { createAccountHandler } from "../core/account.mjs";
import { getEffectiveConfig, loadActive, loadSettings } from "../core/config-store.mjs";
import { fetchBalance } from "../core/providers/index.mjs";
import { getSafeSummary } from "../core/state-store.mjs";
import { complete, respondJson } from "../runtime/done.mjs";
import { createLogger } from "../runtime/log.mjs";

const handle = createAccountHandler({
	loadSettings,
	loadActive,
	getSafeSummary,
	getEffectiveConfig,
	fetchBalance,
	complete,
	respondJson,
	createLogger,
});

handle(globalThis.$request ?? {}).catch(() => complete({}));
