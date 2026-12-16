import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { auditBundle } from "../build.mjs";
import { BUNDLE_BUDGETS } from "../bundle-options.mjs";
import { PATTERNS } from "../src/core/constants.mjs";
import { renderShadowrocket } from "../src/build-module.mjs";

const ROOT = new URL("..", import.meta.url).pathname;

describe("构建门禁规则与正则互斥检查", () => {
	it("auditBundle 拦截超体积、非 ASCII、ES2023+ API", () => {
		assert.equal(auditBundle("SiriLLM.image.js", "console.log(1);", 16).length, 0);
		assert.ok(auditBundle("SiriLLM.image.js", "a".repeat(16 * 1024), 16 * 1024).some(m => m.includes("超出上限")));
		assert.ok(auditBundle("SiriLLM.image.js", 'const s="中文";', 20).some(m => m.includes("非 ASCII")));
		assert.ok(auditBundle("SiriLLM.request.js", "arr.findLast(x=>x)", 20).some(m => m.includes("findLast")));
		assert.ok(auditBundle("SiriLLM.request.js", "arr.findLastIndex(x=>x)", 25).some(m => m.includes("findLastIndex")));
		assert.ok(auditBundle("SiriLLM.request.js", "arr.toSorted()", 20).some(m => m.includes("toSorted")));
	});

	it("page 与 web 两条 pattern 互斥且覆盖全部 Web 路径", () => {
		const pageRe = new RegExp(PATTERNS.page);
		const webRe = new RegExp(PATTERNS.web);

		const pageUrls = [
			"https://oauth2-open.qianwen.com/gateway/oauth/banned",
			"https://oauth2-open.qianwen.com/gateway/oauth/banned?foo=1",
			"https://oauth2-open.qianwen.com/siri-llm/",
			"https://oauth2-open.qianwen.com/siri-llm/?c=deadbeef",
			"https://oauth2-open.qianwen.com/siri-llm/manifest.json",
		];
		for (const u of pageUrls) {
			assert.equal(pageRe.test(u), true, `page 应匹配 ${u}`);
			assert.equal(webRe.test(u), false, `web 不应匹配 ${u}`);
		}

		const apiUrls = [
			"https://oauth2-open.qianwen.com/siri-llm/api/state",
			"https://oauth2-open.qianwen.com/siri-llm/api/providers/test?debug=1",
			"https://oauth2-open.qianwen.com/siri-llm/api/shortcut/switch",
			"https://oauth2-open.qianwen.com/siri-llm/api/unknown..path",
		];
		for (const u of apiUrls) {
			assert.equal(webRe.test(u), true, `web 应全量匹配 ${u}`);
			assert.equal(pageRe.test(u), false, `page 不应匹配 ${u}`);
		}

		// 正常 OAuth 路径必须放行，两者均不匹配
		assert.equal(pageRe.test("https://oauth2-open.qianwen.com/gateway/oauth2/token"), false);
		assert.equal(webRe.test("https://oauth2-open.qianwen.com/gateway/oauth2/token"), false);
	});

	it("模块模板不含 Surge 专有语法", () => {
		const mod = renderShadowrocket({ version: "2.0.0", date: "2026-12-16 00:00:00", scriptBase: "https://example.com/dist" });
		for (const forbidden of ["[Panel]", "engine=webview", "#!arguments", "SiriLLM.panel", "X-Surge-Proxy"]) {
			assert.equal(mod.includes(forbidden), false, `模块不应含 ${forbidden}`);
		}
	});

	it("检查已构建的 dist/*.js 满足体积 / 纯 ASCII / ES2022 门禁", t => {
		const existing = Object.keys(BUNDLE_BUDGETS).filter(file => existsSync(join(ROOT, "dist", file)));
		if (existing.length === 0) {
			t.skip("尚未执行 npm run build，跳过 dist 产物校验");
			return;
		}
		for (const file of existing) {
			const full = join(ROOT, "dist", file);
			const bytes = statSync(full).size;
			const content = readFileSync(full, "utf8");
			const issues = auditBundle(file, content, bytes);
			assert.deepEqual(issues, [], `${file} 门禁检查失败：${issues.join("; ")}`);
		}
	});
});
