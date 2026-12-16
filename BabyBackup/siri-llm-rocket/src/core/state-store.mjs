import { getItem, removeItem, setItem } from "../runtime/storage.mjs";
import { utf8ByteLength } from "./bytes.mjs";
import { getEffectiveConfig, redactSecrets, SLOTS } from "./config-store.mjs";
import { KEYS, LIMITS } from "./constants.mjs";

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const chunkKey = (id, i) => `${KEYS.IMAGE_PREFIX}${id}${i ? `_${i}` : ""}`;

function migrateV1State() {
	const v1 = getItem(KEYS.V1_STATE, null);
	if (!isObj(v1)) return {};
	for (const e of Array.isArray(v1.images) ? v1.images : []) {
		const id = typeof e === "string" ? e : e?.id;
		const n = typeof e === "string" ? 1 : Number(e?.n) || 1;
		if (id) for (let i = 0; i < n; i++) removeItem(chunkKey(id, i));
	}
	removeItem(KEYS.V1_STATE);
	removeItem(KEYS.V1_PANEL_TOKEN);
	return { ok: Number(v1.ok) || 0, fail: Number(v1.fail) || 0, passed: Number(v1.passed) || 0 };
}

export function loadState() {
	const cur = getItem(KEYS.STATE, null);
	if (isObj(cur)) return cur;
	const m = migrateV1State();
	if (Object.keys(m).length) setItem(KEYS.STATE, m);
	return m;
}

function patchState(fn) {
	const next = fn({ ...loadState() });
	if (Array.isArray(next.history) && next.history.length > LIMITS.STATE_MAX_LOGS) next.history = next.history.slice(0, LIMITS.STATE_MAX_LOGS);
	while (Array.isArray(next.history) && next.history.length > 0 && utf8ByteLength(JSON.stringify(next)) > LIMITS.STATE_MAX_BYTES) next.history.pop();
	setItem(KEYS.STATE, next);
	return next;
}

export function recordRequest(entry, settings) {
	const clean = { ...entry, t: entry.t ?? Date.now(), ...(entry.error ? { error: redactSecrets(String(entry.error), settings).slice(0, LIMITS.LOG_ERROR_MAX_CHARS) } : {}) };
	return patchState(s => ({ ...s, ok: (s.ok ?? 0) + (clean.ok ? 1 : 0), fail: (s.fail ?? 0) + (clean.ok ? 0 : 1), last: clean, history: [clean, ...(Array.isArray(s.history) ? s.history : [])].slice(0, LIMITS.STATE_MAX_LOGS) }));
}

export function recordPass(feature) {
	return patchState(s => ({ ...s, passed: (s.passed ?? 0) + 1, history: [{ pass: true, feature, t: Date.now() }, ...(Array.isArray(s.history) ? s.history : [])].slice(0, LIMITS.STATE_MAX_LOGS) }));
}

export function recordTest(res, settings) {
	const clean = { ...res, t: res.t ?? Date.now(), ...(res.error ? { error: redactSecrets(String(res.error), settings).slice(0, LIMITS.LOG_ERROR_MAX_CHARS) } : {}) };
	return patchState(s => ({ ...s, test: clean }));
}

export function clearLogs() {
	return patchState(s => {
		const n = { ...s, ok: 0, fail: 0, passed: 0 };
		delete n.last;
		delete n.test;
		delete n.history;
		return n;
	});
}

export function recordCircuitSuccess(pid) {
	if (!pid) return;
	patchState(s => {
		if (!s.circuitBreaker?.[pid]) return s;
		const cb = { ...s.circuitBreaker };
		delete cb[pid];
		return { ...s, circuitBreaker: cb };
	});
}

export function recordCircuitFailure(pid, now = Date.now(), { threshold = 3, cooldownSec = 120, status = null, error = "", settings } = {}) {
	if (!pid) return;
	patchState(s => {
		const cb = isObj(s.circuitBreaker) ? { ...s.circuitBreaker } : {};
		const prev = isObj(cb[pid]) ? cb[pid] : { failures: 0, cooldownUntil: 0 };
		const failures = (prev.failures || 0) + 1;
		cb[pid] = { failures, cooldownUntil: failures >= threshold ? now + cooldownSec * 1000 : prev.cooldownUntil || 0, lastStatus: status ?? null, lastError: error ? redactSecrets(String(error), settings).slice(0, LIMITS.LOG_ERROR_MAX_CHARS) : "" };
		return { ...s, circuitBreaker: cb };
	});
}

export function isCircuitOpen(pid, now = Date.now()) {
	const e = loadState().circuitBreaker?.[pid];
	return !!(e && typeof e.cooldownUntil === "number" && e.cooldownUntil > now);
}

export const getBalanceCache = () => (isObj(loadState().balance) ? loadState().balance : null);
export const setBalanceCache = info => patchState(s => ({ ...s, balance: info ? { ...info, t: info.t ?? Date.now() } : null }));
export const getGatewayProbe = () => (isObj(loadState().gatewayProbe) ? loadState().gatewayProbe : null);
export const setGatewayProbe = entry => patchState(s => ({ ...s, gatewayProbe: entry }));

export function saveImageChunks(id, mime, b64) {
	const parts = Math.max(1, Math.ceil(b64.length / LIMITS.CHUNK_CHARS));
	if (parts > LIMITS.MAX_CHUNKS) throw new Error(`chunks ${parts} > ${LIMITS.MAX_CHUNKS}`);
	const written = [];
	try {
		for (let i = 0; i < parts; i++) {
			const k = chunkKey(id, i);
			const piece = b64.slice(i * LIMITS.CHUNK_CHARS, (i + 1) * LIMITS.CHUNK_CHARS);
			written.push(k);
			if (setItem(k, i ? { b64: piece } : { mime, b64: piece, ...(parts > 1 && { parts }) }) === false) throw new Error("image write failed");
		}
	} catch (err) {
		for (const k of written) removeItem(k);
		throw err;
	}
	patchState(s => {
		const kept = [...(Array.isArray(s.images) ? s.images : []), { id, n: parts }];
		let chunks = kept.reduce((sum, x) => sum + (x.n || 1), 0);
		while (kept.length > 1 && (kept.length > LIMITS.KEEP_IMAGES || chunks > LIMITS.KEEP_CHUNKS)) {
			const old = kept.shift();
			chunks -= old.n || 1;
			for (let i = 0; i < (old.n || 1); i++) removeItem(chunkKey(old.id, i));
		}
		return { ...s, images: kept };
	});
	return { chunks: parts };
}

export function readImageChunks(id) {
	const head = getItem(chunkKey(id, 0), null);
	const parts = head?.parts ?? 1;
	if (!head || typeof head.b64 !== "string" || !Number.isInteger(parts) || parts < 1 || parts > LIMITS.MAX_CHUNKS) return null;
	const pieces = [head.b64];
	for (let i = 1; i < parts; i++) {
		const p = getItem(chunkKey(id, i), null)?.b64;
		if (typeof p !== "string") return null;
		pieces.push(p);
	}
	return { mime: head.mime || "image/png", b64: pieces.join("") };
}

export function clearImages() {
	const st = loadState();
	for (const e of Array.isArray(st.images) ? st.images : []) for (let i = 0; i < (e.n || 1); i++) removeItem(chunkKey(e.id, i));
	patchState(s => ({ ...s, images: [] }));
}

export function getSafeSummary(settings, active, now = Date.now()) {
	const eff = getEffectiveConfig(settings, active);
	const slots = {};
	for (const slot of SLOTS) {
		const t = eff.slots[slot];
		slots[slot] = t ? { providerId: t.provider.id, providerName: t.provider.name, modelId: t.model.id, alias: t.model.alias || "" } : null;
	}
	const health = {};
	for (const [pid, info] of Object.entries(loadState().circuitBreaker ?? {})) {
		if (!isObj(info)) continue;
		const until = Number(info.cooldownUntil) || 0;
		health[pid] = { cooling: until > now, cooldownUntil: until, lastStatus: info.lastStatus ?? null };
	}
	return { activeProfile: eff.profile ? { id: eff.profile.id, name: eff.profile.name } : null, tuned: eff.tuned, slots, toggles: eff.toggles, health };
}
