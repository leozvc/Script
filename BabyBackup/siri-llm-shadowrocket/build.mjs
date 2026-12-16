import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { BUNDLE_BUDGETS, FORBIDDEN_PATTERNS, bundleOptions } from "./bundle-options.mjs";
import { renderShadowrocket } from "./src/build-module.mjs";

/**
 * 构建脚本：
 * 1. 把 5 个入口打包为纯 ASCII IIFE 单文件输出到 dist/；
 * 2. 生成 Shadowrocket 模块文件 Siri.LLM.shadowrocket.sgmodule；
 * 3. 执行体积门禁、纯 ASCII 检查、ES2023+ API 静态扫描（任一项失败退出码非 0）。
 *
 * 环境变量：
 * - SCRIPT_BASE：脚本托管 URL 前缀，如 https://example.com/siri-llm-shadowrocket/dist
 * - CACHE_BUST：可选，附在 script-path 后的 ?v=...（局域网热调试破除缓存用）
 */

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const scriptBase = process.env.SCRIPT_BASE ?? "";
const cacheBust = process.env.CACHE_BUST ?? "";

/**
 * 检查单个构建产物：体积、纯 ASCII、禁止 API。
 * @param {string} file 文件名
 * @param {string} content 文本内容
 * @param {number} bytes 字节数
 * @returns {string[]} 违规列表（为空表示通过）
 */
export function auditBundle(file, content, bytes) {
	const issues = [];
	const limit = BUNDLE_BUDGETS[file];
	if (limit && bytes > limit) issues.push(`${file} 体积 ${(bytes / 1024).toFixed(1)} KB 超出上限 ${(limit / 1024).toFixed(0)} KB`);
	for (let i = 0; i < content.length; i++) {
		if (content.charCodeAt(i) > 0x7f) {
			issues.push(`${file} 含非 ASCII 字符（偏移 ${i}，码点 U+${content.charCodeAt(i).toString(16).toUpperCase()}）`);
			break;
		}
	}
	for (const { name, pattern } of FORBIDDEN_PATTERNS) {
		if (pattern.test(content)) issues.push(`${file} 含禁止的 ES2023+/宿主 API：${name}`);
	}
	return issues;
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;

if (isMain) {
	const missing = Object.values(bundleOptions.entryPoints).filter(p => !existsSync(p));
	if (missing.length) {
		console.error(`缺少入口文件，无法构建：\n- ${missing.join("\n- ")}`);
		process.exit(1);
	}

	mkdirSync("dist", { recursive: true });
	await build({ ...bundleOptions, logLevel: "info" });

	const pad = n => String(n).padStart(2, "0");
	const now = new Date();
	const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
	const moduleFile = "Siri.LLM.shadowrocket.sgmodule";
	writeFileSync(moduleFile, renderShadowrocket({ version, date, scriptBase, cacheBust }));

	const failures = [];
	const report = [];
	for (const [file, limit] of Object.entries(BUNDLE_BUDGETS)) {
		const full = join("dist", file);
		const bytes = statSync(full).size;
		const content = readFileSync(full, "utf8");
		const pct = ((bytes / limit) * 100).toFixed(0);
		report.push(`  ${file.padEnd(20)} ${(bytes / 1024).toFixed(1).padStart(6)} KB / ${(limit / 1024).toFixed(0)} KB (${pct}%)`);
		failures.push(...auditBundle(file, content, bytes));
	}

	console.log(`\n产物审计：\n${report.join("\n")}`);
	console.log(`模块已生成：${moduleFile}（脚本前缀：${scriptBase || "相对文件名"}）`);

	if (failures.length) {
		console.error(`\n构建门禁未通过：\n- ${failures.join("\n- ")}`);
		process.exit(1);
	}
	console.log("构建门禁通过（体积 / 纯 ASCII / ES2022 兼容）。");
}
