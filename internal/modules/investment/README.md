# 投资模块代码导航

投资业务继续编入 Workbench 主程序。Go 代码保留在 `investment` package 内，按职责分文件；迁移、查询和 sqlc 生成代码由本模块拥有。

| 职责 | 文件 |
|---|---|
| 装配、注册、模块启停与退出 | `module.go` |
| 用户连接、权限、后台用户枚举与访问撤销 | `users.go` |
| Schwab 配置与持久化 | `schwab.go` |
| OAuth 页面与回调、令牌刷新、REST 代理 | `schwab_oauth.go`、`schwab_auth.go`、`schwab_proxy.go` |
| Schwab 实时连接、凭据读取、浏览器入口 | `streamer.go`、`streamer_credentials.go`、`streamer_http.go` |
| 后台价格采集、监控行情源选择、交易日历、规则与历史 API | `monitor.go`、`monitor_provider.go`、`monitor_quotes.go`、`monitor_http.go` |
| 主行情源选择 | `marketdata.go` |
| 净值快照与历史 | `networth.go` |
| 总览快照、行情与提醒 | `overview.go` |
| 持仓与订单读取 | `portfolio.go` |
| 图表与交易偏好 | `preferences.go` |
| AI 工具 | `tools.go` |
| 富途配置、主行情查询与 HTTP 入口 | `futu.go`、`futu_marketdata.go`、`futu_http.go` |
| Futu 连接与推送、订阅租约、历史查询与缓存 | `futu_gateway.go`、`futu_subscriptions.go`、`futu_history.go` |
| 富途 REST 签名与请求、推送连接与鉴权、报价解码 | `futu_rest.go`、`futu_stream.go`、`futu_quotes.go` |
| 夜盘开关与终端入口路由 | `overnight.go`、`chart.go` |
| 工作台自选表持久化、编辑版本检查 | `watchlists.go` |
| 模块内共享的路径、时间及随机值辅助函数 | `helpers.go` |

根 `Module` 持有共享富途网关及用户连接映射；每个用户的子 `Module` 独立持有 Schwab `tokenMu`、OAuth 状态查询、Streamer、交易日历及总览缓存。HTTP 和 AI 工具入口从可信 `contracts.Principal` 选择连接；个人业务缺少身份时拒绝访问。后台任务通过 `UserDirectory` 枚举有效用户，最多同时处理四个用户。`RevokeUser` 关闭该用户的 Schwab 与富途下游连接并取消资产采集，其他用户的行情继续通过共享上游连接分发。

## 数据与权限

| 数据 | 归属 |
|---|---|
| `investment_schwab_app` | 管理员维护共享 App Key、Secret、回调地址和配置版本 |
| `investment_schwab_connections` | `user_id` 独立令牌、授权时间、OAuth state、连接错误和 Streamer 信息 |
| 自选表、投资偏好、监控规则、触发历史、监控状态 | `user_id` 隔离；修改和分页同时限定归属 |
| 净值及授权账户范围 | 用户、账户及日期/授权时间联合主键 |
| `investment_trade_audit` | 记录用户、账户、接口、结果及时间，不保存订单正文或令牌 |
| 富途配置、上游行情池及 K 线缓存 | 全局共享；配置读写仅管理员可用，已登录用户可读取行情；主行情缓存按时段/周期与旧夜盘缓存隔离 |

`GET /schwab` 返回本人连接状态及 `configured`。普通用户的 `appKey`、`callbackUrl` 为空，`hasAppSecret` 为 false；管理员可读应用配置。`PUT /schwab` 只接受管理员，配置变化递增版本，使所有旧连接和未完成 OAuth state 失效。断开、授权和刷新只操作本人连接。公开 OAuth 回调由持久化的一次性 state 确定用户，与回调 Cookie 无关；状态查询只对发起用户开放。

交易代理按前端实际接口及 HTTP 方法放行；账户路径必须属于调用者令牌返回的账户集合。写操作先记录审计，发送后记录 HTTP 结果或不确定状态，未经重放。管理员也不能借用其他用户的令牌。

`GET /futu`、富途配置、服务断开及 `PUT /overnight` 仅管理员可用。普通用户通过 `GET /market-data`、`GET /overnight` 和总览读取脱敏状态。富途租约同时绑定用户、登录会话、WebSocket owner 和连接代数；推送只发送给实际订阅对应标的和周期的连接。订阅上限为每连接 64、每用户 128、共享上游租约 1024。本人 Schwab 授权有效时以 Schwab 为主，富途仅补夜盘；未绑定或授权失效时，富途提供美股/ETF 独立看盘，账户与交易仍不可用。`marketdata.go` 选择当前用户的行情源，`futu_marketdata.go` 提供主行情报价、精确代码查询及分时段历史。主模式 WebSocket 使用 `?mode=main`，不依赖夜盘开关；模式绑定连接，K 线命令指定具体行情时段。

迁移 `00014_users.sql` 将旧个人数据和 Schwab 授权归入 `owner`，清除旧 OAuth state；新用户无个人数据。升级前备份；该迁移拒绝降级，回到单用户版本需恢复升级前备份。

价格扫描由 `scanMu` 串行化，行情 HTTP 不持有业务写锁；提交前取得 `monitorMu`、`tokenMu`，检查启停、规则版本及当前授权。规则 CRUD 与生命周期也通过 `monitorMu` 串行。每日触发记录与通知事件共用事务，使用平台 `NotificationService`，不直接发送 TG。

## 投资终端

[InvestmentPage.tsx](../../../web/src/modules/investment/InvestmentPage.tsx) 通过同源 iframe 打开 `/investment/terminal`。[chart.go](chart.go) 调用平台注入的终端处理器。[webui.go](../../webui/webui.go) 提供 Vite 嵌入的预览入口，直接请求 `/investment-preview.html` 返回 404。

| 位置 | 职责 |
|---|---|
| [React 终端](../../../web/src/modules/investment/preview/) | `main.tsx` 启动，`InvestmentPreview.tsx` 装配图表、侧栏和交易面板，`preview.css` 管理主题与响应式布局 |
| [行情适配](../../../web/src/modules/investment/preview/market.js) | 观察行情源，连接 Schwab 或富途，读取历史与实时行情 |
| [交易侧栏](../../../web/src/modules/investment/preview/OrderPanel.tsx) | 草稿、仓位、核对和确认提交，`tradingSchema.ts` 校验返回值 |
| [chart/](chart/) | `datafeed*.js` 规范化行情和时段，`broker*.js` 处理账户、持仓、订单与交易请求 |
| [身份](chart/identity.js)与[偏好](chart/preferences.js) | 终端身份绑定、用户变更处理、图表偏好保存与冲突检测 |
| [自选](chart/watchlists.js) | 列表恢复、自动保存、待提交草稿和重试 |

相关行为测试位于本目录的 `*_test.go` 和 `chart-tests/`。从仓库根目录运行 `go test -race ./internal/modules/investment`、`npm --prefix web run test:investment` 和 `npm --prefix web run lint:investment`；浏览器验证方式见 [scripts/README](../../../scripts/README.md#投资图表预览)，功能与接口见 [Investment 文档](../../../doc/modules/investment.md)。
