# 使用说明（Shadowrocket 版）

`Siri 大模型 (Shadowrocket)` 是一套专为 **Shadowrocket（小火箭）** 打造的 Siri / Apple Intelligence 多厂商自定义 LLM 代理。默认采用 **Mode A（纯手机本地运行，无需服务器）**，同时支持接入可选的本地/NAS Go 网关（Mode B1）。

---

## 一、工作原理

模块仅对 3 个官方域名做 HTTPS 解密（不引入任何虚构域名），通过 5 个职责拆分、正则互斥的 `http-request` 脚本在手机本地完成处理：

| 脚本入口 | 拦截目标 | 作用 |
| --- | --- | --- |
| `SiriLLM.request` | `prod-yabuli.qianwen.com/v1/sessions/(<id>/)?responses` | 接管 Siri 对话、追问、写作工具「撰写」、相机视觉智能，按路由策略调用你配置的模型并转换为千问 SSE 协议返回；需要生图时调用生图接口 |
| `SiriLLM.account` | `oauth2-open.qianwen.com/gateway/oauth2/me` | 将 iOS 设置页中的千问账号名替换为当前「预设 · 模型 · 余额」 |
| `SiriLLM.image` | `yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com/.../siri-llm/*` | 直接从本地 `$persistentStore` 返回生成好的图片二进制数据，不经过外网 |
| `SiriLLM.page` | `oauth2-open.qianwen.com/gateway/oauth/banned` 与 `/siri-llm/` | 拦截设置页「反馈与申诉」跳转至本地 Web 控制台，下发页面 HTML、一次性鉴权码与 PWA Manifest |
| `SiriLLM.web` | `oauth2-open.qianwen.com/siri-llm/api/*` | 为控制台和 iOS 快捷指令提供全 POST JSON 接口（配置读写、拉取模型、连通性测速、预设切换、日志诊断、备份迁移） |

> **放行机制**：当某个功能的接管开关关闭、请求体超过 `2 MB` 上限或格式无法识别时，脚本会原样放行给千问；对话与模型请求均直接从手机发往你配置的大模型厂商，不再经过千问。

---

## 二、安装与前置检查

### 1. 前置条件
1. **禁用原版模块**：如果之前安装过原版 `Siri 大模型`，请先在 Shadowrocket 中禁用或删除。
2. **开启 MITM 并信任证书**：
   - Shadowrocket → **配置 → HTTPS 解密** → 开启「HTTPS 解密」；
   - 生成并安装 CA 证书；
   - iOS **设置 → 通用 → 关于本机 → 证书信任设置** → 打开 Shadowrocket 根证书的完全信任。
3. **关闭局域网共享（推荐）**：确认 Shadowrocket 设置中的「允许局域网连接」处于关闭状态，避免局域网设备通过代理访问本地控制台接口。

### 2. 导入模块
在 Shadowrocket → **配置 → 模块 → 右上角 `+`** 中输入：

```text
https://raw.githubusercontent.com/githubdulong/Script/master/BabyBackup/siri-llm-shadowrocket/Siri.LLM.shadowrocket.sgmodule
```

> **提示**：
> - 导入成功后，5 个 `.js` 脚本由小火箭缓存到手机本地沙盒，不会单独出现在「本地文件」列表里，属于正常现象。
> - 更新模块后建议关闭再重新开启一次 Shadowrocket 总开关，确保新脚本立即生效。
> - 若所在网络无法直连 GitHub，请先开启代理再执行导入或更新。

---

## 三、Web 控制台详解

进入方式：**iOS 设置 → Apple 智能与 Siri → 千问 → 反馈与申诉**。

控制台分为 4 个底部标签页，针对 iPhone 竖屏单手操作优化：

### 1. 快切（主面板）
- **当前状态卡**：显示当前激活的预设 Profile、主对话厂商与模型，以及是否处于临时微调状态。
- **预设 Profile 一键切换**：点击任意预设即可整套切换各能力槽位的模型与参数；临时修改某个槽位后，可一键「保存为新预设」或「恢复预设」。
- **能力槽位指派**：支持分别配置 5 个槽位：
  - `chat`（Siri 通用对话与追问）
  - `vision`（视觉智能 / 带图对话自动路由）
  - `compose`（写作工具「撰写」）
  - `webSearch`（联网搜索触发模式）
  - `image`（生图工具）
- **接管总开关**：可单独开启/关闭「对话」「写作」「视觉」「账号名」四项接管；关闭的项会原样交还给千问。

### 2. 厂商（Providers）
最多支持配置 **24 个厂商**，每个厂商最多收藏 **30 个模型**。

- **4 大对话协议**：
  - `openai-chat`：标准 OpenAI `/chat/completions`（兼容绝大多数中转与本地推理引擎）
  - `openai-responses`：OpenAI `/responses`（固定 `store: false`）
  - `anthropic-messages`：Anthropic Claude 原生 `/messages`
  - `gemini-generateContent`：Google Gemini 原生 `:generateContent`
- **17 套预置模板**：
  OpenAI、Claude、Gemini、DeepSeek、Grok、百炼（DashScope）、OpenRouter、硅基流动、火山方舟、智谱、Kimi、MiniMax、Groq、OneAPI、Azure OpenAI、Ollama（局域网）、自定义。
- **操作说明**：
  1. 点击「新增」选择模板，填入 **API Key**（自建免密服务如 Ollama 可选鉴权方式 `none`）；
  2. 点击 **拉模型** 自动调用上游 `/models` 并按对话 / 视觉 / 生图 / 其他自动分类，点选即可收藏；也可直接在「模型 ID」框输入自定义模型名后按回车或点击 `+`；
  3. 点击 **测速** 发送真实短提示验证连通性与耗时；若配置了生图模型，可使用 **试画** 验证本地分片图片回源；
  4. 点击 **保存**。首次添加厂商且当前尚未绑定对话槽位时，系统会自动将第一个模型绑定为默认 `chat` 模型。
- **高级选项**：支持自定义 `User-Agent`、`extraHeaders`（额外请求头）与 `extraBody`（额外请求体 JSON，如控制推理开关/强度）。

### 3. 策略（Routing / Prompts / Safety）
- **触发词快切**：管理前缀别名、自然语言触发开关、写作工具前缀开关以及思考/联网模式关键词。
- **降级与熔断**：
  - 每个槽位可配主模型 + 最多 2 个备选模型（最多 3 跳）；
  - 剩余时间预算不足 `8 秒` 时不再发起下一跳；
  - 同一厂商连续失败达到阈值（默认 `3` 次）自动进入熔断冷却（默认 `120` 秒），期间优先走其他可用厂商。
- **全局参数与提示词**：
  - 单次总超时：范围 `10–80 秒`，默认 `45 秒`（受小火箭脚本 90 秒钩子超时约束）；
  - 自定义 `chat` / `compose` / `vision` 系统提示词（每项最长 8000 字）；
  - `stripThinking`：默认开启，自动剥离推理模型开头的 `<think>...</think>`，避免 Siri 朗读思考过程；
  - 设置页账号名模板：默认 `{profile} · {model} · {balance}`，支持 `{profile}`、`{provider}`、`{model}`、`{balance}`，任意占位符为空时自动省略对应分段。
- **安全与快捷指令**：
  - 设置 / 清除 **PIN 锁**；
  - 生成或吊销 **iOS 快捷指令令牌**；
  - **备份与迁移**：导出/导入 JSON 配置（支持 `dryRun` 差异预览、兼容导入原版 v1 配置；导出含密钥必须先设 PIN 并验证）。

### 4. 诊断（Diagnostics）
- 展示最近最多 **30 条**请求记录（功能类型、命中厂商/模型、HTTP 状态码、耗时 ms、是否触发降级、命中触发词、错误摘要）。
- 支持按失败 / 降级 / 功能筛选，一键复制**已自动脱敏的 Markdown 诊断报告**。
- 查看本地存储占用，并可按需单独清空「请求统计与日志」「多轮追问会话」「本地生图缓存」或「v1 迁移备份」。

---

## 四、语音与文本触发词快切

在不打开设置页的情况下，可直接在 Siri 提问开头加入触发词临时指定本次模型或模式：

| 语法类型 | 示例 | 效果 |
| --- | --- | --- |
| 冒号前缀 | `claude: 帮我润色这段话` | 仅本次提问使用别名为 `claude` 的模型或预设 |
| 斜杠前缀 | `/r1 推导这个概率题` | 仅本次提问使用别名为 `r1` 的模型或预设 |
| 思考模式词 | `深度思考 为什么天空是蓝色的` | 提升推理强度（若存在 `deep-think` 预设则自动切换） |
| 联网模式词 | `联网搜索 今天苹果发布会有什么新品` | 路由到 `webSearch` 槽位并开启联网检索 |
| 自然语言 | `用 claude 帮我翻译这句话` | 识别动词 + 别名 + 衔接词，仅本次生效 |
| 切换默认预设 | `切换默认 深度推理` / `默认用 极速日常` | 永久切换当前默认预设并立刻回复确认 |

> **防误触设计**：
> - 当别名后紧跟「是什么 / 是谁 / 怎么样 / 官网 / 价格 / 对比」等话题询问词时（例如 `claude 是什么`），不会误触发切换；
> - 视觉智能（`vision`）默认不启用触发词解析；
> - 开启 `sessionPinning`（默认开启）后，同一次多轮追问会保持沿用首问命中的模型，直到开启新对话。

---

## 五、iOS 快捷指令（Shortcuts）联动

可将模型切换或接管开关绑定到 iPhone 操作按钮、控制中心或锁屏小组件：

1. 在 Web 控制台 **策略** 页生成并复制「快捷指令令牌」（仅展示一次，服务端仅存 SHA-256 哈希）。
2. 在 Apple「快捷指令」App 中新建快捷指令，添加 **获取 URL 内容**：
   - **方法**：`POST`
   - **请求头**：
     - `Content-Type`: `application/json`
     - `X-Shortcut-Token`: `<你刚才复制的令牌>`
   - **URL 与 JSON 请求体**（三选一）：

| 用途 | URL | 请求体示例 |
| --- | --- | --- |
| 查询当前状态 | `https://oauth2-open.qianwen.com/siri-llm/api/shortcut/status` | `{}` |
| 切换预设 Profile | `https://oauth2-open.qianwen.com/siri-llm/api/shortcut/switch` | `{"profileId":"fast-daily","notify":true}` |
| 单独切换某槽位 | `https://oauth2-open.qianwen.com/siri-llm/api/shortcut/switch` | `{"slot":"chat","providerId":"p_xxxx","modelId":"gpt-4.1-mini","notify":true}` |
| 开关接管项 | `https://oauth2-open.qianwen.com/siri-llm/api/shortcut/toggle` | `{"feature":"all"}`（或 `chat`/`compose`/`vision`/`account`，可带 `"enabled":true/false`） |

切换成功后（`notify: true`），小火箭会自动弹出本地通知提示当前生效的预设与模型。

---

## 六、功能与限制说明

1. **非流式一次性展示**：Shadowrocket 脚本无法向 Siri 增量推送 SSE 分片，需等待大模型完整生成后再一次性返回。日常建议选用低延迟模型，并将总超时控制在 `30–45 秒`。
2. **单次请求体上限 `2 MB`**：为防止触发 iOS Network Extension 50 MB 内存上限（OOM），`SiriLLM.request` 限制 `max-size=2097152`。超过 2 MB 的超大图请求脚本不会拦截，会原样放行给千问。
3. **轻量生图限制**：单图上限约 `3 MB`，在 `$persistentStore` 中按 `1 MB × 最多 4 片` 存储，最多保留最近 2 张（总分片不超过 4 片），超出自动清理旧图。
4. **追问上下文**：多轮追问保存在本地 `SiriLLMSessions`（最多保留 6 个会话、单会话最多 24 条消息、15 分钟过期）。
5. **安全提醒**：
   - API Key 必须是各厂商开发者平台的 API Key，不支持网页版订阅登录；
   - 公网地址必须使用 `https://`，仅内网/局域网地址（`localhost`、`*.local`、`10.x`、`172.16-31.x`、`192.168.x`）允许 `http://` 携带密钥；
   - 请务必关闭 Shadowrocket 的「允许局域网连接」，必要时在控制台开启 PIN 锁。

---

## 七、常见问题排查

- **「反馈与申诉」打开的是千问原页面**：检查小火箭是否连接、模块是否勾选启用、是否已开启 HTTPS 解密并信任根证书；确认未与原版 `siri-llm` 模块同时启用。
- **更新模块后还是旧界面 / 旧逻辑**：GitHub Raw 存在数分钟 CDN 缓存，可稍等片刻重新点「更新模块」，然后关闭并重新打开小火箭代理开关。
- **Siri 提示超时或无响应**：到控制台 **诊断** 页查看最近记录的 `statusCode`、`latencyMs` 与错误信息；若是模型推理过慢，请切换更快的模型或在厂商高级设置中关闭思考模式。
- **如何接入家里的 Ollama / NAS 网关**：参考 [gateway/README.md](../gateway/README.md) 部署 `siri-gateway`，然后在控制台按普通 `openai-chat` 厂商添加即可。
