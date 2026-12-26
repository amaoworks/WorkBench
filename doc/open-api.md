# 开放 API、Webhook、MCP 与 OAuth 2.1

Workbench 通过版本化 REST API（`/api/v1/*`）、Webhook、Streamable HTTP MCP（`/mcp`）和 OAuth 2.1 授权服务向外部程序与 AI 客户端开放个人数据与推送能力。所有外部调用均绑定单用户身份，并受最小权限作用域（Scope）和模块启停状态约束。

```bash
# 使用个人访问令牌通过 WorkBench 统一推送通知到已启用的外部通道
curl -X POST https://workbench.example.com/api/v1/notifications \
  -H "Authorization: Bearer wb_pat_<token>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: deploy-2026-001" \
  -d '{
    "title": "备份完成",
    "content": "每日数据库备份已上传完成。",
    "severity": "info",
    "channels": ["telegram"]
  }'
```

## 鉴权与作用域

`/api/v1/*` 与 `/mcp` 仅接受 `Authorization: Bearer <token>`，拒绝携带 Cookie 或混用凭据。支持两类外部令牌：

| 令牌类型 | 前缀 | 适用场景 | 有效期与失效 |
|---|---|---|---|
| 个人访问令牌（PAT） | `wb_pat_` | 脚本、自动化工具、第三方推送中继 | 创建时可选永不过期或指定过期时间；可随时撤销 |
| OAuth 2.1 访问令牌 | `wb_at_` | ChatGPT、Dot、Claude 等外部 AI 客户端 | 最长 15 分钟，绑定目标 `resource`（`/mcp` 或 `/api/v1`），刷新令牌轮换且绝对授权上限 30 天 |

账号禁用、强制改密、修改密码或切换认证模式时，已签发的 PAT 与 OAuth 授权自动失效。缺少或无效令牌返回 HTTP 401 及符合 RFC 9728 的 `WWW-Authenticate: Bearer resource_metadata="..."`；作用域不足返回 HTTP 403 `insufficient_scope`。所有外部响应返回 `Cache-Control: no-store`。

| 作用域 | 允许范围 |
|---|---|
| `todo:read` | 查询待办、计数、完成历史与提醒 |
| `todo:write` | 创建/修改/删除/完成/撤销/暂停/恢复待办，创建/修改/删除/推迟提醒 |
| `notifications:read` | 查询通知列表与未读数 |
| `notifications:write` | 推送通知、标记已读、全部已读与归档 |
| `news:read` | 只读查询资讯话题、文章与简报 |
| `investment:read` | 只读查询本人 Schwab 持仓、订单与价格监控状态 |

## 版本化 REST API (`/api/v1/*`)

业务路由在模块停用时返回 HTTP 503 `module_disabled`。请求与响应结构与对应模块内部接口一致，字段细节见 [Todo](modules/todo.md)、[资讯](modules/news.md) 与 [Investment](modules/investment.md)。

| 模块 | 方法 | 路径 | 所需作用域 |
|---|---|---|---|
| Todo | `GET` | `/api/v1/todo/tasks`、`/tasks/counts`、`/tasks/{id}`、`/tasks/{id}/completions` | `todo:read` |
| Todo | `POST / PATCH / DELETE` | `/api/v1/todo/tasks`、`/tasks/{id}` | `todo:write` |
| Todo | `POST` | `/api/v1/todo/tasks/{id}/{complete,undo,pause,resume}` | `todo:write` |
| Todo | `GET` | `/api/v1/todo/reminders`、`/reminders/{id}` | `todo:read` |
| Todo | `POST / PUT / DELETE` | `/api/v1/todo/reminders`、`/reminders/{id}`、`/reminders/{id}/snooze` | `todo:write` |
| News | `GET` | `/api/v1/news/topics`、`/articles`、`/articles/{id}`、`/digests` | `news:read` |
| Investment | `GET` | `/api/v1/investment/positions`、`/orders`、`/monitor` | `investment:read` |
| Notifications | `GET` | `/api/v1/notifications`、`/unread-count` | `notifications:read` |
| Notifications | `PUT` | `/api/v1/notifications/{read,read-all,archive}` | `notifications:write` |
| Notifications | `POST` | `/api/v1/notifications` | `notifications:write` |

### 统一推送网关 (`POST /api/v1/notifications`)

第三方应用调用该接口写入站内通知并触发外部通道投递（`External=true`），无需各外部应用自行维护机器人密钥或推送凭据。

| 字段 | 类型 | 说明 |
|---|---|---|
| `title` | `string`（必填） | 通知标题（纯文本） |
| `content` | `string`（必填） | 通知正文（纯文本） |
| `severity` | `string` | `info`（默认）、`warning`、`error` |
| `channels` | `string[]` | 可选目标通道，支持 `telegram`、`feishu`、`wechat`、`mobile_push`；省略表示转发到所有已启用通道；传 `[]` 表示仅写入站内通知 |
| `actionLabel` | `string` | 可选跳转按钮文案 |
| `actionRoute` | `string` | 可选站内跳转路径（以 `/` 开头，不含 `\`） |
| `expiresAt` | `RFC3339` | 可选外部投递截止时间；省略时使用通道默认窗口（15 分钟） |

请求头可携带 `Idempotency-Key`（最长 256 字符），幂等键按当前令牌与键值隔离：同键同载荷重复提交返回已创建的通知；同键不同载荷返回 HTTP 409 `idempotency_conflict`。

## 访问令牌与调用审计

管理入口位于「个人设置 → 开放接入」（`/settings?tab=integrations`），仅允许浏览器会话调用（拒绝设备 Bearer、WebView 会话、PAT 与 OAuth 令牌）。

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/settings/tokens` | 列出本人未撤销的访问令牌（不含明文） |
| `POST` | `/api/settings/tokens` | 创建 `{ name, scopes, expiresAt? }`，响应 `{ id, token }`（201，明文仅返回一次） |
| `DELETE` | `/api/settings/tokens/{id}` | 撤销指定令牌（204） |
| `GET` | `/api/settings/tokens/access-log` | 分页查询本人外部访问审计（`limit=1..100`、`cursor`） |

审计记录写入 `api_access_log`，仅保存方法、路由模板、所需作用域、凭据类型（`pat`/`oauth`）、令牌/客户端 ID、状态码与时间，不保存请求体、查询参数或明文令牌。后台任务 `core.maintenance` 清理超过 30 天的审计记录以及过期/撤销超过 30 天的令牌。

## Webhook 事件通知

在「个人设置 → 开放接入」管理本人 Webhook，管理接口仅允许浏览器会话访问：

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/settings/webhooks` | 列出本人 Webhook、订阅主题与最近投递状态 |
| `POST` | `/api/settings/webhooks` | 创建 `{ name, url, enabled?, topics }`，返回 `{ id, secret }`（201，密钥仅显示一次） |
| `PUT` | `/api/settings/webhooks/{id}` | 更新配置与订阅主题（204） |
| `DELETE` | `/api/settings/webhooks/{id}` | 删除 Webhook（204） |
| `POST` | `/api/settings/webhooks/{id}/rotate-secret` | 轮换签名密钥，立即覆盖旧密钥并返回 `{ id, secret }`（200） |
| `POST` | `/api/settings/webhooks/{id}/test` | 发送 `core.webhook.test` 测试事件，返回 `{ ok, status, error }`（200） |

### 支持主题

`todo.task.created`、`todo.task.updated`、`todo.task.completed`、`todo.task.deleted`、`core.notification.created`、`core.notification.updated`、`core.notification.archived`、`news.articles.ingested`、`news.article.changed`、`news.article.analyzed`、`news.digest.created`。

### 载荷与签名校验

事件以独立 `core.webhooks` 消费者投递（不回填启用前的历史事件）。每次请求包含以下头与 JSON 正文：

```http
POST <webhook url>
Content-Type: application/json
X-Workbench-Timestamp: 1766769600
X-Workbench-Event: todo.task.completed
X-Workbench-Delivery: <webhookId>.<eventId>
X-Workbench-Signature: v1=<hex(HMAC-SHA256(secret, "<timestamp>.<delivery>.<rawBody>"))>
```

```json
{
  "id": "evt_...",
  "topic": "todo.task.completed",
  "schemaVersion": 1,
  "sourceModule": "todo",
  "aggregateId": "task_...",
  "occurredAt": "2026-12-26T12:00:00Z",
  "payload": { "taskId": "task_..." }
}
```

校验签名时按 `X-Workbench-Timestamp + "." + X-Workbench-Delivery + "." + 原始请求体` 计算 HMAC-SHA256，并与 `X-Workbench-Signature` 的 `v1=` 后十六进制摘要做常量时间比对，同时校验时间戳窗口防重放。

### 投递与 SSRF 边界

- 投递超时 5 秒，不跟随 HTTP 重定向。收到网络错误、HTTP 408、429 或 5xx 时按事件队列退避重试，最多 8 次；收到其他 4xx 时直接终止该 Webhook 对本事件的投递，不影响同事件的其他订阅。
- 拨号层默认仅允许公网单播地址，拦截回环、链路本地、云元数据（含 `169.254.169.254`、`168.63.129.16`、`fd00:ec2::254`）、CGNAT（`100.64.0.0/10`）、NAT64/6to4 及私有网段。
- 内网自动化场景（如 Home Assistant、n8n）可在启动时开启 `-webhook-allow-private` 或 `WORKBENCH_WEBHOOK_ALLOW_PRIVATE=true`，仅额外放行 RFC 1918 与 IPv6 ULA 私有地址，回环与元数据地址仍保持禁止。

## MCP Server (`/mcp`)

`/mcp` 提供无状态 Streamable HTTP JSON-RPC 2.0 端点，仅接受 `POST`（其他方法返回 405），复用平台 `ai.ToolRuntime`。

- **支持协议版本**：`2025-11-25`、`2025-06-18`、`2025-03-26`。传入未知 `MCP-Protocol-Version` 请求头返回 HTTP 400 `invalid_version`。
- **支持方法**：`initialize`、`ping`、`tools/list`、`tools/call`，以及 `notifications/*`（返回 HTTP 202）。
- **工具过滤与权限**：`tools/list` 仅返回当前启用模块且调用令牌拥有对应作用域的工具：Todo 与通知开放读/写工具（`todo:read/write`、`notifications:read/write`）；资讯与投资仅开放只读工具（`news:read`、`investment:read`）。
- **幂等与审计**：写工具支持在请求头传入 `Idempotency-Key`（未传时按单次调用生成独立键）。MCP 工具执行通过 `ExecuteMetadataOnly` 写入 `ai_tool_calls`，仅保存元数据与执行状态，不落盘原始输入参数与业务正文。

## OAuth 2.1 授权服务

Workbench 内置符合 MCP 规范的 OAuth 2.1 授权服务，支持 ChatGPT、Dot、Claude 等外部客户端通过标准发现与动态注册接入。反代部署须配置 HTTPS `WORKBENCH_PUBLIC_URL`。

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/.well-known/oauth-protected-resource` | RFC 9728 保护资源元数据（默认指向 `/mcp`） |
| `GET` | `/.well-known/oauth-protected-resource/mcp` | `/mcp` 保护资源元数据 |
| `GET` | `/.well-known/oauth-protected-resource/api/v1` | `/api/v1` 保护资源元数据 |
| `GET` | `/.well-known/oauth-authorization-server` | RFC 8414 授权服务器元数据 |
| `POST` | `/oauth/register` | RFC 7591 动态客户端注册（DCR），每分钟单 IP 10 次 / 全局 100 次限速 |
| `GET` | `/oauth/authorize` | 浏览器授权确认页（未登录时先跳转登录并在登录后恢复参数） |
| `GET / POST` | `/api/oauth/authorize` | 校验授权参数并返回确认预览 / 提交用户同意或拒绝决定（仅浏览器会话） |
| `POST` | `/oauth/token` | 授权码换令牌与刷新令牌轮换（强制 PKCE `S256`，校验 RFC 8707 `resource`） |
| `POST` | `/oauth/revoke` | RFC 7009 令牌撤销（按客户端认证校验） |
| `GET / DELETE` | `/api/oauth/grants`、`/api/oauth/grants/{id}` | 个人查看与撤销单条授权（仅浏览器会话） |
| `DELETE` | `/api/oauth/clients/{id}` | 个人撤销指定客户端在本人账号下的全部授权 |
| `GET / DELETE` | `/api/admin/oauth/clients`、`/api/admin/oauth/clients/{id}` | 管理员查看与全局停用 OAuth 客户端 |

### 安全约束

- 仅支持授权码模式（`response_type=code`）且强制 PKCE `S256`；回调地址仅允许 `https://` 或 `http://` 回环地址（`localhost` / `127.0.0.1` / `[::1]`），禁止片段与保留参数。
- 授权回调响应附带 RFC 9207 `iss` 参数；授权码有效期 1 分钟且单次消费。
- 用户在 `/oauth/authorize` 确认页可收缩请求的作用域，授权页面响应头设置 `Cache-Control: no-store`、`Referrer-Policy: no-referrer` 与 `Content-Security-Policy: frame-ancestors 'none'`。
- 刷新令牌（`wb_rt_`）采用一次性轮换：若已消费的刷新令牌被重放，服务端立即撤销整条授权记录。
- 令牌严格绑定 `resource` 受众：签发给 `/mcp` 的令牌无法访问 `/api/v1`，反之亦然。
