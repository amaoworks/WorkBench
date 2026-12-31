# 配置与运行

配置入口是 [cmd/workbench/main.go](../cmd/workbench/main.go)、[app/config.go](../internal/app/config.go) 和 [app/settings.go](../internal/app/settings.go)。应用仅监听 HTTP，HTTPS 由反向代理提供。安装与反代见[部署指南](deployment.md)，打包与发布见[发布指南](release.md)。部署参数在启动时读取；业务开关、AI、外观和总览布局保存到当前工作空间。

```bash
set -a
. ./workbench.env
set +a
./workbench -listen 127.0.0.1:8080
```

## 构建和本地运行

Go 版本以 [go.mod](../go.mod) 为准，当前为 1.27.1。前端使用 Node.js 24+、npm 11+，依赖版本由 `web/package-lock.json` 锁定。重新生成 SQL 查询使用 sqlc 1.31.x，生成代码已检入。

```bash
./scripts/build.sh
./workbench
```

构建脚本安装依赖，构建前端和 AI 运行文件，再编译 Go。前端输出到 `internal/webui/dist/` 并嵌入程序。已有前端和 sqlc 生成产物时也可直接 `go build -o workbench ./cmd/workbench`；修改前端后须先重新构建前端。

默认访问 `http://127.0.0.1:8080`，并使用 SQLite 数据库 `~/.workbench/data.db`。修改端口：

```bash
./workbench -listen 127.0.0.1:9090
```

首次以密码模式创建工作空间时，程序使用 `crypto/rand` 生成初始密码，保存凭据后由 `auth` 日志器以 `warn` 等级输出一次，不受日志等级过滤。systemd 部署可用 `journalctl -u workbench` 查看该条日志。首次登录必须把初始密码更换为不同的新密码，随后所有会话失效并重新登录。新密码至少 8 个 Unicode 字符，包含大写字母、小写字母、数字、特殊符号中的至少三类。

`WORKBENCH_PASSWORD` 保留为兼容入口，可为新工作空间显式提供初始密码；无论自动生成还是显式提供，首次登录都必须改密。已有数据库迁移后沿用当前密码，不进入强制改密流程；已有凭据也不会被环境变量覆盖。非首次启动不会重新生成或打印初始密码。

## 启动参数和环境变量

优先级为命令行参数 → 非空环境变量 → 默认值。程序不自动读取 `.env` 或配置文件；Compose 读取 `.env` 后传入容器，systemd 通过 `EnvironmentFile` 注入环境，开发脚本通过 `./scripts/dev.sh --config FILE` 加载同格式文件（见[开发脚本 - 配置文件](../scripts/README.md#配置文件)）。直接运行二进制时按文首命令导入简单的 `KEY=VALUE` 文件。

| 参数 | 环境变量 | 默认值 / 行为 |
|---|---|---|
| `-listen` | `WORKBENCH_LISTEN` | 原生运行默认 `127.0.0.1:8080`，始终为 HTTP；容器默认 `0.0.0.0:8080` |
| — | `WORKBENCH_HTTP_PORT` | 空；非空时替换 `WORKBENCH_LISTEN` 中的端口，显式 `-listen` 仍优先 |
| `-db-driver` | `WORKBENCH_DB_DRIVER` | `sqlite`；可选 `sqlite`、`postgres` |
| — | `WORKBENCH_DATABASE_URL` | PostgreSQL 连接串；选择 `postgres` 时必填，不提供命令行参数 |
| `-data` | `WORKBENCH_DATA` | 用户目录下的 `.workbench/data.db`；SQLite 为数据库路径，PostgreSQL 使用其父目录保存本地运行文件 |
| `-log-level` | `WORKBENCH_LOG_LEVEL` | `info`；可选 `debug`、`info`、`warn`、`error`，工作空间已保存的日志等级优先 |
| `-auth` | `WORKBENCH_AUTH` | `local`；可选 `password`、`oidc`。YPASS 配置见[单点登录](ypass.md) |
| `-futu-private-key-file` | `WORKBENCH_FUTU_PRIVATE_KEY_FILE` | 服务端富途 WebAPI 私钥 PEM 路径，支持 Ed25519 与 RSA；AppKey 在后台投资设置保存 |
| — | `WORKBENCH_MOBILE_PUSH_ENABLED` | `false`；启用 APNs/FCM 移动推送，至少配置一个服务商 |
| — | `WORKBENCH_MOBILE_PUSH_APNS_P8_FILE` | APNs `.p8` 私钥文件路径；文件由部署系统只读挂载 |
| — | `WORKBENCH_MOBILE_PUSH_APNS_TEAM_ID` | Apple Developer Team ID |
| — | `WORKBENCH_MOBILE_PUSH_APNS_KEY_ID` | APNs Auth Key ID |
| — | `WORKBENCH_MOBILE_PUSH_APNS_BUNDLE_ID` | iOS 应用 Bundle ID，同时作为 APNs topic |
| — | `WORKBENCH_MOBILE_PUSH_APNS_SANDBOX` | `false`；开发构建使用 sandbox 时设为 `true` |
| — | `WORKBENCH_MOBILE_PUSH_FCM_SERVICE_ACCOUNT_FILE` | Firebase service-account JSON 文件路径；文件由部署系统只读挂载 |
| `-public-url` | `WORKBENCH_PUBLIC_URL` | 空；反代部署填写完整 HTTPS 来源，例如 `https://workbench.example.com`，可带端口、不可带子路径 |
| `-allowed-host` | `WORKBENCH_ALLOWED_HOSTS` | 参数可重复，环境变量用逗号分隔；存在参数时替代环境列表 |
| `-allow-insecure-http` | `WORKBENCH_ALLOW_INSECURE_HTTP` | `false`；设为 `true` 时允许 password 模式通过非 loopback 的纯 HTTP 监听 |
| `-webhook-allow-private` | `WORKBENCH_WEBHOOK_ALLOW_PRIVATE` | `false`；设为 `true` 时允许 Webhook 投递到 RFC 1918 / IPv6 ULA 私有地址（仍拦截回环与云元数据） |
| — | `GOMEMLIMIT` | Go 运行时内存软限制。默认沿用 Go 设置，[低内存部署](deployment.md#低内存部署)采用 `192MiB` |
| — | `WORKBENCH_AI_RUNTIME_IDLE_TIMEOUT` | Pi 最后一个请求结束后的空闲退出时间，默认 `5m`。填写带单位的正时长，如 `60s` |
| `-ai-runtime` | `WORKBENCH_AI_RUNTIME` | 可选；Pi AI Runtime 打包文件 `runtime.mjs` 路径，默认依次查找可执行文件同级 `ai-runtime/runtime.mjs` 与仓库 `ai-runtime/dist/runtime.mjs` |
| — | `WORKBENCH_CORS_ALLOW_ORIGIN` | 空，同源访问；逗号分隔完整 HTTP/HTTPS origin，不接受 `*` |
| — | `WORKBENCH_PASSWORD` | 兼容配置；仅在密码模式尚无凭据时显式提供初始密码，留空则自动生成 |
| — | `OPENAI_API_KEY` | 尚未保存 AI 页面配置时的初始密钥；非空时初始启用 AI |
| — | `OPENAI_BASE_URL` | 初始 AI 端点；未设置时为 `https://api.openai.com/v1` |
| — | `OPENAI_MODEL` | 初始默认模型，并作为首个可用模型；代码默认值为 `gpt-5.2` |
| `-version` | — | 输出版本、提交号和构建时间后退出 |
| `-healthcheck` | — | 按当前监听和 Host 配置检查运行中的 HTTP 服务；不打开数据库、不启动服务 |

AI 保存后，数据库中的整套设置优先于上述环境变量。启动配置不覆盖工作空间里已经保存的业务设置。

移动推送凭据在启动时从文件读取，不写入工作空间数据库。Compose 可将凭据放在宿主机 `secrets/`，在 [`compose.override.yaml`](deployment.md#自定义挂载) 中添加只读挂载，并在 `.env` 中启用需要的服务商：

```dotenv
WORKBENCH_MOBILE_PUSH_ENABLED=true
WORKBENCH_MOBILE_PUSH_APNS_P8_FILE=/run/secrets/workbench/apns.p8
WORKBENCH_MOBILE_PUSH_APNS_TEAM_ID=AB12CD34EF
WORKBENCH_MOBILE_PUSH_APNS_KEY_ID=ZX98YU76TS
WORKBENCH_MOBILE_PUSH_APNS_BUNDLE_ID=com.example.workbench
WORKBENCH_MOBILE_PUSH_APNS_SANDBOX=false
WORKBENCH_MOBILE_PUSH_FCM_SERVICE_ACCOUNT_FILE=/run/secrets/workbench/fcm-service-account.json
```

APNs 与 FCM 可单独启用。启用总开关后，已配置服务商的必填项必须完整且凭据文件必须可读，否则程序拒绝启动。移动端 token 注册和投递行为见[外部通知](notifications.md#移动推送)。

容器以 UID/GID `65532:65532` 运行。使用上面的 bind mount 示例前，应让凭据文件归该 UID/GID 所有并设置为 `0600`；原生或 systemd 部署则归 Workbench 运行用户所有。不要把凭据提交到仓库或复制进镜像。

原生运行默认使用 SQLite。`compose.yaml` 默认启动 PostgreSQL 17 Alpine 并自动创建数据库。SQLite 与外部 PostgreSQL 使用 [`compose.app.yaml`](deployment.md#独立应用)，分别使用默认的 `sqlite` 或显式设置 `WORKBENCH_DB_DRIVER=postgres` 和外部连接串。其他 PostgreSQL 部署仅用于新工作空间，数据库须在启动前创建。连接串只通过环境变量传入，避免出现在进程命令行中；远程服务通常启用 TLS，例如：

```bash
export WORKBENCH_DB_DRIVER=postgres
export WORKBENCH_DATABASE_URL='postgresql://workbench:替换密码@db.example.com:5432/workbench?sslmode=require'
export WORKBENCH_DATA='./data/data.db'
./workbench
```

开发时可执行 `./scripts/db-manage.sh init` 在 Docker 中创建只监听 `127.0.0.1` 的 PostgreSQL，并生成可直接用于 `./scripts/dev.sh --config .env.dev-pg` 的完整开发配置；`start`、`stop`、`status`、`uninit` 管理该容器，见[开发脚本 - PostgreSQL 开发库](../scripts/README.md#postgresql-开发库)。应用不会把现有 SQLite 数据自动迁移到 PostgreSQL。PostgreSQL 部署仍需持久化 `WORKBENCH_DATA` 的父目录，其中保存图表缓存等本地文件。

`local` 仅接受 loopback 监听，适用于本机试用。配置 `public-url` 时使用 `password` 或 `oidc`，且外部地址必须是 HTTPS origin。password 模式默认拒绝非 loopback 的纯 HTTP 监听；仅在受控网络中可显式设置 `WORKBENCH_ALLOW_INSECURE_HTTP=true`。二进制服务器部署通常仍监听 loopback，容器内监听 `0.0.0.0:8080`。Compose 默认允许容器内 HTTP，同时只向宿主机 `127.0.0.1` 发布端口。

```bash
./workbench -auth password -listen 127.0.0.1:8080 \
  -public-url https://workbench.example.com
```

外部地址的 Host 自动加入允许列表，显式配置的 `allowed-host` 可添加其他 Host。未配置外部地址及允许列表时，默认允许监听地址；loopback 监听还允许同端口的 `localhost`、`127.0.0.1` 和 `[::1]`。Host 校验使用请求实际发送的 `host[:port]`，反代必须保留原始 Host。

`WORKBENCH_CORS_ALLOW_ORIGIN` 为浏览器跨来源访问设置白名单。每项必须是完整 HTTP/HTTPS origin；不支持通配符。启用 HTTPS 外部地址时，白名单也必须全部使用 HTTPS。中间件处理预检请求、凭据响应头和 CSRF 来源白名单。HTTPS 部署配置 CORS 白名单时，Session 和 CSRF Cookie 使用 `SameSite=None`；其他部署保持 `SameSite=Strict`。纯 HTTP 跨站请求仍可能受浏览器 Cookie 限制，可使用同站点的不同端口。Session/CSRF 安全属性依据 `public-url` 计算，应用不信任动态 `X-Forwarded-*` 请求头。反代 Nginx/Caddy 配置、WebSocket 与 SSE 缓冲要求详见[反向代理](deployment.md#反向代理)，请求保护边界见[安全边界](security.md)。

旧的 `-tls-cert` 和 `-tls-key` 参数已移除，TLS 统一由反向代理终止。可在「后台设置 → 数据与运行」查看当前生效的监听地址、数据库类型、数据库路径（仅 SQLite；PostgreSQL 不显示本地数据路径）、认证模式与外部 Host。

## 设置页面

从头像菜单进入「个人设置」或「后台设置」；后者仅管理员可见并受路由权限保护。两个页面共用桌面吸顶分类与移动端横向分类布局，`?tab=` 定位分区，`?module=<id>` 打开该页面对应的业务设置弹窗。

### 个人设置

所有用户（包括管理员）在 `/settings` 管理本人的设置：

| 分区 | `tab` | 内容 |
|---|---|---|
| 外观 | `appearance` | 风格 宝蓝（默认）或 陶橙；浅色、深色、跟随系统（默认）主题；减少动态效果，自动保存 |
| 业务 | `modules` | 待办 Wallos 订阅 JSON 导入、资讯 AI 处理及语言/存储/简报偏好、Schwab 本人授权与断开、主行情源和共享夜盘只读状态 |
| 通知推送 | `notifications` | Telegram、飞书与微信 ClawBot 个人绑定、接收开关、测试发送与跨渠道投递记录，见[外部通知](notifications.md) |
| 开放接入 | `integrations` | 个人访问令牌（PAT）与调用审计、Webhook 订阅与测试、OAuth 授权应用撤销与 MCP 地址，见[开放 API 与 MCP](open-api.md) |
| 账户安全 | `security` | 验证当前密码后修改本人密码、管理本人登录设备；改密使本人的已有登录失效 |

### 后台设置

管理员在 `/admin/settings` 管理影响整个工作台的配置：

| 分区 | `tab` | 内容 |
|---|---|---|
| 用户管理 | `users` | 创建用户、角色、禁用、重置密码及分配通知目标 |
| 业务管理 | `modules` | 业务启停、运行重试、历史外部业务管理；投资的 Schwab 应用凭据与回调、富途 AppKey、夜盘总开关 |
| AI 服务 | `ai` | 开关、接口协议（OpenAI Responses / Chat Completions / Anthropic / Google Gemini）、端点、密钥、模型获取与添加、默认模型、测试连接与近 30 天用量 |
| 通知服务 | `notifications` | Telegram Bot 与飞书企业自建应用共享服务配置；接收目标可在用户管理分配或由用户自助绑定 |
| 数据与运行 | `data` | 日志等级、数据库类型和部署参数；SQLite 全库在线备份，PostgreSQL 外部备份提示 |

AI 服务共用一个接口协议、地址和 API Key（未启用 AI 时不启动 Node.js 运行时进程；默认空闲 5 分钟后自动回收）。点击「获取模型」读取该端点的模型列表，将所需模型添加到可用列表；也可手动输入模型 ID，最多添加 50 个。获取列表不保存配置；「测试连接」使用所选默认模型发起最小文本生成测试。默认模型用于新对话与资讯等自动任务，对话中可逐轮切换模型并沿用历史。旧配置缺省 `api` 时自动兼容为 `openai-responses`。

更换接口协议或接口地址后，获取模型、测试连接和保存均须重新填写该服务的 API Key；服务商返回的模型列表与已添加模型分开管理，获取失败不改动已保存配置。

旧 `/settings?tab=ai|users|data` 对管理员以 `replace` 跳转到后台相应分区，普通用户留在个人设置；原 `/settings?module=investment` 仍打开本人授权。共享投资配置使用 `/admin/settings?tab=modules&module=investment`，本人 OAuth 使用 `/settings?tab=modules&module=investment`。富途和 Schwab App 在后台配置；个人投资设置只读显示「主行情源」和共享夜盘状态。

未绑定 Schwab 或授权失效时，可通过已启用且行情可用的富途服务只读看盘；本人授权有效时，普通时段使用本人的 Schwab，富途只补夜盘。富途主行情不受夜盘开关影响，实际数据取决于账号行情权限、支持标的及历史额度，保存凭据不保证实时可用。账户、持仓、订单、交易及价格监控仍要求本人 Schwab 授权，详情见[投资模块](modules/investment.md#行情来源与权限)。

在分区间切换不会丢失当前页面内的表单草稿；刷新或离开页面不会持久化未保存输入。AI、Schwab 和 Telegram 密钥只写入、不回显，留空通常保留已有值；更换端点、App Key 或回调须重新提供密钥。详细边界见[安全说明](security.md)。

## 前端开发和验证

推荐使用 `./scripts/dev.sh` 同时启动 Go 与 Vite，例如：

```bash
./scripts/dev.sh -auth password -listen 127.0.0.1:9090 -allowed-host w.vm2.de5.net
```

脚本支持现有程序参数和环境变量，自动配置 Vite 的后端代理及开发 Host。`--web-port` 设置前端端口（默认 5173），`--web-host` 设置前端监听地址（默认 127.0.0.1），`--dev-url` 指定经反代访问的外部来源，`--config` 加载 Compose `.env` 格式的环境变量文件（命令行 → Shell 环境 → 文件 → 默认值），开发参数对应 `WORKBENCH_DEV_WEB_PORT`、`WORKBENCH_DEV_WEB_HOST`、`WORKBENCH_DEV_URL`，因此可只用 `./scripts/dev.sh --config FILE` 启动。未设置 `-data`/`WORKBENCH_DATA` 时，开发脚本使用仓库内 `.workbench/dev/data.db`，与原生默认工作空间分开；程序本身的默认值不变。端口占用时报错退出，不自动更换端口。React/CSS 保存后热更新；开发构建从磁盘读取投资终端 HTML/JS，修改后自动刷新。Go 修改需要退出并重新执行脚本，脚本每次启动会重新编译后端。

域名访问时反代上游需改为 Vite 前端端口，并保留 Host、支持 WebSocket 和 SSE。HTTPS 入口同时配置 `-public-url` 以正确设置 Cookie 和来源校验；仅传 `--dev-url` 不会改变后端的安全配置。完整示例、参数与退出行为见[开发脚本](../scripts/README.md#开发模式)。

也可单独启动前端：

在根目录启动后端。另一个终端进入 `web/` 执行：

```bash
npm ci
npm run dev
```

Vite 将 `/api`、`/health`、`/.well-known`、`/mcp`、`/oauth/register`、`/oauth/token`、`/oauth/revoke`、`/oauth/schwab`、`/modules` 和 `/investment/terminal` 代理到 `http://127.0.0.1:8080`。浏览器通过 Vite 访问时，后端也会校验浏览器的 Host，因此启动后端时应允许 Vite 实际使用的地址，例如 `-allowed-host localhost:5173 -allowed-host 127.0.0.1:8080`；端口变化时相应调整。前后端联调保持 Origin 与代理保留的 Host 一致。

Schwab OAuth 回调必须使用实际可访问工作台的 HTTPS 入口，例如 `https://workbench.example.com/oauth/schwab`（替换为实际域名和端口），并在工作台和 Schwab Developer Portal 登记相同的完整 URL。默认 HTTP 后端或 Vite 开发地址不能直接用作此回调；先配置 HTTPS 反向代理和 `WORKBENCH_PUBLIC_URL`，并让 `/oauth/schwab` 转发到工作台回调处理器。建议从同一个 HTTPS 入口打开工作台并开始登录。部署在服务器时，`127.0.0.1` 指向用户浏览器所在机器，不能代替服务器地址。

在 Schwab 的账户关联确认页点击 Done 后，浏览器应进入工作台的 `/oauth/schwab`；成功后自动返回 `/investment`。如果点击后仍停留在 Schwab 域名，先核对上述两个回调配置和授权请求的 `redirect_uri`。如果进入工作台后出现 code/state 或换取令牌错误，按回调页面的具体错误排查。诊断时只分享域名和路径，不分享授权 code、state、密钥或令牌。

完整验证执行 `./scripts/test.sh`。`GO_BIN` 可以指定 Go 可执行文件，`SQLC_BIN` 可以指定 sqlc；后者未设置时依次查找 `.tools/bin/sqlc` 和 PATH。浏览器脚本和临时环境运行方法见 [scripts/README](../scripts/README.md)。

## 备份和恢复

「后台设置 → 数据与运行」中的 SQLite 备份调用 `POST /api/system/backup`，在数据库同目录的 `backups/` 下生成文件，接口返回文件名。后端使用 `VACUUM INTO` 创建一致性快照并执行完整性检查，不提供浏览器下载或在线恢复入口。

SQLite 恢复时先停止使用该工作空间的进程，保留现有数据库及其 sidecar 文件用于回退。将备份复制到一个新的数据库路径，通过 `-data` 指向它启动，程序会执行所需迁移。不要把备份覆盖到仍在运行的数据库上，也不要把旧 WAL 与恢复的数据库混用。

PostgreSQL 在「后台设置 → 数据与运行」显示“由数据库服务管理”，`POST /api/system/backup` 返回 HTTP 501。使用数据库服务提供的备份机制或 `pg_dump`/`pg_restore` 执行备份与恢复，应用不调用或内置这些工具。

数据库及备份含凭据和业务内容。SQLite 创建数据库目录时使用 0700，数据库和完成的备份文件设为 0600；PostgreSQL 连接串所在环境文件及数据库服务备份应限制读取权限。文件布局、迁移表和维护行为见[数据设计](data-model.md)。

健康检查为 `GET /health/live` 和 `GET /health/ready`，后者检查数据库连接；无需登录，但仍校验 Host。`workbench -healthcheck` 自动使用配置的外部 Host 或允许列表，通过 HTTP 探测运行中的服务。

## 运行日志

后台设置 → 数据与运行 → 运行日志中选择最低记录等级并保存，无需重启。等级保存到当前数据库的 `workspace_settings.logging`，重启后优先于 `-log-level` 和 `WORKBENCH_LOG_LEVEL`；未保存过时使用启动默认值。日志等级不会改变程序行为或健康检查结果。

| 最低等级 | 记录内容 |
|---|---|
| `debug` | 全部日志，加上成功的健康检查、后台任务和事件投递细节 |
| `info`（默认） | 正常 HTTP 请求、启停、配置变更、备份，以及警告和错误 |
| `warn` | HTTP 4xx、任务重试、事件投递重试、行情连接异常，以及错误 |
| `error` | HTTP 5xx、请求 panic、后台任务最终失败和事件死信等错误 |

二进制和容器使用同一套 JSON 日志，输出到标准错误流（stderr），含时间、等级、消息和组件。HTTP 日志另含 `requestId`、方法、路由模板、状态、字节数、耗时；响应返回同一个 `X-Request-ID`。Host/Origin/CSRF 拒绝也会记录。SSE/WebSocket 请求日志在连接结束时输出，中间件保留流式刷新和连接升级能力。

请求日志不记录正文、查询参数、Cookie 或 Authorization。路径使用 `/api/modules/{id}/enabled` 等模板，未匹配或提前拒绝的请求标记为 `unmatched`，避免把路径内账户标识写入日志。Panic 记录调用栈但不记录 panic 值；后台业务失败记录任务/事件标识、重试状态和错误类型，不直接复制可能包含密钥的上游响应。自动生成的初始密码由 `auth` 组件在凭据成功保存后以独立 `warn` 日志输出一次，不属于 HTTP 请求日志。数据库内原有任务错误记录不是服务日志，参见[安全说明](security.md)。

```bash
# 二进制：捕获 JSON 日志，文件由运行用户管理
./workbench -log-level info 2>>workbench.log
# Docker Compose：自带每份 10 MB、最多 3 份的滚动日志配置
docker compose logs -f --tail 100 workbench
# systemd：由 journal 管理日志
journalctl -u workbench -f
```

程序不另外写日志文件；直接重定向部署时由管理员配置文件权限和轮转。临时排障可在页面切到 debug，排查完成后切回 info。
