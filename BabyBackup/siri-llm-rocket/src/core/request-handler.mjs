import { complete } from "../runtime/done.mjs";
import { headerOf, httpFetch } from "../runtime/fetch.mjs";
import { createLogger } from "../runtime/log.mjs";
import { notify } from "../runtime/notify.mjs";
import { createBudget } from "./budget.mjs";
import { capsOf, getEffectiveConfig, loadActive, loadSettings, patchActive, redactSecrets } from "./config-store.mjs";
import { generateImage, IMAGE_TOOL, publishImage } from "./image-gen.mjs";
import { BLANK_REFINEMENTS, composeSystem, DEFAULT_VISION_PROMPT, defaultSystemPrompt, describeNow, noVisionText, splitCompose, visionSummary } from "./prompts.mjs";
import { executePlan, imageRejected, parseInlineOverride, planRoute } from "./router.mjs";
import { getSession, saveSessionTurn } from "./session-store.mjs";
import {
	buildComposeBody,
	buildSiriBody,
	buildSiriImageBody,
	deriveSummary,
	describeShape,
	detectRequest,
	identifyFeature,
	newSessionId,
	parseSiriRequest,
	sessionIdOf,
	SIRI_VISION_MODEL_ID,
	SSE_HEADERS,
	stripImages,
	userText,
} from "./siri-protocol.mjs";
import { recordPass, recordRequest } from "./state-store.mjs";

const FALLBACK_SITE = "https://m.qianwen.com/";
const lines = (...p) => p.filter(Boolean).join("\n");
const reasonOf = e => e?.message ?? String(e);

function readSiriRequest(raw, headers, log) {
	try {
		const body = typeof raw === "string" ? JSON.parse(raw) : raw;
		log.debug("req:", JSON.stringify(describeShape(body)));
		const detected = detectRequest(body);
		const feature = identifyFeature(headerOf(headers, "user-agent"), body);
		const messages = parseSiriRequest(body, { clean: feature === "chat" });
		return messages.length ? { messages, ...detected, feature } : null;
	} catch {
		return null;
	}
}

function applyOverride(messages, feature, settings) {
	let idx = -1;
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") { idx = i; break; }
	if (idx < 0) return { messages, override: null };
	const msg = messages[idx];
	const ti = msg.parts.findIndex(p => p.type === "text");
	if (ti < 0) return { messages, override: null };
	const parsed = parseInlineOverride(msg.parts[ti].text, feature, settings);
	if (!parsed.override) return { messages, override: null };
	const parts = msg.parts.map((p, i) => (i === ti ? { ...p, text: parsed.text } : p));
	return { messages: messages.map((m, i) => (i === idx ? { ...m, parts } : m)), override: parsed.override };
}

function appendCitations(text, citations, style) {
	if (style !== "footnote" || !Array.isArray(citations) || !citations.length) return text;
	const seen = new Set();
	const out = [];
	for (const c of citations) {
		const u = String(c?.url ?? "").trim();
		if (!u || seen.has(u)) continue;
		seen.add(u);
		out.push(c.title ? `${c.title} (${u})` : u);
		if (out.length >= 3) break;
	}
	return out.length ? `${text}\n\n${out.join("\n")}` : text;
}

async function runImageGen(imageSlot, messages, call, replyText, budget, { fetchFn, now }) {
	const prompt = String(call.arguments?.prompt ?? "").trim() || userText(messages);
	const caption = String(call.arguments?.caption ?? "").trim() || replyText.trim() || prompt;
	if (!prompt) return { ok: false, kind: "image", text: "画图失败：无提示词", error: "no prompt" };
	if (!budget.canStartImage()) return { ok: true, kind: "text", text: lines("时间不足以画图，提示词：", prompt), error: "image budget low" };
	const cands = [imageSlot, ...(imageSlot.fallback ?? [])];
	let lastErr = null;
	for (let i = 0; i < cands.length; i++) {
		if (i > 0 && !budget.canFallbackImage()) break;
		const c = cands[i];
		try {
			const bytes = await generateImage(c, prompt, { timeoutMs: budget.hopTimeoutMs(i < cands.length - 1, c.model?.params?.timeoutSec), fetchFn, now });
			const pub = publishImage(bytes);
			return { ok: true, kind: "image", text: caption, image: { url: pub.url, width: pub.width, height: pub.height, prompt } };
		} catch (e) {
			lastErr = e;
		}
	}
	const reason = reasonOf(lastErr);
	return { ok: false, kind: "image", text: lines("画图失败", reason, prompt), error: reason };
}

export function createRequestHandler(deps = {}) {
	const fetchFn = deps.fetchFn ?? httpFetch;
	const nowFn = deps.now ?? Date.now;
	const doneFn = deps.complete ?? complete;
	const notifyFn = deps.notify ?? notify;
	const loggerFactory = deps.createLogger ?? createLogger;

	return async function handle(request = {}) {
		let finished = false;
		let curSettings = null;
		const finish = p => {
			if (finished) return;
			finished = true;
			doneFn(p);
		};
		try {
			const settings = (curSettings = loadSettings());
			const active = loadActive();
			const log = loggerFactory("request", () => settings.global.logLevel);
			const parsed = readSiriRequest(request.body, request.headers, log);
			if (!parsed) {
				notifyFn("Siri 大模型", "未识别请求，已放行千问", "可开启 DEBUG 查看");
				return finish({});
			}

			const { mode, contentKey, feature } = parsed;
			const effective = getEffectiveConfig(settings, active);
			if (effective.toggles[feature] === false) {
				recordPass(feature);
				return finish({});
			}

			const existingId = sessionIdOf(request.url);
			const saved = existingId ? getSession(existingId, nowFn()) : null;
			const session = { id: existingId || newSessionId(), resumed: !!existingId };
			const before = existingId && !parsed.messages.some(m => m.role === "assistant") ? (saved?.messages ?? []) : [];
			const { messages: curMsgs, override } = applyOverride(parsed.messages, feature, settings);

			if (override?.kind === "switchDefault") {
				const prof = settings.profiles[override.profileId];
				patchActive({ activeProfileId: override.profileId }, "voice");
				return finish({ response: { status: 200, headers: SSE_HEADERS, body: buildSiriBody({ text: `已切换默认预设：${prof?.name || override.profileId}`, continueUrl: FALLBACK_SITE, summary: "切换预设", session }) } });
			}

			const full = [...before, ...curMsgs];
			const plan = planRoute({ feature, messages: full, effective, override, pinnedTarget: saved?.pinnedTarget ?? null, now: nowFn() });
			const started = nowFn();

			if (!plan.ok) {
				const body = mode === "compose"
					? buildComposeBody({ text: plan.error, refinements: BLANK_REFINEMENTS, continueUrl: FALLBACK_SITE, contentKey, session })
					: buildSiriBody({ text: plan.error, continueUrl: FALLBACK_SITE, summary: "未配置", session });
				recordRequest({ ok: false, kind: "text", feature, ms: 0, chars: plan.error.length, error: plan.error, fallbackUsed: false, statusCode: null }, settings);
				return finish({ response: { status: 200, headers: SSE_HEADERS, body } });
			}

			const budget = createBudget(settings.global.timeoutSec, nowFn);
			const primary = plan.targets[0];
			const nowText = describeNow(new Date(nowFn()));
			const isCompose = mode === "compose";
			const isVision = feature === "vision";
			let outcome;
			let used = primary;
			let fellBackFrom = null;
			let statusCode = null;

			if (isVision && !capsOf(primary).vision) {
				outcome = { ok: false, kind: "text", text: noVisionText(primary), error: "no vision" };
			} else {
				const canDraw = !isCompose && !isVision && !!effective.slots.image && capsOf(primary).tools;
				const input = isVision || capsOf(primary).vision ? full : stripImages(full);
				const sys = isCompose ? composeSystem(settings.prompts.compose) : isVision ? settings.prompts.vision || DEFAULT_VISION_PROMPT : settings.prompts.chat || defaultSystemPrompt(canDraw);
				const res = await executePlan({ plan, baseReq: { system: `${sys}\n\n${nowText}`, messages: input, ...(canDraw ? { tools: [IMAGE_TOOL] } : {}) }, budget, settings, fetchFn, now: nowFn, log });
				used = res.usedTarget;
				fellBackFrom = res.fellBackFrom ?? null;
				statusCode = res.ok ? (res.reply.status ?? 200) : (res.error?.status ?? null);
				if (!res.ok) {
					const errText = redactSecrets(reasonOf(res.error), settings);
					outcome = { ok: false, kind: "text", text: lines("请求失败", `${used.provider.name} \u00b7 ${used.model.id}`, errText, imageRejected(res.error) ? "可能不支持识图" : ""), error: errText, ...(isCompose ? { refinements: BLANK_REFINEMENTS } : {}) };
				} else if (isCompose) {
					const sp = splitCompose(res.reply.text);
					outcome = sp.body ? { ok: true, kind: "text", text: sp.body, refinements: sp.refinements } : { ok: false, kind: "text", text: "空回复", refinements: BLANK_REFINEMENTS, error: "empty" };
				} else {
					const imgCall = !isVision && (res.reply.toolCalls ?? []).find(c => c.name === IMAGE_TOOL.name);
					if (imgCall && effective.slots.image) outcome = await runImageGen(effective.slots.image, full, imgCall, res.reply.text, budget, { fetchFn, now: nowFn });
					else {
						const text = appendCitations(res.reply.text.trim(), res.reply.citations, settings.global.webSearchCitationStyle);
						outcome = text ? { ok: true, kind: "text", text } : { ok: false, kind: "text", text: "空回复", error: "empty" };
					}
				}
			}

			recordRequest(
				{
					ok: outcome.ok,
					kind: outcome.kind,
					feature,
					slot: plan.slot,
					providerId: used.provider.id,
					providerName: used.provider.name,
					modelId: used.model.id,
					statusCode,
					fallbackUsed: !!fellBackFrom,
					...(fellBackFrom && { fellBackFrom: `${fellBackFrom.provider.id}/${fellBackFrom.model.id}` }),
					...(override?.via && { triggerMatched: override.via }),
					ms: nowFn() - started,
					chars: outcome.text.length,
					error: outcome.error,
				},
				settings,
			);

			if (outcome.ok) {
				const pinned = override || saved?.pinnedTarget ? { providerId: used.provider.id, modelId: used.model.id, slot: plan.slot } : null;
				saveSessionTurn(session.id, [...full, { role: "assistant", parts: [{ type: "text", text: outcome.text }] }], pinned, nowFn());
			}

			const continueUrl = used.provider.siteUrl || FALLBACK_SITE;
			const body = isCompose
				? buildComposeBody({ text: outcome.text, refinements: outcome.refinements ?? BLANK_REFINEMENTS, continueUrl, contentKey, session })
				: isVision
					? buildSiriBody({ text: outcome.text, continueUrl, summary: visionSummary(outcome.text), model: SIRI_VISION_MODEL_ID, session })
					: outcome.ok && outcome.kind === "image"
						? buildSiriImageBody({ ...outcome.image, caption: outcome.text, summary: deriveSummary(full), continueUrl, session })
						: buildSiriBody({ text: outcome.text, continueUrl, summary: deriveSummary(full), session });
			finish({ response: { status: 200, headers: SSE_HEADERS, body } });
		} catch (error) {
			if (!finished) {
				const msg = error instanceof SyntaxError ? "数据格式有误" : redactSecrets(reasonOf(error), curSettings).slice(0, 80);
				notifyFn("Siri 大模型", "脚本出错，已放行千问", msg);
			}
			finish({});
		}
	};
}

export const run = () => createRequestHandler()(globalThis.$request ?? {});
