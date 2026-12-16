<p align="center">
  <img src="docs/icon.png" width="180" alt="Siri 大模型 (Shadowrocket) 图标">
</p>

<h1 align="center">Siri 大模型 (Shadowrocket)</h1>

<p align="center">
  <img src="https://img.shields.io/badge/Shadowrocket-%E4%B8%93%E5%B1%9E%E9%80%82%E9%85%8D-3b82f6?style=flat-square" alt="Shadowrocket">
  <img src="https://img.shields.io/badge/iOS-18%2B-111827?style=flat-square" alt="iOS 18+">
  <img src="https://img.shields.io/badge/Providers-17%20%E9%A2%84%E7%BD%AE%20%2B%20%E8%87%AA%E5%AE%9A%E4%B9%89-10b981?style=flat-square" alt="Providers">
  <img src="https://img.shields.io/badge/Serverless-%E7%BA%AF%E6%9C%AC%E5%9C%B0%E8%BF%90%E8%A1%8C-8b5cf6?style=flat-square" alt="Serverless">
</p>

> 基于 [BabyBackup/siri-llm](../siri-llm)（作者：baby）面向 **Shadowrocket（小火箭）** 从零重构与增强的多厂商、多模型版本。无需独立服务器，全部脚本在手机本地运行（同时提供可选的本地/NAS 轻量 Go 网关）。

把国行 Apple Intelligence / Siri 的通用问答、追问、写作工具「撰写」、相机视觉智能与轻量生图（原本转给千问）接管到你自己的大模型，并通过移动端 Web 控制台、语音触发词或 iOS 快捷指令自由切换厂商与模型。

## 核心特性

- **Shadowrocket 深度原生适配**：剥离 Surge 专属 `[Panel]` / `engine=webview` / `#!arguments` 语法，采用小火箭兼容的紧凑 `[Script]` 定义；补齐 `$persistentStore` 删键、顶层 `body` 防回显、`Uint8Array` / `ArrayBuffer` 兼容，并针对 iOS 50 MB Network Extension 内存上限进行严格分包与体积门禁控制。
- **多厂商、多协议与 17 套预置模板**：原生支持 `openai-chat`、`openai-responses`、`anthropic-messages`、`gemini-generateContent` 四大对话协议及 OpenAI / Gemini 生图，内置 OpenAI、Claude、Gemini、DeepSeek、Grok、百炼、OpenRouter、硅基流动、火山方舟、智谱、Kimi、MiniMax、Groq、OneAPI、Azure OpenAI、Ollama 与自定义模板。
- **按能力槽位独立路由 & 预设 Profile**：可分别为「对话 / 视觉智能 / 写作工具 / 联网搜索 / 生图」指派不同厂商和模型，并保存为多套预设方案一键切换。
- **三种极速切换方式**：
  1. **移动端 4-Tab Web 控制台**（快切 / 厂商 / 策略 / 诊断），支持一键拉取 `/v1/models`、连通性测速、导入导出与一键脱敏诊断报告；
  2. **Siri 语音 / 文本触发词**（如 `claude: ...`、`/r1 ...`、`深度思考 ...`、`联网搜索 ...`、`切换默认 深度推理`），内置防误触保护；
  3. **iOS 快捷指令 API**，可绑定到操作按钮（Action Button）、控制中心或锁屏小组件。
- **自动降级与熔断**：每个能力槽位支持最多 2 个备选模型（3 跳预算分配），主模型超时、限流或 5xx 时在剩余时间内自动切换备用厂商，连续失败自动熔断冷却。
- **隐私与安全隔离**：控制台接口全 `POST`、零 CORS、跨站拦截；API Key 只写不回显，修改 Base URL 或鉴权方式时强制重填；支持可选 PIN 锁（含密钥导出必须验证 PIN）；禁止通过公网明文 `http://` 发送密钥。
- **可选 Mode B1 轻量 Go 网关**：详见 [gateway/README.md](gateway/README.md)，纯标准库零依赖，适合把家里 Mac / NAS 上的 Ollama、LM Studio 或多家云端模型统一聚合为一个本地 Provider；离开家后自动探活回落云端直连。

## 快速安装

> **注意**：安装前请先在 Shadowrocket 中**禁用或删除原版 `Siri 大模型` 模块**，避免脚本规则冲突。

1. 确认 Shadowrocket 已开启 **HTTPS 解密（MITM）**，并在 iOS **设置 → 通用 → 关于本机 → 证书信任设置** 中信任小火箭根证书。
2. 建议保持 Shadowrocket 的「允许局域网连接」处于**关闭**状态。
3. 打开 Shadowrocket → **配置 → 模块 → 右上角 `+`**，填入以下模块地址并启用：

```text
https://raw.githubusercontent.com/githubdulong/Script/master/BabyBackup/siri-llm-shadowrocket/Siri.LLM.shadowrocket.sgmodule
```

4. 导入后小火箭会将模块与 5 个 `.js` 脚本缓存在手机本地，日常使用**完全不依赖电脑或局域网**。

## 打开设置面板

启用模块并连接 Shadowrocket 后，打开：

**iOS 设置 → Apple 智能与 Siri → 千问 → 反馈与申诉**

系统会自动跳转进入「Siri 大模型」移动端 Web 控制台（也可点右上/右下角在 Safari 中打开并「添加到主屏幕」作为快捷图标）：

1. 在 **厂商** 页点「新增」→ 选择预置模板或自定义 → 填好 Base URL 与 API Key → 点 **拉模型**（或手动输入模型 ID）→ 点 **测速** → **保存**（首次保存会自动把第一个模型设为默认对话模型）。
2. 在 **快切** 页按需为对话、视觉、写作、联网搜索、生图分配模型，或保存为常用预设 Profile。
3. 呼出 Siri 提问即可验证，并在 **诊断** 页查看耗时、命中模型、状态码与脱敏日志。

## 详细文档

- 完整使用说明（控制台、槽位、触发词、快捷指令、安全与常见问题）：[docs/USAGE.md](docs/USAGE.md)
- 开发、构建、体积门禁、真机调试与自托管说明：[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)
- 可选本地 / NAS Go 网关（Mode B1）：[gateway/README.md](gateway/README.md)

## 与原版 `siri-llm` 的关系

- 原版 [BabyBackup/siri-llm](../siri-llm) 面向 Surge / Loon / Quantumult X / Stash；本目录 `siri-llm-shadowrocket` 专为 Shadowrocket 场景设计，保留独立的源码、构建门禁和 `.sgmodule`，互不干扰。
- 如果你之前在同设备上用过原版 `siri-llm`，首次打开新版控制台会自动兼容迁移 v1 配置到 v2（并保留 `SiriLLMSettings_v1_backup` 备份）。

## 真机验证说明

- 已在真机 iPhone + Shadowrocket 上完成 Web 控制台加载、厂商与模型配置、Siri 对话等核心链路实测验证。
- 受 Shadowrocket 脚本模型限制，Siri 回复为**完整生成后一次性返回**（非逐字流式输出），建议优先选用响应速度快的模型，并按需关闭默认深度思考。

## 免责声明

本项目仅供学习交流使用，请在合法合规的前提下使用。与千问及其关联公司无关，使用产生的任何后果由使用者自行承担。

## License & 致谢

- 本项目采用 [MIT License](LICENSE)。
- 感谢 [baby (Yu9191)](../siri-llm) 提供原版 `siri-llm` 协议实现与设计参考，以及 [githubdulong/Script](https://github.com/githubdulong/Script) 的长期维护。
