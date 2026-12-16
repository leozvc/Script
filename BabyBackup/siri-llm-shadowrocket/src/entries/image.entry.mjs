import { KEYS } from "../core/constants.mjs";
import { createImageHandler } from "../core/serve-image.mjs";
import { readImageChunks } from "../core/state-store.mjs";
import { complete, respond } from "../runtime/done.mjs";
import { createLogger } from "../runtime/log.mjs";
import { getItem } from "../runtime/storage.mjs";

const log = createLogger("image", () => getItem(KEYS.SETTINGS, null)?.global?.logLevel ?? "WARN");
const handle = createImageHandler({ readImageChunks, complete, respond, log });

try {
	handle(globalThis.$request ?? {});
} catch {
	complete({});
}
