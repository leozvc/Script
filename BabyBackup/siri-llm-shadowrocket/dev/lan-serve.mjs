import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { renderShadowrocket } from "../src/build-module.mjs";

/**
 * 局域网热调试静态文件服务（RA §6.2 通道 1）：
 * - 实时提供 /dist/*.js、/docs/* 以及动态绑定本机局域网 IP + 时间戳缓存破坏参数的 /Siri.LLM.shadowrocket.sgmodule；
 * - 手机小火箭直接导入 http://<LAN_IP>:<PORT>/Siri.LLM.shadowrocket.sgmodule，改代码后重新 build、小火箭下拉更新模块即可生效。
 *
 * 用法：node dev/lan-serve.mjs [--port 8090] [--host 0.0.0.0]
 */

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

const MIME = {
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".sgmodule": "text/plain; charset=utf-8",
	".png": "image/png",
	".json": "application/json; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
};

/** 挑一个局域网 IPv4 地址（优先 en0 / 192.168 / 10.） */
function detectLanIp() {
	const candidates = [];
	for (const [name, addrs] of Object.entries(networkInterfaces())) {
		for (const addr of addrs ?? []) {
			if (addr.family === "IPv4" && !addr.internal) candidates.push({ name, address: addr.address });
		}
	}
	const preferred = candidates.find(c => /^en0$/.test(c.name)) ?? candidates.find(c => /^192\.168\.|^10\./.test(c.address)) ?? candidates[0];
	return preferred?.address ?? "127.0.0.1";
}

function parseCli(argv) {
	let port = Number.parseInt(process.env.PORT ?? "8090", 10) || 8090;
	let host = process.env.HOST ?? "0.0.0.0";
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--port" && argv[i + 1]) port = Number.parseInt(argv[++i], 10) || port;
		else if (argv[i] === "--host" && argv[i + 1]) host = argv[++i];
	}
	return { port, host };
}

const pad = n => String(n).padStart(2, "0");
const nowStr = () => {
	const d = new Date();
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const { port, host } = parseCli(process.argv.slice(2));
const lanIp = detectLanIp();

const server = createServer((req, res) => {
	const rawUrl = new URL(req.url ?? "/", `http://${req.headers.host || `${lanIp}:${port}`}`);
	const pathname = decodeURIComponent(rawUrl.pathname);

	// 动态生成指向当前 Host + 带时间戳的 .sgmodule，避免小火箭缓存旧脚本
	if (pathname === "/" || pathname === "/Siri.LLM.shadowrocket.sgmodule") {
		const reqHost = req.headers.host || `${lanIp}:${port}`;
		const body = renderShadowrocket({ version, date: nowStr(), scriptBase: `http://${reqHost}/dist`, cacheBust: String(Date.now()) });
		res.writeHead(200, { "Content-Type": MIME[".sgmodule"], "Cache-Control": "no-store" });
		return res.end(body);
	}

	// 只允许访问 dist/ 与 docs/ 下的静态文件
	const safePath = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
	if (!safePath.startsWith("/dist/") && !safePath.startsWith("/docs/")) {
		res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
		return res.end("Not Found");
	}
	const full = join(ROOT, safePath);
	if (!full.startsWith(ROOT) || !existsSync(full)) {
		res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
		return res.end("Not Found (run `npm run build` first)");
	}
	const ext = extname(full).toLowerCase();
	res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream", "Cache-Control": "no-store" });
	res.end(readFileSync(full));
});

server.listen(port, host, () => {
	console.log(`Shadowrocket 局域网调试服务已启动：`);
	console.log(`  模块安装 URL：http://${lanIp}:${port}/Siri.LLM.shadowrocket.sgmodule`);
	console.log(`  静态脚本前缀：http://${lanIp}:${port}/dist`);
	console.log(`提示：改完代码后运行 \`npm run build\`，再在小火箭里下拉更新模块即可（已自动附加 ?v= 破除缓存）。`);
});
