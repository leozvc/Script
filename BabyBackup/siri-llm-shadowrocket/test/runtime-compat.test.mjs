import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createShadowrocketEnv } from "./shadowrocket-env.mjs";
import { detectApp, isShadowrocket } from "../src/runtime/platform.mjs";
import { getItem, getRaw, removeItem, setItem, updateItem } from "../src/runtime/storage.mjs";
import { headerOf, httpFetch, sanitizeHeaders } from "../src/runtime/fetch.mjs";
import { _resetDoneGuard, complete, respond, respondHtml, respondJson, respondRedirect } from "../src/runtime/done.mjs";
import { notify } from "../src/runtime/notify.mjs";
import { createLogger, redact } from "../src/runtime/log.mjs";
import { base64ToBytes, bytesToBase64, bytesToUtf8, compactBase64, sniffImageMime, sniffImageMimeFromB64, toUint8Array, utf8ByteLength, utf8ToBytes } from "../src/core/bytes.mjs";
import { clampTotalSec, createBudget } from "../src/core/budget.mjs";
import { createGatewayProbe, healthzUrl } from "../src/core/gateway-probe.mjs";
import { accountId, createAccountHandler, renderAccountName } from "../src/core/account.mjs";
import { createImageHandler, imageIdOf } from "../src/core/serve-image.mjs";
import { renderShadowrocket } from "../src/build-module.mjs";

describe("platform 宿主识别", () => {
	it("识别 $rocket 为 Shadowrocket，不被回退为 Surge", () => {
		assert.equal(detectApp({ $rocket: true }), "Shadowrocket");
		assert.equal(isShadowrocket({ $rocket: true }), true);
		assert.equal(detectApp({ $environment: { "surge-version": "5.0" } }), "Surge");
		assert.equal(isShadowrocket({ $environment: { "surge-version": "5.0" } }), false);
	});
});

describe("storage 适配层（修复 R1：removeItem 写空串 + getItem 空串回退）", () => {
	it("removeItem 写空串返回 true，getItem 读空串回退默认值", () => {
		const h = createShadowrocketEnv();
		const restore = h.install();
		try {
			assert.equal(setItem("SiriLLMSettings", { schemaVersion: 2 }), true);
			assert.deepEqual(getItem("SiriLLMSettings", null), { schemaVersion: 2 });

			assert.equal(removeItem("SiriLLMSettings"), true);
			assert.equal(h.backing.get("SiriLLMSettings"), "");
			assert.equal(getRaw("SiriLLMSettings"), null);
			assert.deepEqual(getItem("SiriLLMSettings", { fallback: true }), { fallback: true });
		} finally {
			restore();
		}
	});

	it("updateItem 写前重读并只修改目标字段", () => {
		const h = createShadowrocketEnv();
		const restore = h.install();
		try {
			setItem("SiriLLMActive", { v: 1, activeProfileId: "fast-daily", toggles: { chat: true } });
			const res = updateItem("SiriLLMActive", cur => ({ ...cur, activeProfileId: "multimodal-pro" }), {});
			assert.equal(res.ok, true);
			assert.deepEqual(getItem("SiriLLMActive"), { v: 1, activeProfileId: "multimodal-pro", toggles: { chat: true } });
		} finally {
			restore();
		}
	});
});

describe("fetch 适配层（修复 R3：禁 X-Surge-Proxy + 软超时 + binary 兼容）", () => {
	it("彻底剥离 X-Surge-Proxy / X-Surge-Policy / Host / Content-Length", async () => {
		const h = createShadowrocketEnv({
			httpHandler: () => ({ response: { status: 200, headers: { "content-type": "application/json" } }, data: '{"ok":true}' }),
		});
		const restore = h.install();
		try {
			const res = await httpFetch("https://api.example.com/v1/chat/completions", {
				method: "POST",
				headers: {
					Authorization: "Bearer sk-test",
					"X-Surge-Proxy": "US-Node",
					"x-surge-policy": "Proxy",
					Host: "evil.com",
					"Content-Length": "999",
				},
				body: { hello: "world" },
				timeoutMs: 12000,
			});
			assert.equal(res.status, 200);
			assert.equal(res.body, '{"ok":true}');
			assert.equal(h.httpCalls.length, 1);
			const sentHeaders = h.httpCalls[0].headers;
			assert.equal(headerOf(sentHeaders, "x-surge-proxy"), "");
			assert.equal(headerOf(sentHeaders, "x-surge-policy"), "");
			assert.equal(headerOf(sentHeaders, "host"), "");
			assert.equal(headerOf(sentHeaders, "authorization"), "Bearer sk-test");
			assert.equal(h.httpCalls[0].timeout, 12);
		} finally {
			restore();
		}
	});

	it("binary 模式同时兼容裸 ArrayBuffer 和 Uint8Array", async () => {
		const rawBuf = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
		const h = createShadowrocketEnv({
			httpHandler: () => ({ response: { statusCode: 200, headers: {} }, data: rawBuf }),
		});
		const restore = h.install();
		try {
			const res = await httpFetch("https://img.example.com/a.png", { method: "GET", binary: true, timeoutMs: 5000 });
			assert.equal(res.status, 200);
			assert.ok(res.body instanceof Uint8Array);
			assert.deepEqual(Array.from(res.body), [0x89, 0x50, 0x4e, 0x47]);
			assert.equal(h.httpCalls[0].binaryMode, true);
		} finally {
			restore();
		}
	});

	it("$httpClient 卡死永不回调时触发 JS 软超时兜底", async () => {
		const h = createShadowrocketEnv({
			httpHandler: () => null, // 永不回调
		});
		const restore = h.install();
		try {
			await assert.rejects(() => httpFetch("https://hang.example.com", { timeoutMs: 50 }), /超时/);
		} finally {
			restore();
		}
	});

	it("sanitizeHeaders 保留正常头并去除黑名单头", () => {
		const out = sanitizeHeaders({ "X-Api-Key": "k", "X-Surge-Proxy": "A", "X-Stash-Selected-Proxy": "B" });
		assert.deepEqual(out, { "X-Api-Key": "k" });
	});
});

describe("done / notify / log 适配层", () => {
	it("complete 单次守卫，respondHtml 不覆盖自定义 CSP", () => {
		const h = createShadowrocketEnv();
		const restore = h.install();
		_resetDoneGuard();
		try {
			const htmlRes = respondHtml(200, "<h1>ok</h1>", { "Content-Security-Policy": "default-src 'none'" });
			assert.equal(htmlRes.body, "<h1>ok</h1>");
			assert.equal(htmlRes.response.headers["Content-Security-Policy"], "default-src 'none'");
			assert.equal(htmlRes.response.headers["Cache-Control"], "no-store");
			assert.equal(complete(htmlRes), true);
			assert.equal(complete(respondJson(500, { err: 1 })), false);
			assert.equal(h.doneCalls.length, 1);

			_resetDoneGuard();
			complete({ response: { status: 200, headers: {}, body: "sse-body" } });
			assert.equal(h.doneCalls[1].body, "sse-body");
			assert.equal(h.doneCalls[1].response.body, "sse-body");

			const redir = respondRedirect("https://oauth2-open.qianwen.com/siri-llm/?c=abc");
			assert.equal(redir.response.status, 302);
			assert.equal(redir.response.headers.Location, "https://oauth2-open.qianwen.com/siri-llm/?c=abc");
		} finally {
			_resetDoneGuard();
			restore();
		}
	});

	it("notify 正常调用 $notification.post 且异常不外抛", () => {
		const h = createShadowrocketEnv();
		const restore = h.install();
		try {
			assert.equal(notify("标题", "副标题", "内容"), true);
			assert.equal(h.notifications.length, 1);
			assert.equal(h.notifications[0].title, "标题");
		} finally {
			restore();
		}
	});

	it("log 自动脱敏 API Key / Bearer / URL 参数 / 长 base64，且无 emoji", () => {
		const out = [];
		const logger = createLogger("test", () => "DEBUG", line => out.push(line));
		logger.info("Bearer sk-ant-1234567890abcdef", "https://api.example.com?key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz", "A".repeat(220));
		assert.equal(out.length, 1);
		assert.ok(!out[0].includes("1234567890abcdef"));
		assert.ok(!out[0].includes("AIzaSyAbCdEf"));
		assert.ok(out[0].includes("<base64 已省略>"));
		assert.ok(redact("x-shortcut-token: abcdef123456").includes("***"));
	});
});

describe("bytes 编解码与零重编图片头探测", () => {
	it("UTF-8 与 Base64 往返完全一致（含中文与四字节 Emoji）", () => {
		const sample = "你好 Shadowrocket 🚀✨ 123";
		const u8 = utf8ToBytes(sample);
		assert.equal(u8.length, utf8ByteLength(sample));
		assert.equal(bytesToUtf8(u8), sample);
		const b64 = bytesToBase64(u8);
		assert.equal(bytesToUtf8(base64ToBytes(b64)), sample);
		assert.equal(compactBase64(`data:image/png;base64,${b64.slice(0, 4)}\n${b64.slice(4)}`), b64);
		assert.deepEqual(Array.from(toUint8Array(u8.buffer)), Array.from(u8));
	});

	it("sniffImageMime & sniffImageMimeFromB64 正确识别 PNG / JPEG / WebP 宽高", () => {
		// 最小 PNG 头 (width=512, height=768)
		const png = new Uint8Array(24);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
		png[18] = 0x02; // 512
		png[22] = 0x03; // 768
		const pngInfo = sniffImageMimeFromB64(bytesToBase64(png));
		assert.equal(pngInfo.known, true);
		assert.equal(pngInfo.mime, "image/png");
		assert.equal(pngInfo.ext, "png");
		assert.equal(pngInfo.width, 512);
		assert.equal(pngInfo.height, 768);
		assert.equal(pngInfo.sizeBytes, 24);

		// 最小 JPEG SOF0 (width=640, height=480)
		const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x00]);
		const jpgInfo = sniffImageMime(jpg);
		assert.equal(jpgInfo.known, true);
		assert.equal(jpgInfo.mime, "image/jpeg");
		assert.equal(jpgInfo.width, 640);
		assert.equal(jpgInfo.height, 480);

		// 最小 WebP VP8X (width=800, height=600 => stored as -1)
		const webp = new Uint8Array(30);
		webp.set(utf8ToBytes("RIFF"), 0);
		webp.set(utf8ToBytes("WEBP"), 8);
		webp.set(utf8ToBytes("VP8X"), 12);
		const w = 799;
		const h = 599;
		webp[24] = w & 0xff;
		webp[25] = (w >> 8) & 0xff;
		webp[26] = (w >> 16) & 0xff;
		webp[27] = h & 0xff;
		webp[28] = (h >> 8) & 0xff;
		webp[29] = (h >> 16) & 0xff;
		const webpInfo = sniffImageMime(webp);
		assert.equal(webpInfo.known, true);
		assert.equal(webpInfo.mime, "image/webp");
		assert.equal(webpInfo.width, 800);
		assert.equal(webpInfo.height, 600);
	});
});

describe("budget 三级超时预算（裁定表：默认 45s、10–80s、PM §3.5 留白公式）", () => {
	it("非法值回落 45s，超界钳到 10–80s", () => {
		assert.equal(clampTotalSec(undefined), 45);
		assert.equal(clampTotalSec(5), 10);
		assert.equal(clampTotalSec(120), 80);
		assert.equal(clampTotalSec(60), 60);
	});

	it("各阶段阈值与 hopTimeoutMs 严格吻合裁定表", () => {
		let now = 1000;
		const b = createBudget(45, () => now);
		assert.equal(b.totalMs, 45000);
		// 有后续降级跳：floor(45 * 0.6) = 27s；受 capSec=25 限制 -> 25s
		assert.equal(b.hopTimeoutMs(true, 25), 25000);
		assert.equal(b.hopTimeoutMs(true), 27000);
		// 无后续降级跳：用完剩余
		assert.equal(b.hopTimeoutMs(false), 45000);

		now += 31000; // 剩余 14s
		assert.equal(b.remainingSec(), 14);
		assert.equal(b.canStartImage(), false); // <15s
		assert.equal(b.canFallbackImage(), true); // >=12s
		assert.equal(b.canRetryEof(), true); // >=10s
		assert.equal(b.canFallback(), true); // >=8s
		assert.equal(b.canStripTools(), true); // >=5s
		// 剩余 14s 且有下一跳：max(12, floor(14*0.6)=8) = 12s
		assert.equal(b.hopTimeoutMs(true), 12000);

		now += 8000; // 剩余 6s
		assert.equal(b.canFallback(), false); // <8s
		assert.equal(b.canStripTools(), true); // >=5s
	});
});

describe("gateway-probe Mode B1 探活与 60s 缓存", () => {
	it("healthzUrl 正确剥离 /v1 并拼接 /healthz", () => {
		assert.equal(healthzUrl("http://192.168.31.9:18765/v1"), "http://192.168.31.9:18765/healthz");
		assert.equal(healthzUrl("https://gw.example.com/api/v1/chat/completions"), "https://gw.example.com/api/healthz");
	});

	it("探测失败缓存 60s 内直接跳过，过期后再重测", async () => {
		let now = 10_000;
		let cache = null;
		let calls = 0;
		const probe = createGatewayProbe({
			getCache: () => cache,
			setCache: v => {
				cache = v;
			},
			now: () => now,
			fetch: async () => {
				calls++;
				if (calls === 1) throw new Error("ECONNREFUSED");
				return { status: 200 };
			},
		});
		assert.equal(await probe.isReachable("http://192.168.31.9:18765/v1"), false);
		assert.equal(calls, 1);
		now += 30_000; // 仍在 60s TTL 内
		assert.equal(await probe.isReachable("http://192.168.31.9:18765/v1"), false);
		assert.equal(calls, 1);
		now += 35_000; // 超过 60s
		assert.equal(await probe.isReachable("http://192.168.31.9:18765/v1"), true);
		assert.equal(calls, 2);
	});
});

describe("account & serve-image 业务核", () => {
	it("accountId 从 JWT sub 提取，renderAccountName 隐藏空段", async () => {
		const jwtPayload = bytesToBase64(utf8ToBytes(JSON.stringify({ sub: "user_42" })));
		assert.equal(accountId({ Authorization: `Bearer aaa.${jwtPayload}.bbb` }), "user_42");
		assert.equal(renderAccountName("{profile} · {model} · {balance}", { profile: "全能", model: "ds", balance: null }), "全能 · ds");

		let completed;
		const handle = createAccountHandler({
			loadSettings: () => ({ global: { accountText: "{profile} · {model} · {balance}", logLevel: "OFF" } }),
			loadActive: () => ({}),
			getSafeSummary: () => ({ activeProfile: { id: "p1", name: "极速" }, toggles: { account: true }, slots: { chat: { providerName: "DeepSeek", modelId: "deepseek-chat", alias: "ds" } } }),
			getEffectiveConfig: () => ({ slots: { chat: { provider: { id: "ds" } } } }),
			fetchBalance: async () => "¥12.3",
			complete: p => {
				completed = p;
			},
			respondJson,
		});
		await handle({ headers: { authorization: `Bearer x.${jwtPayload}.y` } });
		assert.equal(completed.response.status, 200);
		assert.deepEqual(JSON.parse(completed.response.body), { id: "user_42", name: "极速 · ds · ¥12.3" });
	});

	it("serve-image 命中返回 Uint8Array，未命中返回 404 不放行", () => {
		const url = "https://yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com/yabuli/image-generation/prod/final/siri-llm/0123456789abcdef0123456789abcdef.png";
		assert.equal(imageIdOf(url), "0123456789abcdef0123456789abcdef");

		let out;
		const sample = new Uint8Array([1, 2, 3, 4]);
		const hit = createImageHandler({
			readImageChunks: () => ({ mime: "image/png", b64: bytesToBase64(sample) }),
			complete: p => {
				out = p;
			},
			respond,
		});
		hit({ url });
		assert.equal(out.response.status, 200);
		assert.ok(out.response.body instanceof Uint8Array);
		assert.deepEqual(Array.from(out.response.body), [1, 2, 3, 4]);

		const miss = createImageHandler({
			readImageChunks: () => null,
			complete: p => {
				out = p;
			},
			respond,
		});
		miss({ url });
		assert.equal(out.response.status, 404);
		assert.ok(out.response.body instanceof Uint8Array);
	});
});

describe("build-module Shadowrocket 模块生成器", () => {
	it("生成 5 入口 + 3 MITM 域名，无 Surge 专有语法", () => {
		const text = renderShadowrocket({ version: "2.0.0", date: "2026-12-16 10:00:00", scriptBase: "https://example.com/repo/dist" });
		assert.ok(!text.includes("[Panel]"));
		assert.ok(!text.includes("engine=webview"));
		assert.ok(!text.includes("#!arguments"));
		assert.ok(!text.includes("{{{"));
		assert.ok(text.includes("SiriLLM.request = "));
		assert.ok(text.includes("SiriLLM.account = "));
		assert.ok(text.includes("SiriLLM.image = "));
		assert.ok(text.includes("SiriLLM.page = "));
		assert.ok(text.includes("SiriLLM.web = "));
		assert.ok(text.includes("max-size=2097152"));
		assert.ok(text.includes("timeout=90"));
		assert.ok(text.includes("max-size=262144"));
		assert.ok(text.includes("hostname = %APPEND% prod-yabuli.qianwen.com, oauth2-open.qianwen.com, yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com"));
	});
});
