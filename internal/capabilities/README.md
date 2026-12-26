# 通用能力层

| 目录 | 当前职责 |
|---|---|
| `ai/` | Pi AI 运行时进程管理（stdio NDJSON）、多协议推理、文本生成、Gateway、AI Tool runtime、审计与每日用量统计 |
| `conversation/` | 对话持久化、普通与流式 HTTP 对话；组合 AI Gateway |
| `dashboard/` | Widget 聚合、完整目录、布局保存与恢复 |
| `notifications/` | 通知持久化、已读/归档、未读数、SSE、第三方统一推送网关、Telegram/飞书/微信 ClawBot 双向渠道与投递记录 |
| `mobilepush/` | APNs/FCM 设备令牌注册与投递 |
| `webhooks/` | 用户 Webhook 订阅管理、HMAC-SHA256 签名投递与 SSRF 拨号控制 |
| `mcp/` | 无状态 Streamable HTTP MCP 服务端（复用 `ai.ToolRuntime` 与作用域过滤） |
| `scheduler/` | Job 注册、持久化状态、执行记录、重试与恢复 |

能力由 `internal/app` 构造，业务使用 `internal/contracts` 的接口和注册描述，不直接导入能力实现。能力层按职责使用底座，必要时组合其他能力。

接口语义见[接口与契约](../../doc/contracts.md)，数据归属见[数据设计](../../doc/data-model.md)。
