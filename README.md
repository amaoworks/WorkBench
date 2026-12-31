# Workbench

Workbench 把待办、RSS 阅读、投资行情和 AI 助手放在同一个个人工作台中。可在本机使用 SQLite，也可为多位用户部署 PostgreSQL。每位用户拥有独立的待办、订阅、券商授权、通知和对话记录。

[下载 Linux 版](https://github.com/amaoworks/WorkBench/releases/latest) · [Docker 部署](#docker-compose) · [更新说明](doc/releases/v0.6.0.md) · [使用与开发文档](doc/README.md)

<p align="center">
  <img src="doc/images/overview.png" width="76%" alt="桌面浅色总览，包含待办、通知和资讯" />
  <img src="doc/images/mobile.png" width="20.5%" alt="手机深色总览，包含示例资产快照" />
</p>

截图使用示例数据。手机端通过浏览器访问同一工作台。

## 快速部署

### Linux 二进制

在空目录中执行以下命令。程序已内嵌网页、数据库迁移和时区数据。

```bash
set -eu
VERSION=v0.6.0
case "$(uname -m)" in
  x86_64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "需要 Linux amd64 或 arm64" >&2; exit 1 ;;
esac
BASE="https://github.com/amaoworks/WorkBench/releases/download/$VERSION"
NAME="workbench_${VERSION}_linux_${ARCH}"
curl -fLO "$BASE/$NAME.tar.gz"
curl -fLO "$BASE/SHA256SUMS"
awk -v file="$NAME.tar.gz" '$2 == file || $2 == "./" file' SHA256SUMS | sha256sum --check
tar -xzf "$NAME.tar.gz"
cd "$NAME"
./workbench -version
./workbench
```

打开 [本地工作台](http://127.0.0.1:8080)。默认 `local` 模式仅供本机使用，数据保存在 `~/.workbench/data.db`。点击「添加待办」创建任务，或在「资讯 → 订阅源」导入 OPML。服务器部署请启用密码或单点登录，参见[服务部署与反向代理](doc/deployment.md#二进制部署)。

### Docker Compose

在空目录下载并校验 [Release 部署包](https://github.com/amaoworks/WorkBench/releases/latest)。默认使用同版本发布镜像和内置 PostgreSQL 17。首次部署生成数据库密码，保存在 `.env`。

```bash
set -eu
VERSION=v0.6.0
BASE="https://github.com/amaoworks/WorkBench/releases/download/$VERSION"
FILE="workbench_${VERSION}_deployment.tar.gz"
curl -fLO "$BASE/$FILE"
curl -fLO "$BASE/SHA256SUMS"
awk -v file="$FILE" '$2 == file || $2 == "./" file' SHA256SUMS | sha256sum --check
tar -xzf "$FILE"
umask 077
test ! -e .env
PASSWORD=$(openssl rand -hex 24)
sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$PASSWORD/" .env.example > .env
docker compose up -d
docker compose logs workbench
```

[SQLite 或外部 PostgreSQL](doc/deployment.md#独立应用) 在 `.env` 设置 `COMPOSE_FILE=compose.app.yaml`，只启动 Workbench。旧版部署包沿用包内说明。

访问 `http://127.0.0.1:8080`，使用 `admin` 和日志中的初始密码登录并改密。请妥善保存 `.env`。升级时沿用原密码和数据卷，先阅读[备份与恢复](doc/deployment.md#升级备份与恢复)。反代部署需设置 `WORKBENCH_PUBLIC_URL`，详见[部署指南](doc/deployment.md)。

## 核心功能

| 领域 | 功能说明 |
|---|---|
| **总览看板** | 汇总待办、通知、行情与资讯卡片，支持卡片显隐、排序、尺寸调整与恢复默认 |
| **个人待办** | 截止时间与提醒解耦（独立提醒、提前提醒、重复与稍后提醒），原生周期性待办（固定日期/完成后间隔、暂停恢复、完成历史与 Wallos JSON 离线导入） |
| **投资终端** | 集成 Lightweight Charts 图表及只读持仓、订单与资产净值快照；未绑定 Schwab 时可通过共享富途服务只读看盘，个人 Schwab 授权有效时以 Schwab 为主、富途补充夜盘，下单/改单/撤单使用本人 Schwab 授权 |
| **监控规则** | 使用本人 Schwab 授权执行美股/ETF 分钟级价格监控，触发后生成站内通知并可推送至 Telegram 或移动设备 |
| **资讯与简报** | 支持 OPML 导入导出、RSS/Atom、Google News 和 Yahoo Finance 订阅源、关注规则、AI 翻译摘要、定时简报生成及外部推送 |
| **AI 助手与运行时** | 内置轻量 Pi AI Runtime（`@earendil-works/pi-ai` + `@earendil-works/pi-agent-core`），支持 OpenAI Responses / Chat Completions、Anthropic 与 Google Gemini，统一翻译、摘要、简报、流式对话（`Ctrl+J` / `⌘J`）与用量统计；未启用 AI 时不启动 Node.js 运行时 |
| **开放接入与自动化** | 版本化 REST API（`/api/v1/*`）、个人访问令牌与审计、第三方统一通知推送中继、HMAC 签名 Webhook、Streamable HTTP MCP（`/mcp`）及 OAuth 2.1 授权服务 |
| **多渠道通知与中继** | 支持 Telegram 内联按钮、飞书长连接卡片与微信 ClawBot（iLink）扫码绑定，支持直接完成待办、推迟提醒、自然语言对话与统一第三方推送中继 |
| **多用户与移动端** | 管理员在「后台设置」管理用户、业务开关及共享凭据；每位用户在「个人设置」管理外观（宝蓝/陶橙、浅色/深色/跟随系统）、个人授权、开放接入与多渠道通知接收。提供设备认证和移动推送 API |

## 手机访问与客户端

手机浏览器可访问已部署的工作台。[移动 API](doc/mobile.md) 支持设备登录、待办、通知、投资终端换票和 APNs / FCM 推送。设备登录需要受信任的 HTTPS 入口和 `password` 模式。[Android](client/android/README.md) 提供可构建的 Compose 工程骨架，[iOS](client/ios/README.md) 提供 SwiftUI 接入方案。

## 本地开发与验证

构建与开发需 Go 1.27.1（以 [`go.mod`](go.mod) 为准）、Node.js 24+、npm 11+；修改 SQL 查询需 sqlc 1.31.x。首次运行前先执行 `npm ci --prefix web && npm ci --prefix ai-runtime`。

| 命令 | 用途 |
|---|---|
| `./scripts/dev.sh -auth password -listen 127.0.0.1:9090` | 启动 Go 后端与 Vite 开发服务器（前端默认 `http://127.0.0.1:5173`，支持热更新） |
| `./scripts/db-manage.sh init` | 在 Docker 中初始化本地开发用 PostgreSQL 并生成 `.env.dev-pg`（配合 `./scripts/dev.sh --config .env.dev-pg`） |
| `./scripts/test.sh` | 仓库基准检查：sqlc 漂移、Go 测试、前端/终端 lint、前后端契约测试与前端生产构建 |
| `./scripts/build.sh` | 构建前端，生成 `./workbench` 和 `ai-runtime/runtime.mjs` |
| `sqlc generate` | 修改 `migrations/` 或 `query/*.sql` 后重新生成 SQL 代码 |

通过外部域名调试开发模式时，反向代理上游须指向 **Vite 前端端口** 并开启 WebSocket 支持，同时传入 `-public-url` 与 `-allowed-host`。完整参数、配置文件与浏览器 E2E 回归说明见[开发脚本](scripts/README.md)与[配置与运行](doc/configuration.md)。

源码容器构建见[从源码构建](doc/deployment.md#从源码构建)。CI 和双架构打包见[发布指南](doc/release.md)。版权与随附资源的许可见 [LICENSE.md](LICENSE.md)。

## 目录结构

```text
cmd/workbench/          可执行入口、命令行参数、健康探针与信号处理
internal/app/           平台装配、设置管理、启动与优雅退出
internal/contracts/     跨层接口与契约类型定义
internal/foundation/    基础设施层：数据库、认证、事件总线、日志
internal/capabilities/  通用能力层：AI、定时调度、通知、总览
internal/modules/       业务后端实现：todo、investment、news
internal/webui/         内嵌前端静态产物与 HTTP Handler
web/src/modules/        业务前端页面、Widget、设置、查询与 Schema
web/src/                应用外壳、平台页面、共享组件与工具
ai-runtime/             轻量 Node.js Pi AI 运行时源码与构建脚本（产物 `dist/runtime.mjs`）
client/                 Android 工程骨架与 iOS 接入方案
deploy/                 systemd、反向代理、源码构建和低内存配置
scripts/                开发联调、构建发布、契约检查与浏览器回归脚本
doc/                    架构设计、业务开发、部署配置与接口文档
```

## 文档导航

完整索引见[文档入口](doc/README.md)：

- **架构与开发**：[架构与目录](doc/architecture.md) · [业务开发指南](doc/business-development.md) · [接口与契约](doc/contracts.md) · [数据设计](doc/data-model.md) · [前端界面规范](doc/frontend-guidelines.md) · [文案与文档规范](doc/copywriting-guidelines.md) · [AI 协作指南](AGENTS.md)
- **运维与安全**：[部署指南](doc/deployment.md) · [发布指南](doc/release.md) · [配置与运行](doc/configuration.md) · [YPASS 单点登录](doc/ypass.md) · [安全边界](doc/security.md) · [用户与权限](doc/multi-user.md)
- **业务与客户端**：[Todo](doc/modules/todo.md) · [Investment](doc/modules/investment.md) · [资讯](doc/modules/news.md) · [外部通知](doc/notifications.md) · [开放 API 与 MCP](doc/open-api.md) · [移动端接入](doc/mobile.md)（[OpenAPI](doc/mobile.openapi.yaml) · [客户端路线](client/README.md)）
