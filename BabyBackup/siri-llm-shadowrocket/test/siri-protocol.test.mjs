import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	IMAGE_GONE,
	IMAGE_NOTICE,
	SIRI_IMAGE_MODEL_ID,
	SIRI_MODEL_ID,
	SIRI_VISION_MODEL_ID,
	buildComposeBody,
	buildSiriBody,
	buildSiriImageBody,
	cleanSpeech,
	deriveSummary,
	describeShape,
	detectRequest,
	identifyFeature,
	newSessionId,
	parseSiriRequest,
	readSiriRequest,
	sessionIdOf,
	splitText,
	stripImages,
	userText,
} from "../src/core/siri-protocol.mjs";

/** 解析 SSE 文本为事件数组 */
function parseSse(sse) {
	return sse
		.trim()
		.split("\n\n")
		.map(block => {
			const lines = block.split("\n");
			const event = lines.find(l => l.startsWith("event: "))?.slice(7);
			const data = JSON.parse(lines.find(l => l.startsWith("data: "))?.slice(6) ?? "{}");
			return { event, data };
		});
}

describe("siri-protocol 请求识别与清理", () => {
	it("identifyFeature 按 UA 与 group 准确区分 chat / compose / vision", () => {
		assert.equal(identifyFeature("VisualIntelligence/1.0", {}), "vision");
		assert.equal(identifyFeature("WritingTools/2.1", {}), "compose");
		assert.equal(identifyFeature("Siri/1.0", { configuration: { response_configuration_group_id: "siri.visualIntelligenceCamera" } }), "vision");
		assert.equal(identifyFeature("Siri/1.0", { configuration: { response_configuration_group_id: "compose_none" } }), "compose");
		assert.equal(identifyFeature("Siri/1.0", { response_format: { json_schema: { content_property: "body" } } }), "compose");
		assert.equal(identifyFeature("Siri/1.0", { configuration: { response_configuration_group_id: "siri.multimodal.noRTI" } }), "chat");
	});

	it("detectRequest 区分 chat content 与 compose body", () => {
		assert.deepEqual(detectRequest({}), { mode: "chat", contentKey: "content" });
		assert.deepEqual(detectRequest({ response_format: { json_schema: { content_property: "draft" } } }), { mode: "compose", contentKey: "draft" });
		assert.deepEqual(detectRequest({ configuration: { response_configuration_group_id: "compose_none" } }), { mode: "compose", contentKey: "body" });
	});

	it("cleanSpeech 剥离唤起词但不破坏把千问当话题的问句", () => {
		assert.equal(cleanSpeech("嘿 Siri，帮我问千问今天天气怎么样"), "今天天气怎么样");
		assert.equal(cleanSpeech("让通义千问写一首诗"), "写一首诗");
		assert.equal(cleanSpeech("千问是什么模型"), "千问是什么模型");
		assert.equal(cleanSpeech("问千问"), "问千问");
	});

	it("parseSiriRequest 还原 assistant JSON、规范化 image/jpg MIME，stripImages 替换图片", () => {
		const req = {
			input: [
				{
					type: "message",
					message: {
						role: "user",
						content: [
							{ type: "text", text: "帮我问千问这是什么" },
							{ type: "image_url", image_url: { url: "data:image/jpg;base64,AAAA" } },
						],
					},
				},
				{
					type: "message",
					message: {
						role: "assistant",
						content: JSON.stringify({ content: "这是一只猫", suggestions: ["", "", ""], summary: "识图" }),
					},
				},
			],
		};
		const msgs = parseSiriRequest(req, { clean: true });
		assert.equal(msgs.length, 2);
		assert.equal(msgs[0].parts[0].text, "这是什么");
		assert.deepEqual(msgs[0].parts[1], { type: "image", mime: "image/jpeg", data: "AAAA" });
		assert.equal(msgs[1].parts[0].text, "这是一只猫");

		const stripped = stripImages(msgs, IMAGE_GONE);
		assert.deepEqual(stripped[0].parts[1], { type: "text", text: IMAGE_GONE });
		assert.ok(IMAGE_NOTICE.startsWith("[图片："));
		assert.equal(userText(msgs), "这是什么");
		assert.equal(deriveSummary(msgs), "这是什么");
	});

	it("sessionIdOf / newSessionId / splitText / describeShape", () => {
		assert.equal(sessionIdOf("https://prod-yabuli.qianwen.com/v1/sessions/responses"), "");
		assert.equal(sessionIdOf("https://prod-yabuli.qianwen.com/v1/sessions/sess_123-abc/responses?x=1"), "sess_123-abc");
		assert.match(newSessionId(), /^sess_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		// 不切坏 emoji
		assert.deepEqual(splitText("A🚀B✨C", 2), ["A🚀", "B✨", "C"]);
		assert.match(describeShape({ a: "x".repeat(40) }).a, /长度 40/);
	});

	it("readSiriRequest 对 compose 与 vision 不清理用户原话", () => {
		const body = {
			configuration: { response_configuration_group_id: "compose_none" },
			input: [{ type: "message", message: { role: "user", content: "问千问：写封请假邮件" } }],
		};
		const parsed = readSiriRequest(JSON.stringify(body), { "User-Agent": "WritingTools/1.0" }, "https://prod-yabuli.qianwen.com/v1/sessions/responses");
		assert.equal(parsed.feature, "compose");
		assert.equal(parsed.mode, "compose");
		assert.equal(parsed.messages[0].parts[0].text, "问千问：写封请假邮件");
	});
});

describe("siri-protocol SSE 响应构造", () => {
	const fixedNow = () => 1700000000;
	const fixedUuid = () => "11111111-2222-4333-8444-555555555555";

	it("首问含 session.created，追问不含 session.created，delta 拼接还原合法 JSON", () => {
		const first = parseSse(
			buildSiriBody({
				text: '你好，"世界"\n第二行',
				continueUrl: "https://example.com/",
				summary: "问候",
				session: { id: "sess_1", resumed: false },
				chunkSize: 4,
				now: fixedNow,
				uuid: fixedUuid,
			}),
		);
		assert.equal(first[0].event, "session.created");
		assert.equal(first.at(-1).event, "session.response.done");
		assert.equal(first.at(-1).data["session.response.done"].model, SIRI_MODEL_ID);
		const joined = first
			.filter(e => e.event === "session.response.choices[].items[].message.content[].text.value.delta")
			.map(e => e.data[e.event].delta)
			.join("");
		assert.deepEqual(JSON.parse(joined), { content: '你好，"世界"\n第二行', suggestions: ["", "", ""], summary: "问候" });

		const followup = parseSse(
			buildSiriBody({
				text: "追问回答",
				continueUrl: "https://example.com/",
				summary: "追问",
				model: SIRI_VISION_MODEL_ID,
				session: { id: "sess_1", resumed: true },
				now: fixedNow,
				uuid: fixedUuid,
			}),
		);
		assert.equal(followup[0].event, "session.response.created");
		assert.equal(followup.at(-1).data["session.response.done"].model, SIRI_VISION_MODEL_ID);
	});

	it("buildComposeBody 输出自定义 contentKey 与恰好 3 条 refinements", () => {
		const events = parseSse(
			buildComposeBody({
				text: "邮件正文",
				refinements: ["更简短", "更正式"],
				continueUrl: "https://example.com/",
				contentKey: "body",
				now: fixedNow,
				uuid: fixedUuid,
			}),
		);
		const valueDone = events.find(e => e.event === "session.response.choices[].items[].message.content[].text.value.done");
		const parsed = JSON.parse(valueDone.data[valueDone.event].value);
		assert.equal(parsed.body, "邮件正文");
		assert.deepEqual(parsed.refinements, ["更简短", "更正式", ""]);
	});

	it("buildSiriImageBody 输出 image_generator_call 事件链与 zaodian 结束 model", () => {
		const url = "https://yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com/yabuli/image-generation/prod/final/siri-llm/abcdef0123456789abcdef0123456789.jpg";
		const events = parseSse(
			buildSiriImageBody({
				url,
				width: 1024,
				height: 1024,
				prompt: "a cute cat",
				caption: "为你画了一只猫",
				summary: "画猫",
				continueUrl: "https://example.com/",
				now: fixedNow,
				uuid: fixedUuid,
			}),
		);
		assert.ok(events.some(e => e.event === "session.response.choices[].items[].image_generator_call.images[].added"));
		assert.equal(events.at(-1).data["session.response.done"].model, SIRI_IMAGE_MODEL_ID);
	});
});
