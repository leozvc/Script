# siri-gateway（Mode B1 可选 Go 网关）

`siri-gateway` 是 `siri-llm-shadowrocket`（Shadowrocket 版 Siri 大模型代理）的可选增强网关（Mode B1：**网关即 OpenAI 兼容 Provider**）。

零外部依赖（纯 Go 标准库），单二进制部署到 Mac 或家庭 NAS（如 `192.168.31.9:18765`），把本地模型（Ollama / LM Studio）和多家云端模型（OpenAI 兼容、Anthropic Messages、Google Gemini）统一聚合为标准 OpenAI `/v1/chat/completions` 接口，自带 Bearer 鉴权、连接池复用、请求/响应体积限制、自动故障转移、熔断器与全链路密钥脱敏。

---

## 端点一览

| 方法与路径 | 鉴权 | 说明 |
| :--- | :---: | :--- |
| `GET /healthz`（支持 `HEAD`） | 无（不含密钥与 URL） | 供小火箭 `gateway-probe.mjs` 探活，返回 `{ok, version, upstreams}` |
| `GET /v1/models` | `Bearer <token>` | 返回已聚合的别名、`provider/model` 与裸模型名列表 |
| `POST /v1/chat/completions` | `Bearer <token>` | OpenAI 兼容对话接口（固定 `stream:false`），支持别名、`provider/model` 或裸模型名路由、自动降级与熔断 |
| `POST /v1/images/generations` | `Bearer <token>` | 可选生图转发（转发至 `type:"openai"` 且 `images:true` 的上游） |

响应诊断头：
- `X-Gateway-Upstream`: 实际命中的 `<upstreamID>/<model>`
- `X-Gateway-Attempts`: 本次请求实际尝试的跳数

---

## 快速开始（Mac 本地运行）

```bash
cd BabyBackup/siri-llm-shadowrocket/gateway

# 1. 复制示例配置，按需删减不需要的上游
cp config.example.json config.json

# 2. 通过环境变量注入网关访问令牌（至少 16 位）与上游 API Key
export SIRI_GW_TOKEN="$(openssl rand -hex 24)"
export DEEPSEEK_API_KEY="sk-..."
export OPENAI_API_KEY="sk-..."
export ANTHROPIC_API_KEY="sk-ant-..."
export GEMINI_API_KEY="AIza..."

# 3. 校验配置
go run ./cmd/siri-gateway --config ./config.json --check

# 4. 启动（默认监听 :18765）
go run ./cmd/siri-gateway --config ./config.json --listen :18765
```

验证探活与对话：

```bash
curl -s http://127.0.0.1:18765/healthz

curl -s http://127.0.0.1:18765/v1/models \
  -H "Authorization: Bearer $SIRI_GW_TOKEN"

curl -s http://127.0.0.1:18765/v1/chat/completions \
  -H "Authorization: Bearer $SIRI_GW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"fast-daily","stream":false,"messages":[{"role":"user","content":"你好"}]}'
```

---

## 在 Shadowrocket Web 控制台接入

1. 在小火箭「设置 > 千问 > 反馈与申诉」打开 Web 控制台。
2. 在「厂商」Tab 新增一个 Provider：
   - **协议**：`openai-chat`
   - **Base URL**：`http://192.168.31.9:18765/v1`（局域网 / Tailscale 地址）或你的公网 HTTPS 域名
   - **鉴权方式**：`bearer`
   - **API Key**：填入 `SIRI_GW_TOKEN`
   - **模型**：点「拉取模型」或填入别名（如 `fast-daily`、`deep-think`、`claude/claude-sonnet-4-6`）
3. 在降级链中把网关放在首位、云端厂商放在其后：在家直连 NAS 网关（含本地 Ollama）；外出离家时小火箭 `gateway-probe.mjs` 探活失败后会自动跳过网关并缓存 60 秒，无缝回落云端。
4. 小火箭主配置 `[Rule]` 中确保局域网与 Tailscale 网段走 `DIRECT`（如 `IP-CIDR,192.168.0.0/16,DIRECT`、`IP-CIDR,100.64.0.0/10,DIRECT`）。

---

## 交叉编译（部署到 Linux NAS）

```bash
cd BabyBackup/siri-llm-shadowrocket/gateway

# Linux x86_64（常见群晖 / 飞牛 / 懒猫微服 / x86 NAS）
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -trimpath -ldflags="-s -w -X main.Version=2.0.0" \
  -o bin/siri-gateway-linux-amd64 ./cmd/siri-gateway

# Linux ARM64（树莓派 / ARM NAS / 绿联等）
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 \
  go build -trimpath -ldflags="-s -w -X main.Version=2.0.0" \
  -o bin/siri-gateway-linux-arm64 ./cmd/siri-gateway
```

将二进制与 `config.json` 复制到 NAS（例如 `/opt/siri-gateway/`）即可直接运行。

---

## systemd 常驻示例（Linux NAS）

创建 `/etc/systemd/system/siri-gateway.service`：

```ini
[Unit]
Description=Siri LLM Rocket Mode B1 Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=siri-gateway
Group=siri-gateway
WorkingDirectory=/opt/siri-gateway
EnvironmentFile=/opt/siri-gateway/.env
ExecStart=/opt/siri-gateway/siri-gateway --config /opt/siri-gateway/config.json
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

启用并查看日志：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now siri-gateway
sudo journalctl -u siri-gateway -f
```

---

## Docker 运行示例

构建极简镜像（多阶段静态编译，最终镜像约 10 MB）：

```dockerfile
# Dockerfile
FROM golang:1.25-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.Version=2.0.0" -o /out/siri-gateway ./cmd/siri-gateway

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /out/siri-gateway /usr/local/bin/siri-gateway
EXPOSE 18765
ENTRYPOINT ["/usr/local/bin/siri-gateway"]
CMD ["--config", "/etc/siri-gateway/config.json"]
```

使用 Docker Compose 运行：

```yaml
services:
  siri-gateway:
    build: .
    container_name: siri-gateway
    restart: unless-stopped
    ports:
      - "18765:18765"
    env_file:
      - ./.env
    volumes:
      - ./config.json:/etc/siri-gateway/config.json:ro
    read_only: true
    security_opt:
      - no-new-privileges:true
```

---

## 环境变量说明

| 环境变量 | 说明 |
| :--- | :--- |
| `SIRI_GW_CONFIG` | 配置文件路径（可被 `--config` 覆盖） |
| `SIRI_GW_LISTEN` | 监听地址，如 `:18765` 或 `127.0.0.1:18765`（可被 `--listen` 覆盖） |
| `SIRI_GW_TOKENS` | 逗号分隔的访问令牌列表，覆盖配置中的 `authTokens` |
| `SIRI_GW_DEFAULT_MODEL` | 未指定 `model` 时的默认模型或别名 |
| `SIRI_GW_REQUEST_TIMEOUT_SEC` | 单请求总超时（秒，范围 5–600） |
| `SIRI_GW_LOG_LEVEL` | 日志级别：`debug` / `info` / `warn` / `error` |

配置中的 `authTokens`、`apiKey` 及自定义 `headers` 均支持 `env:VAR_NAME` 或 `${VAR_NAME}` 引用环境变量，避免密钥明文写入配置文件。

---

## 测试与构建

```bash
cd BabyBackup/siri-llm-shadowrocket/gateway
go test -v -race ./...
go vet ./...
go build ./cmd/siri-gateway
```
