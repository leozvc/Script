import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/**
 * 各单文件产物的硬体积上限（字节，RA §3.1 + verifier 实施阶段联调裁定 #46）。
 * 任一产物超过上限，构建门禁直接失败。
 */
export const BUNDLE_BUDGETS = Object.freeze({
	"SiriLLM.request.js": 65 * 1024,
	"SiriLLM.web.js": 90 * 1024,
	"SiriLLM.page.js": 35 * 1024,
	"SiriLLM.account.js": 25 * 1024,
	"SiriLLM.image.js": 15 * 1024,
});

/**
 * 产物禁止出现的 ES2023+ 原型/宿主 API（esbuild target=es2022 不会 polyfill 原型方法）。
 */
export const FORBIDDEN_PATTERNS = Object.freeze([
	{ name: "Array.prototype.findLast", pattern: /\.findLast\s*\(/ },
	{ name: "Array.prototype.findLastIndex", pattern: /\.findLastIndex\s*\(/ },
	{ name: "Array.prototype.toSorted", pattern: /\.toSorted\s*\(/ },
	{ name: "Array.prototype.toReversed", pattern: /\.toReversed\s*\(/ },
	{ name: "Array.prototype.toSpliced", pattern: /\.toSpliced\s*\(/ },
	{ name: "Object.groupBy", pattern: /\bObject\.groupBy\s*\(/ },
	{ name: "structuredClone", pattern: /\bstructuredClone\s*\(/ },
	{ name: "TextDecoder", pattern: /\bnew\s+TextDecoder\s*\(/ },
	{ name: "TextEncoder", pattern: /\bnew\s+TextEncoder\s*\(/ },
]);

/**
 * esbuild 打包选项。五个入口打成 Shadowrocket 可直接加载的纯 ASCII IIFE 单文件。
 */
export const bundleOptions = {
	entryPoints: {
		"SiriLLM.request": "src/entries/request.entry.mjs",
		"SiriLLM.account": "src/entries/account.entry.mjs",
		"SiriLLM.image": "src/entries/image.entry.mjs",
		"SiriLLM.page": "src/entries/page.entry.mjs",
		"SiriLLM.web": "src/entries/web.entry.mjs",
	},
	outdir: "dist",
	bundle: true,
	format: "iife",
	platform: "browser",
	target: "es2022",
	charset: "ascii",
	minify: true,
	treeShaking: true,
	legalComments: "none",
	tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
	define: { __SIRI_LLM_VERSION__: JSON.stringify(version) },
};
