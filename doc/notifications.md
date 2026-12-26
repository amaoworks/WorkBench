# 外部通知与双向交互

明确标记为外发的站内通知可通过 Telegram、飞书、微信 ClawBot（iLink）以及 iOS APNs / Android FCM 投递。各通道使用独立事件消费者；站内通知写入不等待外部网络，每次真实外部投递尝试均写入 `notification_deliveries`（在「个人设置 → 通知推送 → 投递记录」查看，保留 30 天）。第三方程序可通过 `POST /api/v1/notifications` 经 WorkBench 中继至指定或全部已启用通道，详见[开放 API 与 MCP](open-api.md#统一推送网关-post-apiv1notifications)。

## 双向交互与身份绑定

待办提醒触发时在事务内生成短时一次性操作令牌（`notification_actions`，有效期 1 小时）：关联待办的提醒附带「完成待办」「推迟 15 分钟」「推迟 1 小时」，独立提醒附带两项推迟操作。

- **安全边界**：所有交互操作与自然语言指令均只对**自助绑定并验证**的本人私聊身份开放（管理员仅分配群组或目标时默认保持只推送不交互）。交互按钮与快捷回复通过平台 `ai.ToolRuntime` 在本人 `RoleUser` 身份下执行（不依赖 AI 服务开关）；同一条提醒的多个操作原子互斥，推迟时间按点击时刻实时计算。
- **自然语言与快捷命令**：私聊支持 `/bind <绑定码>`、`/help`、`/today` 以及自然语言消息；自然语言复用每用户每渠道独立的持久化 AI 对话（`channel_bindings.conversation_id`），未启用 AI 时返回明确提示并保留提醒操作可用。
- **统一个人渠道接口**：`GET /api/settings/channels`、`POST /api/settings/channels/{channel}/bind-code`（`telegram` / `feishu`，10 分钟单次有效）、`DELETE /api/settings/channels/{channel}`、`GET /api/notifications/deliveries`。

## Telegram

管理员在「后台设置 → 通知服务」（`/admin/settings?tab=notifications`）管理共享 Telegram 机器人的 Bot Token 和服务开关，在「后台设置 → 用户管理 → 通知目标」为用户分配接收目标。用户在「个人设置 → 通知推送」（`/settings?tab=notifications`）生成一次性绑定码并在私聊发送 `/bind <绑定码>` 即可建立本人双向绑定，也可开关接收、测试发送或解除绑定。

1. 在 Telegram 向 [@BotFather](https://t.me/BotFather) 创建机器人，获取 Bot Token。
2. 管理员在后台通知服务保存并启用 Bot Token。
3. 个人双向交互：用户在个人设置点击「绑定」，向机器人私聊发送 `/bind <绑定码>`；仅需单向群组/频道推送时仍可由管理员在用户管理中填写数字 Chat ID 或 `@频道用户名`。

服务端通过 HTTPS 调用 `sendMessage`、长轮询 `getUpdates`（`message`、`callback_query`）、`answerCallbackQuery` 与 `editMessageReplyMarkup`，无需公网回调 URL。待办提醒向已验证私聊附带内联按钮，点击后立即执行对应操作并清除已消费按钮。

## 飞书 / Lark

管理员在「后台设置 → 通知服务」配置企业自建应用的 App ID、App Secret 与服务区域（`https://open.feishu.cn` 或 `https://open.larksuite.com`）。应用需开启机器人能力、发送消息权限，并以长连接方式订阅 `im.message.receive_v1` 与 `card.action.trigger`。

- **出站推送**：通过 tenant access token 调用 `/open-apis/im/v1/messages?receive_id_type=open_id`；带交互操作的提醒使用 Card JSON 2.0 按钮卡片，普通与第三方中继消息使用纯文本。
- **入站长连接**：纯 Go 复用 `gorilla/websocket` 请求 `/callback/ws/endpoint` 并建立二进制 `pbbp2` 长连接（支持心跳、分片重组与 3 秒内 ACK），处理私聊 `/bind <绑定码>`、自然语言对话与卡片按钮回调（即时返回 Toast 并更新卡片）。
- **接口**：管理员 `GET/PUT /api/settings/feishu`、`POST /api/settings/feishu/test`、`GET/PUT /api/settings/feishu/recipients/{userID}`；个人 `GET/PUT /api/settings/feishu/recipient`、`POST /api/settings/feishu/recipient/test`。

## 微信 ClawBot（iLink）

微信渠道采用个人独立扫码绑定，直接对接腾讯官方 iLink 协议（`https://ilinkai.weixin.qq.com`），无需部署 OpenClaw。

1. 在「个人设置 → 通知推送」点击「扫码绑定」，页面在本地生成二维码（`POST /api/settings/channels/wechat/qr`），使用个人微信扫码确认（轮询 `GET /api/settings/channels/wechat/qr/{sessionId}`）。
2. 绑定完成后，在微信中向 ClawBot 发送任意一条消息。服务端通过 `/ilink/bot/getupdates` 长轮询仅接收绑定本人（`from_user_id == ilink_user_id`）的私聊消息并持久化 `context_token`，此时状态切换为「已就绪」并可主动推送。
3. 待办提醒推送附带快捷编号尾注（如 `回复 1 完成待办 · 2 推迟15分 · 3 推迟1小时`），10 分钟内直接回复数字即可执行；发送其他文本则转入本人 AI 对话。
4. 若尚未获取 `context_token`，主动推送记为永久失败并提示先向机器人发送一条消息；若 iLink 返回会话过期（`-14`），自动停用当前绑定并停止轮询，需重新扫码。
5. **接口**：`POST /api/settings/channels/wechat/qr`、`GET /api/settings/channels/wechat/qr/{sessionId}`、`GET/PUT /api/settings/channels/wechat`、`POST /api/settings/channels/wechat/test`。

## 投递行为与限制

- 外发通知先写入站内通知，再由各通道独立消费者（`core.notification.telegram`、`core.notification.feishu`、`core.notification.wechat`、`core.notification.mobile_push`）异步投递，互不阻塞 SSE 与其他通道。
- 启用或更换接收目标后，只发送此后产生的新通知；停用服务、个人接收、账号或来源模块时跳过投递，历史收件箱不补发。
- 通知未设置截止时间时默认投递窗口为创建后 15 分钟；超时或永久拒收终止重试，网络/5xx/429 使用指数退避重试（最多 12 次）。
- 所有渠道拨号层受 SSRF 限制（拦截回环、内网与云元数据地址，禁止重定向），凭据与上游原始错误不透出到日志或前端接口。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET / PUT | `/api/settings/telegram` | 管理员读取 / 保存 Telegram 服务配置 |
| POST | `/api/settings/telegram/test` | 管理员测试候选 Telegram 配置 |
| GET / PUT / POST | `/api/settings/telegram/recipient`、`/test` | 本人 Telegram 接收设置与测试 |
| GET / PUT | `/api/settings/telegram/recipients/{userID}` | 管理员读取 / 分配用户 Telegram 目标 |
| GET / PUT / POST | `/api/settings/feishu`、`/test` | 管理员飞书服务配置与连接测试 |
| GET / PUT / POST | `/api/settings/feishu/recipient`、`/test` | 本人飞书接收开关与测试 |
| GET / PUT | `/api/settings/feishu/recipients/{userID}` | 管理员读取 / 分配用户飞书 Open ID |
| GET / POST / DELETE | `/api/settings/channels`、`/{channel}/bind-code`、`/{channel}` | 本人渠道总览、签发绑定码与解绑 |
| POST / GET / PUT | `/api/settings/channels/wechat/{qr,qr/{id},test}` | 本人微信 ClawBot 扫码绑定、开关与测试 |
| GET | `/api/notifications/deliveries` | 分页查询本人跨渠道投递记录 |

## 移动推送

移动推送由部署环境启用，凭据配置见[配置与运行](configuration.md#启动参数和环境变量)。iOS 使用 APNs token authentication `.p8` 私钥；Android 使用 Firebase service-account JSON。服务端签发短期 APNs JWT 和 Google OAuth access token，凭据文件不写入数据库或备份。

移动端取得登录 access token 后，将操作系统返回的推送 token 注册到当前设备会话。`pushToken` 是 APNs/FCM 设备 token，不是 Workbench 登录 access token 或 refresh token。

```http
POST /api/mobile/push-token
Authorization: Bearer <Workbench access token>
Content-Type: application/json

{"platform":"ios","pushToken":"<APNs device token>"}
```

Android 使用 `platform: "android"`。系统仅从已验证的 Bearer token 取得设备会话 ID；请求体不接受会话 ID。浏览器 Cookie 会话不能注册或删除移动 token。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/mobile/push-token` | 注册当前设备的推送 token |
| PUT | `/api/mobile/push-token` | 更新当前设备的推送 token |
| DELETE | `/api/mobile/push-token` | 删除当前设备与请求中 token 的绑定 |

注册和删除请求体均为 `{ platform, pushToken }`。注册 token 即表示当前设备选择接收移动通知，删除 token 即表示退出；当前没有额外的设备偏好开关。同一设备会话每个平台保留一个 token，操作系统刷新 token 时使用 PUT 更新。注销、撤销或过期的设备会话及禁用账号不再参与投递；设备归属必须与通知收件人一致。

- 以数据库毫秒时间戳为准，通知创建时间须不早于服务启用时间和当前 token 的注册时间，历史事件回填不触发补发。首次注册、更换 token、将 token 转移到另一设备会话时，均使用本次注册时间；相同设备会话重复注册相同 token 保留原时间。
- 服务启用状态及启用时间保存在 `workspace_settings` 的 `mobile_push` 配置项。启动时首次启用，或从已记录的停用状态重新启用，会更新启用时间；保持启用的普通重启不改变时间边界，未过期的待重试通知继续投递。停用状态在以停用配置启动时记录。
- APNs 返回 `BadDeviceToken`、`DeviceTokenNotForTopic`、`Unregistered`，或 FCM 返回 `UNREGISTERED` 时，只删除与此次发送的记录 ID 和 token 同时匹配的绑定，不删除在途请求期间注册的替代 token。

移动消费者 `core.notification.mobile_push` 只发送 `External=true` 且来源业务仍启用的通知。通知未设置截止时间时投递窗口为创建后 15 分钟。网络错误、429 和 5xx 使用事件投递的持久重试，最多 12 次并尊重 `Retry-After`；凭据、权限或消息格式被服务商拒绝时终止重试。投递采用至少一次语义，服务商已接收而本地尚未确认时进程退出，恢复后可能重复。

APNs provider JWT 在 50 分钟内复用，过期被拒后立即重新签发；FCM OAuth access token 在到期前刷新，收到 401 后清除并在下一次重试重新获取。替换部署凭据文件后需重启 Workbench 载入新私钥。
