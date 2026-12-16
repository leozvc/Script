import { base64ToBytes, utf8ToBytes } from "./bytes.mjs";

/**
 * 本地图片（拦截 yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com/.../siri-llm/<id>.<ext>）：
 * Siri 来取我们生成的图片时，从 SiriLLMImage_* 分片读出并返回字节（binary-body-mode=1），不访问外网。
 * 找不到时返回 404，不回源阿里 OSS（避免把伪造路径暴露出去）。
 */

const NOT_FOUND = utf8ToBytes("Not Found");
const ID_PATTERN = /\/siri-llm\/([0-9a-f]{8,64})\.(?:png|jpg|webp)(?:\?.*)?$/;

/**
 * 从地址里取图片 id。
 * @param {string} url 请求地址
 * @returns {string} id；格式不对时为空串
 */
export const imageIdOf = url => ID_PATTERN.exec(String(url ?? ""))?.[1] ?? "";

/**
 * 创建 image 脚本的处理函数。
 * @param {{readImageChunks:(id:string)=>({mime:string,b64:string}|null),complete:(payload:object)=>void,respond:Function,log?:{info:Function,warn:Function,error:Function}}} deps 依赖
 * @returns {(request:{url?:string}) => void} 处理函数（保证恰好调用一次 complete）
 */
export function createImageHandler(deps) {
	const log = deps.log ?? { info() {}, warn() {}, error() {} };
	return function handle(request = {}) {
		try {
			const id = imageIdOf(request.url);
			const image = id ? deps.readImageChunks(id) : null;
			if (!image || typeof image.b64 !== "string" || !image.b64) {
				log.warn(`本地没有这张图片：${id || "地址格式不对"}`);
				return deps.complete(deps.respond(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, NOT_FOUND));
			}
			const bytes = base64ToBytes(image.b64);
			log.info(`返回本地图片 ${id} · ${bytes.length} 字节`);
			deps.complete(deps.respond(200, { "Content-Type": image.mime || "image/png", "Cache-Control": "public, max-age=86400" }, bytes));
		} catch (error) {
			log.error("本地图片脚本出错：", error);
			deps.complete({});
		}
	};
}
