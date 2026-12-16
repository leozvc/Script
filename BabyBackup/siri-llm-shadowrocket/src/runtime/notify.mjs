/**
 * 弹一条系统通知。通知可能显示在锁屏上，调用方不要写入用户原话或密钥。
 * 环境里没有通知接口、或弹通知时出错都静默忽略：不能因为一条通知影响脚本结束。
 * @param {string} title 标题
 * @param {string} [subtitle] 副标题
 * @param {string} [body] 正文
 * @returns {boolean} 是否调用了通知接口
 */
export function notify(title, subtitle = "", body = "") {
	try {
		if (globalThis.$notification && typeof globalThis.$notification.post === "function") {
			globalThis.$notification.post(String(title), String(subtitle), String(body));
			return true;
		}
		if (typeof globalThis.$notify === "function") {
			globalThis.$notify(String(title), String(subtitle), String(body));
			return true;
		}
	} catch {
		// 忽略
	}
	return false;
}
