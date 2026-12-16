# 开发与构建说明

本文面向希望二次开发、本地调试、自托管脚本或部署 Mode B1 Go 网关的开发者。

---

## 一、环境要求与常用命令

- **Node.js**：`>= 20.3`（使用内置 `node:test` 测试框架）
- **Go**（仅可选网关需要）：`>= 1.25`（纯标准库，零外部依赖）

在 `BabyBackup/siri-llm-shadowrocket/` 目录下执行：

```bash
npm install          # 安装 esbuild
npm test             # 运行全部单元测试（57 项，离线无外网请求）
npm run build        # 打包 5 个产物 + 生成 .sgmodule + 执行全部门禁审计
npm run dev          # 启动本地 Web 控制台 Mock 预览（http://127.0.0.1:8787/siri-llm/）
npm run lan          # 启动局域网热调试服务（http://<LAN_IP>:8090/Siri.LLM.shadowrocket.sgmodule）
```

Go 网关测试与构建（详见 [gateway/README.md](../gateway/README.md)）：

```bash
cd gateway
go vet ./...
go test -v -race ./...
go build ./cmd/siri-gateway
```

---

## 二、目录结构

```text
BabyBackup/siri-llm-shadowrocket/
├── build.mjs                      # esbuild 打包、.sgmodule 生成与门禁审计脚本
├── bundle-options.mjs             # 5 入口配置、体积预算上限、ES2023+ 禁止 API 扫描清单
├── Siri.LLM.shadowrocket.sgmodule # 构建生成的 Shadowrocket 模块文件
├── dist/                          # 5 个纯 ASCII IIFE 单文件构建产物
├── dev/
│   ├── panel-server.mjs           # 本地浏览器控制台预览服务（Mock 上游与存储）
│   └── lan-serve.mjs              # 局域网真机热调试服务（自动附加 ?v= 破除缓存）
├── docs/
│   ├── icon.png                   # 模块图标
│   ├── USAGE.md                   # 用户使用说明
│   └── DEVELOPMENT.md             # 本文档
├── gateway/                       # 可选 Mode B1 轻量 Go 网关（纯标准库）
├── src/
│   ├── build-module.mjs           # Shadowrocket .sgmodule 渲染器
│   ├── entries/                   # 5 个脚本入口（request / account / image / page / web）
│   ├── runtime/                   # Shadowrocket 运行时适配层（storage / fetch / done / platform / notify / log）
│   ├── core/                      # 协议、存储、路由、降级、会话、生图与多厂商适配器
│   │   └── providers/             # openai-chat / openai-responses / anthropic / gemini / auth / presets / thinking
│   └── web/                       # Web 控制台 HTML/UI、全 POST API、一次性码/PIN/Shortcut 鉴权、纯 JS SHA-256
└── test/                          # 单元测试（含 Shadowrocket 沙盒模拟与门禁验证）
```

---

## 三、Shadowrocket 适配要点（关键约束）

1. **`http-request` + `requires-body=true` 顶层 `body` 防回显**：
   实机验证发现，Shadowrocket 在 `requires-body=true` 的 `http-request` 脚本中，若 `$done(...)` 仅返回 `{ response: { status, headers, body } }`，部分场景下小火箭会应用 `status` 与 `headers`，但将原始请求体原样回显为响应体。因此 `src/runtime/done.mjs` 与 `src/web/web-api.mjs` 统一返回 `{ body, response: { status, headers, body } }`（同时携带顶层 `body`），彻底规避该行为。
2. **`$persistentStore` 删键兼容**：
   Shadowrocket 没有原生 delete 接口，且部分工具库对 Shadowrocket 的 `removeItem` 直接返回 `false`。`src/runtime/storage.mjs` 通过写入空字符串 `""` 并在读取时将空串视作不存在，实现可靠的键清理（含生图分片淘汰与设置重置）。
3. **紧凑 `[Script]` 语法与参数顺序**：
   `src/build-module.mjs` 生成严格无空格逗号分隔参数、`script-path=` 紧跟 `pattern=`、`requires-body=true`、`#!system=ios`，并剥离所有 Surge 专有段（`[Panel]`、`engine=webview`、`#!arguments`）。
4. **严格产物门禁（`build.mjs` & `bundle-options.mjs`）**：
   每次 `npm run build` 都会强制校验以下三项，任一项不通过直接以非零状态码退出：
   - **单文件体积预算**：
     - `SiriLLM.request.js` <= `65 KB`
     - `SiriLLM.web.js` <= `90 KB`
     - `SiriLLM.page.js` <= `35 KB`
     - `SiriLLM.account.js` <= `25 KB`
     - `SiriLLM.image.js` <= `15 KB`
   - **纯 ASCII 编码**（`charset: "ascii"`）：产物中不得出现任何非 ASCII 字节，避免编码问题（注意：中文字符会展开为 6 字节 `\uXXXX`，修改 `src/web/web-ui.mjs` 内的内联脚本字符串时需留意 `SiriLLM.page.js` 预算）。
   - **ES2022 兼容性**：静态扫描禁止 `Array.prototype.findLast/toSorted/toReversed/toSpliced`、`Object.groupBy`、`structuredClone`、`TextEncoder`/`TextDecoder` 等低版本 iOS JSC 缺失的 API。

---

## 四、本地预览与真机热调试

### 1. 电脑浏览器预览 Web 控制台
```bash
npm run dev
```
打开 `http://127.0.0.1:8787/siri-llm/`（或模拟「反馈与申诉」入口 `http://127.0.0.1:8787/gateway/oauth/banned`），将浏览器宽度调整为手机尺寸即可调试 4-Tab 交互与鉴权流程，所有上游调用由内存 Mock 代答。

### 2. 局域网真机热调试
```bash
npm run build
npm run lan
```
终端会打印局域网模块地址（例如 `http://192.168.x.x:8090/Siri.LLM.shadowrocket.sgmodule`）。在手机 Shadowrocket 中临时导入该地址；每次修改代码后重新执行 `npm run build`，在手机小火箭中下拉更新模块即可生效（`lan-serve.mjs` 会自动在 `script-path` 后附加时间戳 `?v=` 破除缓存）。

---

## 五、自托管与发布构建

`Siri.LLM.shadowrocket.sgmodule` 中的 `script-path` 和 `#!icon` 由构建环境变量 `SCRIPT_BASE` 控制：

- **托管到 GitHub 或静态站点（推荐）**：
  ```bash
  SCRIPT_BASE="https://raw.githubusercontent.com/<你的用户名>/<仓库名>/<分支>/BabyBackup/siri-llm-shadowrocket/dist" npm run build
  ```
  当 `SCRIPT_BASE` 以 `/dist` 结尾时，构建脚本会自动将 `#!icon` 推导为同目录的 `/docs/icon.png`。
- **破除客户端脚本缓存（可选）**：
  可在发布更新时附加 `CACHE_BUST=$(date +%s)`，为每个 `script-path` 自动追加 `?v=<时间戳>`。
- **不设置 `SCRIPT_BASE`**：
  生成的 `.sgmodule` 使用相对文件名（如 `SiriLLM.request.js`），适合通过 AirDrop / iCloud 直接将 `.sgmodule` 与 5 个 `.js` 放入手机本地 Shadowrocket 目录使用。

> 提交到本仓库 `githubdulong/Script` 前，请使用本仓库地址重新构建并验证测试全绿：
> ```bash
> SCRIPT_BASE="https://raw.githubusercontent.com/githubdulong/Script/master/BabyBackup/siri-llm-shadowrocket/dist" npm run build && npm test
> ```
