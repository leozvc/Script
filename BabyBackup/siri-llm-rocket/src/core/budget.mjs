import { LIMITS } from "./constants.mjs";

/**
 * 一次请求共用的时间预算（RA §4.4，阈值与公式见统一裁定表 / PM §3.5）。
 *
 *   钩子 timeout 90s
 *     └── 总预算 totalSec（10–80，默认 45）
 *           ├── 每一跳的超时：后面还有降级跳时 min(cap, max(12, floor(剩余 × 0.6)))，否则用完剩余
 *           ├── EOF/reset 重发：剩余 ≥ 10s
 *           ├── 去掉工具重试：剩余 ≥ 5s
 *           ├── 降级到下一跳：剩余 ≥ 8s
 *           ├── 发起生图：剩余 ≥ 15s
 *           └── 生图降级：剩余 ≥ 12s
 */

/**
 * 把总预算钳到合法范围。
 * @param {unknown} totalSec 配置值（秒）
 * @returns {number} 10–80 之间的整数；非法值为 45
 */
export function clampTotalSec(totalSec) {
	const value = Number.parseInt(totalSec, 10);
	if (!Number.isFinite(value) || value <= 0) return LIMITS.TIMEOUT_DEFAULT_SEC;
	return Math.min(LIMITS.TIMEOUT_MAX_SEC, Math.max(LIMITS.TIMEOUT_MIN_SEC, value));
}

/**
 * 创建时间预算。
 * @param {unknown} totalSec 总预算（秒）
 * @param {() => number} [nowFn] 当前毫秒时间（测试注入）
 * @returns {{totalMs:number,elapsedMs:()=>number,remainingMs:()=>number,remainingSec:()=>number,hopTimeoutMs:(hasNextHop?:boolean,capSec?:number)=>number,canRetryEof:()=>boolean,canStripTools:()=>boolean,canFallback:()=>boolean,canStartImage:()=>boolean,canFallbackImage:()=>boolean}} 预算
 */
export function createBudget(totalSec, nowFn = Date.now) {
	const totalMs = clampTotalSec(totalSec) * 1000;
	const started = nowFn();
	const elapsedMs = () => Math.max(0, nowFn() - started);
	const remainingMs = () => Math.max(0, totalMs - elapsedMs());
	const remainingSec = () => Math.floor(remainingMs() / 1000);
	const atLeast = seconds => () => remainingMs() >= seconds * 1000;

	/**
	 * 这一跳可以用多久。
	 * @param {boolean} [hasNextHop] 后面是否还有降级跳（有就要给后面留时间）
	 * @param {number} [capSec] 模型级超时上限（params.timeoutSec，10–80）
	 * @returns {number} 毫秒，至少 1000，且不超过剩余时间
	 */
	const hopTimeoutMs = (hasNextHop = false, capSec) => {
		const left = remainingMs();
		const cap = Number.isFinite(Number(capSec)) && Number(capSec) > 0 ? clampTotalSec(capSec) * 1000 : Number.POSITIVE_INFINITY;
		const planned = hasNextHop ? Math.max(LIMITS.HOP_MIN_SEC * 1000, Math.floor((left / 1000) * LIMITS.HOP_RATIO) * 1000) : left;
		return Math.max(Math.min(1000, left), Math.min(cap, planned, left));
	};

	return {
		totalMs,
		elapsedMs,
		remainingMs,
		remainingSec,
		hopTimeoutMs,
		canRetryEof: atLeast(LIMITS.EOF_RETRY_MIN_SEC),
		canStripTools: atLeast(LIMITS.STRIP_TOOLS_MIN_SEC),
		canFallback: atLeast(LIMITS.FALLBACK_MIN_SEC),
		canStartImage: atLeast(LIMITS.IMAGE_START_MIN_SEC),
		canFallbackImage: atLeast(LIMITS.IMAGE_FALLBACK_MIN_SEC),
	};
}
