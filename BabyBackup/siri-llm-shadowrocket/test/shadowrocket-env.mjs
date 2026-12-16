import vm from "node:vm";

/**
 * Shadowrocket 运行时沙盒模拟：
 * - 暴露 `$rocket`、`$persistentStore`（严格只接受字符串值，模拟小火箭底层语义）、`$httpClient`、`$notification`、`$done`、`$request`；
 * - 支持在隔离 `vm.Context` 中执行打包后的单文件 IIFE 脚本（不暴露 Node 的 `process` / `Buffer` / `TextDecoder` / `require`）。
 */

/**
 * 创建一个 Shadowrocket 宿主环境对象（可挂载到 globalThis 或传给 vm.createContext）。
 * @param {{store?:Record<string,string>,request?:object,httpHandler?:(method:string,req:object)=>Promise<{error?:unknown,response?:object,data?:unknown}>|{error?:unknown,response?:object,data?:unknown}}} [options]
 */
export function createShadowrocketEnv({ store = {}, request = {}, httpHandler } = {}) {
	const backing = new Map(Object.entries(store).map(([k, v]) => [k, String(v)]));
	const logs = [];
	const notifications = [];
	const httpCalls = [];
	const doneCalls = [];
	let resolveDone;
	const donePromise = new Promise(resolve => {
		resolveDone = resolve;
	});

	const $persistentStore = {
		read(key) {
			return backing.has(key) ? backing.get(key) : null;
		},
		write(val, key) {
			// Shadowrocket 的 $persistentStore.write 仅接受 string；传入非字符串返回 false
			if (typeof val !== "string") return false;
			backing.set(String(key), val);
			return true;
		},
	};

	const makeMethod = method => (req, cb) => {
		const recorded = { method, url: req.url, headers: { ...(req.headers ?? {}) }, body: req.body, timeout: req.timeout, binaryMode: Boolean(req["binary-mode"]) };
		httpCalls.push(recorded);
		if (!httpHandler) return cb(new Error("未配置 httpHandler"));
		Promise.resolve()
			.then(() => httpHandler(method, req))
			.then(
				res => {
					if (!res) return; // 允许模拟永不回调的卡死场景
					cb(res.error ?? null, res.response ?? { status: 200, headers: {} }, res.data ?? "");
				},
				err => cb(err),
			);
	};

	const $httpClient = {
		get: makeMethod("get"),
		post: makeMethod("post"),
		put: makeMethod("put"),
		delete: makeMethod("delete"),
		head: makeMethod("head"),
		patch: makeMethod("patch"),
	};

	const $notification = {
		post(title, subtitle, body) {
			notifications.push({ title, subtitle, body });
		},
	};

	const $done = payload => {
		doneCalls.push(payload);
		resolveDone(payload);
	};

	const env = {
		$rocket: true,
		$persistentStore,
		$httpClient,
		$notification,
		$request: request,
		$done,
		console: {
			log: (...args) => logs.push(args.join(" ")),
			warn: (...args) => logs.push(args.join(" ")),
			error: (...args) => logs.push(args.join(" ")),
		},
		setTimeout,
		clearTimeout,
	};

	return {
		env,
		backing,
		logs,
		notifications,
		httpCalls,
		doneCalls,
		donePromise,
		/**
		 * 将沙盒全局变量临时挂载到 globalThis 并返回清理函数（用于模块级单元测试）。
		 */
		install() {
			const keys = ["$rocket", "$persistentStore", "$httpClient", "$notification", "$request", "$done"];
			const saved = new Map();
			for (const k of keys) {
				if (k in globalThis) saved.set(k, globalThis[k]);
				globalThis[k] = env[k];
			}
			return () => {
				for (const k of keys) {
					if (saved.has(k)) globalThis[k] = saved.get(k);
					else delete globalThis[k];
				}
			};
		},
	};
}

/**
 * 在不含 Node API（无 Buffer / process / TextDecoder / crypto）的纯净 vm 沙盒中运行打包后的单文件脚本。
 * @param {string} code 打包后的 IIFE JS 代码
 * @param {Parameters<typeof createShadowrocketEnv>[0]} [options] 沙盒配置
 * @param {number} [waitMs] 等待 $done 的最长时间
 */
export async function runBundleInSandbox(code, options = {}, waitMs = 3000) {
	const harness = createShadowrocketEnv(options);
	const context = vm.createContext({ ...harness.env });
	context.globalThis = context;
	vm.runInContext(code, context, { timeout: waitMs });
	const donePayload = await Promise.race([
		harness.donePromise,
		new Promise((_, reject) => setTimeout(() => reject(new Error("沙盒脚本超时未调用 $done")), waitMs)),
	]);
	return { ...harness, donePayload };
}
