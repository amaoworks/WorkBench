# 当前安全边界

本文根据 [auth](../internal/foundation/auth/auth.go)、[设备令牌](../internal/foundation/auth/token.go)、[WebView 换票](../internal/foundation/auth/browser_grant.go)、[密码变更](../internal/foundation/auth/change_password.go)、[设置](../internal/app/settings.go)、[数据库](../internal/foundation/database/database.go) 和 [AI runtime](../internal/capabilities/ai/runtime.go) 描述实际行为。移动客户端约定见[移动端接入](mobile.md)，部署步骤见[部署与发布](deployment.md)，参数见[配置与运行](configuration.md)。

## 认证和请求

- local 模式仅允许 loopback 监听，只代表原始管理员，免登录但保留 Host、Origin、CSRF 校验。存在多个用户（包括禁用账号）时拒绝启动；该模式不能创建用户。
- 应用仅提供 HTTP。password 模式持久化密码哈希；反代部署显式配置 HTTPS 外部地址。password 模式默认拒绝非 loopback 的纯 HTTP 监听，`WORKBENCH_ALLOW_INSECURE_HTTP=true` 可为受控网络显式放行；Compose 默认启用该开关，但宿主机端口仅绑定 `127.0.0.1`。配置外部地址时禁止 local 免登录模式。
- password 模式下，网页和原生端使用用户名和密码登录。初始管理员登录名为 `admin`，管理员创建其他用户。密码使用 Argon2id；新密码至少 8 个 Unicode 字符，且大小写、数字、特殊符号四类中至少包含三类。
- oidc 模式下，网页通过 YPASS 登录。Go 后端使用授权码和 PKCE S256，校验浏览器一次登录的 state、nonce 及 ID Token，并以 issuer 和 sub 查找工作台账号。登录流程使用独立的 Secure、HttpOnly、SameSite=Lax Cookie，工作台 Session 保留原有的 SameSite 策略。权限复核、过期与退出规则见 [YPASS 单点登录](ypass.md)。
- 新建密码凭据使用 `crypto/rand` 自动生成初始密码，也兼容通过 `WORKBENCH_PASSWORD` 显式提供，并保存 `must_change_password=1`。自动生成的凭据成功保存后，`auth` 日志器以 `warn` 等级输出 `initialPassword` 一次，不受日志等级过滤；显式提供的密码不打印，非首次启动不生成、不打印。已有数据库迁移新增列默认为 `0`，沿用当前密码且不要求改密。
- 自动生成或显式提供初始密码后，首次登录只允许 `/api/auth/status`、浏览器登录/退出/CSRF、设备登录/刷新/当前设备注销和 `PUT /api/settings/password`；其他受保护接口返回 `403 password_change_required`。新密码必须与初始密码不同。改密在事务中清除强制改密状态，提升本人凭据版本，删除本人的网页 Session 并撤销本人的设备会话。
- 网页认证使用保存在 SQLite 或 PostgreSQL 中的服务端 Session。Cookie 使用 HttpOnly；默认 `SameSite=Strict`，配置 HTTPS 外部地址及 CORS 白名单时使用 `SameSite=None`，配置 HTTPS 外部地址时使用 Secure。网页会话最长 7 天，空闲期限 24 小时，数据库只保存哈希后的 Session token。浏览器写请求继续使用 CSRF token；`POST /api/auth/login` 拒绝携带 Authorization，返回 `400 invalid_token_request`。
- 原生认证使用设备会话、15 分钟 access token 和一次性 refresh token。`POST /api/auth/token` 与 `/api/auth/token/refresh` 只接受无 Cookie、无 Authorization 的 JSON；其他请求同时携带 Bearer 与 Cookie 时返回 `400 ambiguous_credentials`。设备会话从登录起绝对有效 30 天，刷新不延长该期限。
- 外部开放接入（`/api/v1/*` 与 `/mcp`）使用独立的第三类凭据域：个人访问令牌（`wb_pat_*`）与 OAuth 2.1 访问令牌（`wb_at_*`）。该类令牌不用于网页内部 `/api/*` 管理接口，反之网页 Cookie 与设备 JWT 也不用于 `/api/v1/*` 与 `/mcp`；令牌、Webhook 与 OAuth 授权管理接口仅允许浏览器会话（`BrowserOnly`）。
- 外部访问令牌均以 SHA-256 哈希落盘，受账号启用状态、强制改密状态、本人凭据版本与当前认证模式（`auth_context`）共同约束；改密、禁用或切模式会令既有 PAT 与 OAuth 授权失效。OAuth 2.1 强制授权码 + PKCE `S256`、RFC 8707 `resource` 受众绑定与 RFC 9207 `iss` 校验，刷新令牌一次性轮换且重放即撤销整条授权，详见[开放 API 与 MCP](open-api.md)。
- access token 使用 Ed25519/EdDSA 签名，JOSE header 为 `typ=at+jwt` 和持久化签名密钥的 `kid`；claims 校验 `iss=workbench`、`aud=workbench-api` 和 `sub` 对应的真实用户身份，并包含设备会话 `sid`、凭据版本 `ver`、`iat`、`exp` 和唯一 `jti`。服务端每次 Bearer 请求同时检查设备未撤销、绝对期限与当前凭据版本，不只依赖 JWT 签名。
- refresh token 在数据库中以 SHA-256 哈希保存，每次刷新原子消费旧 token 并签发新 token。已消费 refresh token 被再次使用时，服务端撤销整个设备会话；并发刷新同一旧 token 时只允许一个成功。
- 原生设备可用 Bearer 创建 60 秒一次性 browser grant，在同域 WebView 中消费后建立 HttpOnly Cookie Session，并固定跳转 `/investment/terminal`。grant ticket 是短时登录凭据，只在响应的 `urlPath` 中返回，数据库仅保存 SHA-256 哈希；ticket 单次消费，消费时重新检查父设备、凭据版本和强制改密状态。消费 GET 拒绝 Authorization，access/refresh token 不进入 URL。
- 签名密钥轮换立即使用新 key 签发；旧 key 在退休后继续验签 15 分钟，使已签发 access token 自然到期。密钥和设备状态持久化，进程重启不会恢复已撤销的登录。
- 网页登录更新 Session token。WebView Session 保存父设备 ID，每次受保护请求同时检查父设备仍有效；父设备注销或到期也会使子会话失效并从设备列表过滤。密码变更检查当前密码，在事务中更新本人凭据版本并注销本人的所有网页与原生设备；`POST /api/auth/logout-all` 具有相同的个人全设备注销范围。单设备撤销会同时影响该原生设备绑定的 WebView Session。
- 密码哈希计算全局上限为 2 并发，由登录、用户密码管理和 `Authenticate` 共享；登录分别按账号和来源设置突发 5 次、每 3 秒恢复 1 次的令牌限速。计算并发或登录令牌超限均返回 HTTP 429 并附带 `Retry-After`。
- Host 必须匹配允许列表。写请求提供 Origin 时校验同源或 `WORKBENCH_CORS_ALLOW_ORIGIN` 白名单；白名单只接受完整 HTTP/HTTPS origin，不接受 `*`，HTTPS 部署只接受 HTTPS 白名单。CORS 中间件处理预检和凭据响应，允许的 origin 同时加入 nosurf 白名单。纯 HTTP 跨站点访问可能无法携带 Cookie；同站点不同端口不受该限制。写请求另由 CSRF token 保护。

应用以固定的 `WORKBENCH_PUBLIC_URL` 确定浏览器来源；该值必须是 HTTPS origin，Host 自动加入允许列表。CSRF 中间件按该配置判断外部 HTTPS，不依赖后端 TLS 状态或客户端可伪造的 `Forwarded` / `X-Forwarded-*`。应用的 HTTP 端口仅供本机代理或专用容器网络访问：二进制默认监听 loopback，Compose 默认只向宿主机 `127.0.0.1` 发布端口。代理保留原始 Host，并提供实际的 HTTPS 入口。网页使用服务端 Session，原生客户端使用上述 Bearer 令牌，两种凭据不在同一请求中混用。

## 凭据和数据

AI、Schwab 与外部模块服务凭据保存在工作空间数据库中，读取设置只返回是否已有密钥。留空保留密钥的行为仅适用于相应地址或 App Key；更换地址、App Key、Schwab 回调或外部模块 origin 须重新填写，避免把旧密钥自动发送给新服务。设置读取使用 `Cache-Control: no-store`。Schwab 访问令牌和刷新令牌同样只留在服务端，网页和原生客户端只调用本机代理。外部模块 `serviceToken` 不出现在模块列表、配置读回、日志或 iframe URL 中。

HTTP 请求日志不记录正文、查询参数、Cookie、Authorization 或密码。反向代理也必须对 `/api/auth/browser-session` 和 `/api/auth/oidc/callback` 隐去查询参数。首次自动生成的初始密码只由 `auth` 组件在凭据成功持久化后写入一次独立日志；该日志是管理员取得一次性密码的入口。

富途 AppKey 仅管理员可读写。签名私钥通过服务端 PEM 文件提供，权限限于工作台运行用户。Go 只向官方 HTTPS 和 WebSocket 行情入口发起请求，密钥、签名和上游错误原文不下发给客户端。富途 AppKey 应只授予 `quote:read`。

SQLite 数据库和备份文件权限设为 0600，新建父目录使用 0700。PostgreSQL 由数据库服务控制读取权限，连接串通过 `WORKBENCH_DATABASE_URL` 传入，不在设置接口中回显。应用没有对数据库内容另行加密，拥有数据库读取权限的主体能够读取保存的配置密钥、对话和业务数据。

SQLite 在线备份由应用生成一致性快照并检查完整性；运行中直接复制主数据库不能替代该流程。恢复使用停止后的工作空间或新的数据库路径。PostgreSQL 备份和恢复由数据库服务或外部工具管理。

## 外部服务和工具

AI 设置接受用户配置的 HTTP(S) 地址，允许内网自托管服务。URL 校验拒绝内嵌凭据、查询参数和片段；请求不跟随重定向。当前没有目标网段隔离，配置者决定外部请求目的地。Schwab 回调必须是带 `/oauth/schwab` 路径的 HTTPS 地址，且与 Developer Portal 登记一致；OAuth 回调因跨站跳转无法携带 `SameSite=Strict` 会话 Cookie，故挂在登录保护之外，并用一次性 `state` 校验。移动端由受保护接口取得授权 URL 和独立状态查询标识，再交给无 App Bearer 的系统浏览器；App access token 不进入 URL。成功后网页流程通过同站点文档自动返回投资，回调响应设置 `no-store` 和 `no-referrer`。

AI 配置测试及业务文本生成使用简化错误；HTTP 请求日志记录路由模板和状态，不记录原始路径参数、查询参数、请求体或认证头；认证拒绝也会记录。后台任务与事件投递的服务日志只记录错误类型和执行标识，不直接复制上游错误正文。聊天错误、Job 错误和工具结果仍应按各自实现审查，不能将这些局部处理视为全局脱敏保证。

AI Tool 只从已注册且启用的模块中选择，服务端校验 JSON schema、风险、幂等键和确认信息，并保存执行审计。敏感字段脱敏递归覆盖嵌套对象与数组；经 `/mcp` 调用的工具使用 `ExecuteMetadataOnly` 仅记录元数据与状态，不落盘原始输入参数与正文。文本生成接口不提供工具。当前没有通用高风险工具确认界面。

Pi AI Runtime 以受限子进程运行（`node --permission --allow-fs-read=<runtime.mjs> --max-old-space-size=128`），仅接收最小环境变量（`NODE_ENV=production`、`TZ=UTC`），不继承数据库凭据或 API 密钥；API Key 仅随单次请求经 stdin 管道传入且不落日志，出站 `fetch` 校验请求目标源并禁止重定向。Node 进程不接触数据库或业务实现，所有工具执行均回调 Go `ai.ToolRuntime` 在调用方 `RoleUser` 身份下完成。

Webhook 投递默认在拨号层拒绝非公网单播地址（拦截回环、链路本地、云元数据、CGNAT、NAT64/6to4 与私有网段），且不跟随重定向；配置 `-webhook-allow-private` / `WORKBENCH_WEBHOOK_ALLOW_PRIVATE=true` 仅额外允许 RFC 1918 / IPv6 ULA 私有地址，回环与云元数据地址始终阻断。每条投递附带基于密钥与时间戳、投递 ID、原始请求体计算的 HMAC-SHA256 签名。

Telegram、飞书与微信 ClawBot 渠道客户端同样使用受限拨号层并限定官方域白名单（`api.telegram.org`、`open.feishu.cn` / `open.larksuite.com` 及对应 WSS Frontier、`ilinkai.weixin.qq.com`），禁止重定向。双向操作与自然语言对话仅对本人自助验证的私聊身份开放；一次性绑定码仅存 SHA-256 哈希，交互操作经原子认领后通过平台 `ai.ToolRuntime` 在 `RoleUser` 下执行，管理员分配的单向推送目标不自动获得交互权限。

## 当前隔离范围

内置模块随可信应用代码一起编译，共享进程、数据库连接和服务依赖；模块边界不提供第三方代码沙箱。已保存的外部模块是用户管理的独立 HTTP 服务，当前不开放通过网址新增。兼容页面使用同源 iframe 嵌入，与宿主共享浏览器信任边界，不能当作不可信插件隔离。同源代理会去掉浏览器 Cookie 和客户端 Authorization，注入该模块专用服务凭据，屏蔽上游 `Set-Cookie`，并拒绝路径穿越、`/_workbench/*` 业务代理、不安全重定向和未许可的非本机拨号。默认只连接 loopback。模块开关检查后续入口；外部模块停用会立即关闭宿主业务门控并在约 1 秒内关闭本机代理 WebSocket，但不保证远端任务已经停止。

应用按用户隔离个人业务数据，管理员管理用户、模块启停、共享服务、备份和运行配置。角色在请求时读取，禁用或撤销凭据后既有登录失效。管理员角色不自动绕过个人数据归属；外部模块的历史协议不提供用户隔离，因此普通用户不能访问其页面和代理。私有服务缺失身份时返回错误，AI 工具继承调用者身份，事件、后台任务及通知保留用户归属，见[用户与权限](multi-user.md)。

行情接口仍要求工作台身份。富途主行情不使用其他用户的 Schwab 令牌，也不开放富途交易；行情可用不意味着获得持仓、订单或交易权限。投资更换 Key、Secret、回调或重新完成 OAuth 时，会关闭已有 Streamer 与客户端连接；连接建立过程校验配置版本，避免旧身份的 LOGIN 在配置变更后生效。停用模块及进程关闭也会清理长连接。WebSocket 只接收事件，行情订阅使用受保护的 HTTP ADD 命令，无法通过该接口发送 ADMIN/LOGIN。同一网页会话或同一设备凭据的 SSE 与 WebSocket 共享每秒一次的登录状态检查。撤销、改密或全部注销会主动关闭相关连接。夜盘覆盖开关关闭时，工作台夜盘 WebSocket 返回 409 且不升级；`?mode=main` 的富途主行情只要求服务启用，关闭夜盘后仍可接收普通时段数据。模式在握手时绑定连接，订阅命令按用户、登录会话、owner 和 generation 校验，不能借其他连接控制订阅。富途推送不可用时在已升级连接上发出 TryAgainLater。
