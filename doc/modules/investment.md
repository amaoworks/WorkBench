# Investment 投资

模块 ID 为 `investment`，显示名称为“投资”，页面为 `/investment`，子页面为 `/investment/positions`（持仓）和 `/investment/orders`（订单）。后端在 [internal/modules/investment](../../internal/modules/investment)，前端在 [web/src/modules/investment](../../web/src/modules/investment)。模块随 Workbench 主程序运行，内部按配置、授权、连接、订阅和历史行情分文件，见[代码导航](../../internal/modules/investment/README.md)。

模块在工作台进程内接入 Charles Schwab Trader API 和富途 WebAPI：Go 负责 OAuth、REST、行情连接和后台价格监控，Lightweight Charts 终端负责行情、持仓与订单界面。`/investment` 是全屏图表，价格监控在 `/investment/monitor`。

## 行情来源与权限

行情浏览与个人券商授权分开：

| 当前用户状态 | 常规、盘前与盘后行情 | 夜盘行情 | 账户、持仓、订单与交易 |
|---|---|---|---|
| 未绑定 Schwab | 可用的共享富途服务 | 富途，需开启夜盘且标的支持 | 不可用 |
| 本人 Schwab 授权有效 | 本人的 Schwab | 富途，需开启夜盘且标的支持 | 本人的 Schwab |
| 本人 Schwab 授权失效 | 可用的共享富途服务，只读看盘 | 富途，需开启夜盘且标的支持 | 重新授权前不可用 |

所有行情请求仍要求工作台身份；不共享管理员的 Schwab 令牌或其他用户的私人持仓。Schwab 官方行情 API 需要用户 OAuth，仅保存 App Key / Secret 不足以取得行情。富途主行情只覆盖美股和 ETF，不扩展期货、期权或外汇；Schwab 原有的个人交易能力不变。

`GET /api/modules/investment/market-data` 返回当前用户的行情路由状态：`provider` 为 `schwab`、`futu` 或 `none`，并提供 `schwabConnected`、`reauthorizationRequired`、`futuEnabled` 和 `overnightEnabled`。响应不包含共享 AppKey、私钥或券商令牌；它描述来源选择和功能开关，不代表上游实时行情权限已验证。页面据此选择行情源，而非仅凭 Schwab 连接状态拦截图表。两个来源均未启用时显示「暂无可用行情源」，按角色提供后台设置或券商连接入口；上游无权限或连接失败时显示实际错误，不构造报价。富途作为主源时，常规及扩展行情不依赖夜盘开关；Schwab 授权有效时不重复订阅富途普通时段行情。

富途能否返回实时数据取决于账号行情权限、目标标的、订阅及历史额度，保存凭据不代表实时行情已经可用。部署方须确认 Schwab 应用和富途行情许可允许该部署下的多用户使用。

## 监控规则

在 `/investment/monitor`（旧链接 `/investment?tab=monitor` 会跳转到这里）添加美股或 ETF 代码，选择上涨/下跌和正百分比阈值，最多 100 条规则。涨跌幅为 `(常规时段最新成交价 / 上一交易日收盘价 - 1) × 100%`；阈值支持两位小数，上涨最多 1000%，下跌最多 100%。首次有效检查已满足阈值时也会提醒。尚未授权时可以保存规则，页面显示授权或行情错误。

`investment.monitor_prices` 每分钟在服务端运行，同一标的只查询一次，每批最多 50 个代码，关闭网页不影响检查。进程必须保持运行。未连接时可预存规则，页面与终端侧栏显示「监控待授权」和连接入口。价格监控要求本人的 Schwab 授权，不随图表切换到富途。交易时段来自 Schwab `markets/equity` 的当天常规时段，日历最多缓存一小时，支持休市、提前收市和美东夏令时；无法确认时段时暂停判断。盘前、盘后和全部富途行情均不参与监控规则。

查询 `quotes` 的 `quote.closePrice`、`regular.regularMarketLastPrice` 和 `regular.regularMarketTradeTime`。只接受 `assetMainType=EQUITY`、`realtime=true` 的有效正价格；时间必须位于当天常规时段，距检查不超过三分钟且不能显著超前。错误或缺失数据清除本次有效价格并展示原因，不生成提醒。分钟采样可能遗漏短暂越线后回落的波动。

每条规则每个 `America/New_York` 交易日最多触发一次。涨跌两向可以分别建规则；编辑、暂停和重新启用同一规则不会清除当日记录。后台请求期间删除/修改规则、停用投资或变更授权，会阻止迟到结果触发提醒。触发快照、通知和通知事件在同一事务提交，重启后去重仍有效。删除规则会保留历史。

提醒保留在站内；可在「个人设置 → 通知推送」启用本人的 Telegram 接收，见 [外部通知](../notifications.md)。监控页不重复 Telegram 的启用状态和设置入口，只在已启用的推送最近失败时提示；规则卡片不显示「已用/上限」条数，后台检查空闲时也不显示状态标记，没有规则时显示空状态。页面展示最新价、前收盘价、涨跌幅、行情时间、检查状态和分页触发记录。后台超过三分钟未检查会显示中断。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/modules/investment/monitor` | 规则、行情快照和后台检查状态 |
| POST | `/api/modules/investment/monitor/rules` | 创建 `{ symbol, direction: "up"或"down", thresholdPercent, enabled }` |
| PUT / DELETE | `/api/modules/investment/monitor/rules/{id}` | 完整更新规则 / 删除规则 |
| GET | `/api/modules/investment/monitor/history?cursor=...` | 每页 50 条历史，返回 `nextCursor` |

## Schwab 连接

管理员在「后台设置 → 业务管理 → 投资」（`/admin/settings?tab=modules&module=investment`）维护 Developer Portal 的 App Key、App Secret，以及与登记完全一致的 HTTPS 回调地址；路径必须为 `/oauth/schwab`。该 URL 必须能从用户浏览器到达工作台进程，反向代理需实际支持 HTTPS，应用以 HTTP 提供后端并配置对应的 `WORKBENCH_PUBLIC_URL`。部署示例见[部署与发布](../deployment.md)。HTTP 页面不会自动生成可用回调；旧 HTTP 回调也会在发起授权前被拒绝。Secret 读取时不回显。更换 App Key 或回调必须重新填写 Secret；Key、Secret 或回调变化均清除旧令牌和长连接。

应用配置保存后，每个用户（包括管理员）分别在「个人设置 → 业务 → 投资」（`/settings?tab=modules&module=investment`）点击「登录 Schwab」，并在账户关联确认页点击 Done。共享应用未配置时，管理员可跳转后台配置，普通用户显示联系管理员；本人未授权或授权失效时进入个人授权流程。应用凭据全局保存，券商令牌、账户范围、持仓、订单和交易属于当前用户。管理员角色不允许跨用户访问账户。公开回调 `/oauth/schwab` 通过有效期十分钟的一次性 state 查找发起用户并校验授权，匹配后先持久化消费，再由服务端换取并保存令牌。缺少 code、授权过期或换取令牌失败也会消费匹配的 state，须重新发起授权，不能重试同一回调。回调独立于工作台会话，因为跨站跳转不携带 `SameSite=Strict` 会话 Cookie。成功页先建立工作台同站点文档，再自动返回 `/investment`，保留手动返回链接；`no-referrer` 避免授权查询参数进入下一跳 Referer。重新授权成功也会关闭旧 Streamer，终端重连后重新读取账户列表。

原生端先携带 App Bearer 调用 `POST /api/modules/investment/schwab/oauth/start`，取得 `authorizationUrl`、`statusId` 和十分钟有效期，再用系统浏览器打开 `authorizationUrl`。Schwab 完成后仍回到公开 `/oauth/schwab`，由服务端校验一次性 state 并换取令牌；系统浏览器不携带 App Bearer，URL 中也不放 App access token。原生端回到前台后，携带 App Bearer 轮询 `GET /api/modules/investment/schwab/oauth/status/{id}`，直到状态由 `pending` 变为 `succeeded` 或 `failed`。终态不再变更，重复回调不会再次换取令牌；有效期内已接受的回调等待令牌交换完成后确定结果。同一用户新的授权请求会使其尚未完成的旧请求失败，不影响其他用户；过期或进程重启后重新发起。

`investment.schwab_refresh` 每二十分钟检查访问令牌；REST 请求和新连接也会按需刷新。令牌刷新后关闭旧流，浏览器自动重新登录连接。断开操作保留应用配置，只清除本人的券商令牌及连接。所有券商访问令牌仅在服务端使用，代理不转发浏览器 Cookie。

刷新时确认令牌失效（`invalid_grant`，或 `invalid_client` 明确指出 refresh token 无效、过期或撤销）会持久保存 `reauthorizationRequired=true`，清除失效令牌并关闭旧连接。个人券商功能显示「Schwab 授权已失效」和「重新授权」入口；只有成功回调才恢复已连接状态。有可用富途服务时仍可只读看盘，持仓、订单、交易和价格监控不会因此恢复。终端断开会通知父页立即读取状态，其他页面的状态轮询作为补充。此机制处理实际失效，不发送提前到期提醒。

网络错误、429、5xx 和普通应用认证错误保留原授权，在页面显示可读错误，允许重试；原始 OAuth 错误正文不会回显。REST 返回 401 时仅对该请求使用的访问令牌检查刷新，迟到的旧请求不会改变新授权，也不会自动重放原业务请求。定时任务不再重复尝试已确认失效的刷新令牌。

## 富途服务与夜盘覆盖

富途可独立提供主行情，也可补充 Schwab 不含的美股夜盘（20:00–04:00 ET）。Schwab 普通及扩展行情约覆盖 04:00–20:00 ET。富途**只做行情，不接入富途交易**。

管理员在「后台设置 → 业务管理 → 投资」管理富途 AppKey 和夜盘开关。服务端从 PEM 文件读取私钥。保存 AppKey 后可测试鉴权、行情权限和剩余额度。停用富途行情时同时关闭夜盘。部署与密钥配置见[富途行情](../deployment.md#富途行情)。

- Regular / Premarket / Postmarket / Extended：按当前用户的主行情源读取；Schwab 授权有效时使用本人的 Schwab，否则使用可用的富途服务。
- 「行情时段」在图表工具栏提供常规、扩展、夜盘和全天。夜盘和全天仅在夜盘覆盖启用且标的受支持时可用。
- 扩展行情使用分钟图；从日、周、月线选择扩展时自动切到 5 分钟，扩展时段切换到这些周期也会回到 5 分钟。
- Night 的 K 线由富途 WebAPI 提供；仅支持具备夜盘权限的标的及 `1/5/15/30` 分钟，其他周期自动回到 5 分钟并短暂提示。
- 全天 (24H) 是同一张连续分钟图：按 `America/New_York` 时间拼接主行情源的 04:00–20:00（盘前、常规、盘后）与 Futu 的 20:00–次日 04:00 数据。Schwab 主模式由 Schwab 与富途合并，富途主模式的两个时段均来自富途。跨午夜和夏令时按真实时区处理，排序去重，不为休市或无成交时段补造 K 线，因此不代表周末也交易。仅支持 `1/5/15/30` 分钟，其他周期自动回到 5 分钟。只有夜盘覆盖启用且标的受支持时才显示/使用；历史回补失败会明确报错，不把缺少夜盘的半天数据当作完整 24H，富途历史额度限制仍适用。
- 富途主行情历史支持 `1/5/15/30` 分钟及 `1D/1W/1M`；Night/24H 仍仅使用上述分钟周期。历史可使用 `history-kline` 回补并写入本地缓存；上游历史额度按账号与标的计算。行情时段不改变下单面板中的「交易时段」，也不新增富途交易能力。

## 行情更新与恢复

图表、自选表和详情使用同一行情连接。报价、历史及实时 K 线按当前用户的主行情源读取。富途按完整美股或 ETF 代码查询，Schwab 支持标的搜索。

历史 K 线按时间排序和去重，连接变更时丢弃旧连接返回的数据。全天图按美东时段合并上游数据，缺少夜盘历史时返回错误。自选表的报价租约与图表的 K 线租约分别释放。

重连后恢复活跃订阅并回补历史。更换 Schwab 配置或重新授权时关闭对应旧连接。停用投资模块或关闭进程时清理连接。

## 接口与资源

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/modules/investment/market-data` | 当前用户的主行情源及脱敏路由状态，不检查上游行情权限 |
| GET/PUT | `/api/modules/investment/watchlists` | 工作台自选表读取/保存（需要编辑版本、会话和序号） |
| GET/PUT | `/api/modules/investment/preferences` | 按项保存投资偏好，保存需要编辑版本、会话和序号。GET 可按名称读取 `account`、`layout` 或 `lwc:layout` |
| GET | `/api/modules/investment/schwab` | 应用配置、连接状态、`reauthorizationRequired` 及最近错误 |
| PUT | `/api/modules/investment/schwab` | 管理员保存 `appKey`、`appSecret`、`callbackUrl` |
| POST | `/api/modules/investment/schwab/disconnect` | 清除本人的令牌和连接 |
| GET | `/api/modules/investment/schwab/oauth/login` | 跳转到 Schwab 授权页 |
| POST | `/api/modules/investment/schwab/oauth/start` | 为原生端创建一次性授权 URL，返回 `authorizationUrl`、`statusId`、`status`、`expiresAt` |
| GET | `/api/modules/investment/schwab/oauth/status/{id}` | 原生端查询 `pending`、`succeeded` 或 `failed` 授权结果 |
| GET | `/oauth/schwab` | 公开 OAuth 回调 |
| POST | `/api/modules/investment/schwab/oauth/refresh` | 检查并刷新访问令牌 |
| GET/POST/PUT/DELETE/PATCH | `/api/modules/investment/schwab/trader/v1/*` | Trader REST 代理 |
| GET/POST/PUT/DELETE/PATCH | `/api/modules/investment/schwab/marketdata/v1/*` | Market Data REST 代理 |
| GET | `/api/modules/investment/schwab/trader/ws`、`marketdata/ws` | 浏览器事件连接 |
| POST | `/api/modules/investment/schwab/marketdata/ws/command` | LEVELONE 服务的 ADD 订阅命令 |
| GET/PUT | `/api/modules/investment/futu` | 管理员读取或修改富途 AppKey 与开关，查看连接状态 |
| POST | `/api/modules/investment/futu/test` | 测试已保存的 AppKey，返回行情权限和可读取的额度 |
| POST | `/api/modules/investment/futu/disconnect` | 停用 Futu，同时关闭夜盘 |
| GET/PUT | `/api/modules/investment/overnight` | 用户读取安全状态；管理员修改夜盘总开关，启用前校验 Futu 依赖 |
| GET | `/api/modules/investment/futu/quotes?symbols=AAPL,MSFT` | 最多 50 个美股/ETF 的报价；返回 `items`，未知涨跌值为 null，源端没有时间戳时不填 `time` |
| GET | `/api/modules/investment/futu/symbols?query=AAPL` | 精确代码查询，返回 `items`，仅包含股票与 ETF，不提供全市场模糊搜索 |
| GET | `/api/modules/investment/futu/kline` | `symbol`、`resolution`、`from/to`（Unix 秒）及 `session=regular/extended/premarket/postmarket/night/equity24h`；未传 session 保留夜盘含义。历史查询失败时返回错误；`requireHistory=true` 要求提供完整区间 |
| GET | `/api/modules/investment/futu/quote/ws` | 默认夜盘，`?mode=main` 为主行情。夜盘关闭只阻止默认模式；`ready` 含 `owner` 与 `generation`，54 秒 ping / 60 秒读取超时，断开回收本连接引用 |
| POST | `/api/modules/investment/futu/quote/ws/command` | 行情 ADD/UNSUB；`resolution` 为空时订阅报价，其余按周期与 `session` 订阅 K 线；浏览器等待 `ready` 后传 `owner` 和 `generation`。缺 `owner` 返回 409，失效的连接返回 `applied:false` 和当前代次 |
| GET | `/investment/terminal` | Lightweight Charts 投资终端入口（由 `webui` 提供，禁止直接访问 `investment-preview.html`） |

导航 pageKey 为 `investment.overview`。总览卡片为 `investment.snapshot`（资产快照）、`investment.quotes`（持仓与自选行情）和 `investment.alerts`（提醒与异动），分别读取 `/api/modules/investment/overview/snapshot`、`overview/quotes`、`overview/alerts`。未绑定或授权失效且富途可用时，行情卡只读取本人的自选列表并显示富途行情及 `provider`；资产快照、持仓、订单和净值仍依赖本人 Schwab 授权，不会因富途行情可用而显示为已连接。

### Lightweight Charts 终端

网页 `/investment` 和同域 WebView `/investment/terminal` 统一使用基于 Lightweight Charts 构建的终端（原生端换票后直接打开该入口），`symbol` 参数可指定标的。

终端提供单图 K 线、成交量、周期与时段切换、加载更早 K 线和断线回补。图表、报价详情与自选共用 Schwab／富途行情和订阅接口。Schwab 沿用标的代码搜索，富途按完整美股或 ETF 代码查询。报价缺失时显示「—」。图表库随 Workbench 构建。

标的、周期、时段和自选保存在工作台数据库，刷新、重启或换浏览器后恢复。URL 标的优先用于本次打开。不可用的夜盘或全天时段显示为常规。自选可新建、重命名和删除列表，保留列表 ID、当前列表、分组、标的顺序和空列表。出现版本冲突时，本页保留草稿，可对发生冲突的项目单独加载工作台版本。

「技术指标」与画线工具栏支持收盘价简单移动平均线、RSI、MACD，以及水平线、趋势线和斐波那契回撤。指标跟随当前图表。水平线按标的显示；趋势线和斐波那契回撤按标的和周期显示，锚点所在 K 线加载后绘制。编辑和删除自动保存到个人 `lwc:layout`。

「导入旧布局」按需读取历史上保存的个人 `layout` 快照并列出可导入对象和跳过原因。确认前会再次检查快照版本，版本变化后须重新确认。导入第一张图中可识别的指标和画线，保留指标核心参数及可识别的样式，斐波那契回撤使用内置比例。已有对象或导入记录时禁用确认。旧布局保留原始内容及版本。

#### Schwab 交易

窄屏顶部通过周期菜单切换 K 线，图表下方可切换自选、下单与监控。嵌入桌面端工作台时，终端顶栏最右侧提供 AI 工作区开关，聚焦图表时也可用 Ctrl+J（macOS 用 ⌘J）切换。AI 分栏将终端压缩至 900px 以内时，默认收起自选。普通布局与 AI 窄栏分别记住本次看盘的自选开关。收起侧栏后图表填满剩余高度，高度不足时可在终端内滚动。

终端通过同源消息 `workbench.terminal.symbol` 上报当前标的。父页校验来源窗口和代码后更新 AI 页面位置及标签，标的未知时清除代码。切换标的保留原始页面地址和已加载的图表实例。

Schwab 授权有效的用户可展开「交易面板」，切换账户并查看持仓、当前订单、历史订单和当前标的成交。打开「成交」时，已加载的对应 K 线显示成交标记。交易账户沿用服务端 `account` 偏好。账户事件和重连后从 Schwab 刷新，另有 15 秒轮询。富途行情模式下隐藏交易面板。

股票和股票期权单腿订单支持市价、限价、止损及止损限价。提交前核对账户、标的、方向、数量、价格、有效期及交易时段。交易时段与图表行情时段独立。快捷仓位不足一个交易单位时清空数量，卖出「全部」保留零股。切换图表标的会清除新单草稿与核对内容。改单面板标明原标的和订单号，保留原方向及有效期，仅列出兼容的交易时段，提交时复核原单。部分成交和复杂订单的修改由 Schwab 处理。撤单提交后显示券商回读的状态。

下单、改单和撤单共用 Go Schwab 代理的用户身份、CSRF、账户归属和交易审计。网络异常、HTTP 408 或 5xx 时显示结果尚未确认，需在原账户核对。已受理的交易与后续回读错误独立显示。

### 持仓与订单子页面

前端 `investment.module.ts` 通过 `subpages` 注册了三个页面，入口在侧边栏「投资」分组（收起时以侧向菜单弹出，移动端在顶栏下方平铺），菜单项包括 图表（`/investment`）、价格监控（`/investment/monitor`）、持仓、订单。

- `/investment/monitor`（`MonitorPage`）：价格监控规则表格、弹窗编辑与触发记录；`/investment?tab=monitor` 重定向到这里，站内通知的 `actionRoute` 仍可使用旧地址。

- `/investment/positions`（`PositionsPage`）：顶部汇总条显示账户总值、持仓市值、现金、今日盈亏和持仓盈亏，下方持仓表支持按代码、市值、今日盈亏、持仓盈亏排序，列出代码、数量、均价、现价、市值、今日盈亏、持仓盈亏和占比。有多个账户时可在页头切换账户。点击代码会在交易终端中打开对应标的。窄屏横向滚动时固定代码列。每 30 秒刷新一次。
- `/investment/orders`（`OrdersPage`）：页头按最近 1、7、30、90 天（`?range=`）切换时间范围，下方按 全部/working/filled/canceled（`?status=`）筛选委托。条件单和组合单会按 `childOrderStrategies` 展开。页面只读，改单和撤单仍在交易终端中操作。
- 两个页面分别读取 `/api/modules/investment/positions` 和 `/api/modules/investment/orders?days=1|7|30|90&status=all|working|filled|canceled&tz=`，使用模块的 Zod schema 校验。`BrokerGate` 处理未配置、读取失败和需要重新授权的状态；页面提供手动刷新、重试和最近更新时间。
- 持仓现价来自行情报价，缺失数值返回 `null` 并显示 `—`；账户标识使用 Schwab 哈希，界面仅显示掩码标签。订单达到 500 条时按时间拆分读取并去重，无法完整读取时返回错误。多腿订单按买卖方向、腿比例和实际成交计算净价，同时展示每腿委托数量、成交数量与均价；成交比例不匹配时不显示组合净价。止损限价单同时显示限价和触发价。
- 子页面不能命名为 `terminal`，因为后端已经占用 `/investment/terminal*`。Vite 同时代理终端资源和 `/api` WebSocket。

### 净值历史

资产快照展示 1 个月、3 个月、1 年或全部净值记录，并支持选择账户。`GET /api/modules/investment/networth?range=1m|3m|1y|all&account=` 返回 USD 日快照；日期按 `America/New_York` 计算。`accountLabels` 以账户哈希为键，值是采集时写入的可读账户名。

启动、重新启用业务及每个工作日美东时间 16:15 采集账户净值、现金、持仓市值和当日盈亏，同一账户同一天覆盖更新。仅保存字段完整的账户，部分账户缺值时保留其他账户记录并报告失败。数据存放于 `investment_networth_snapshots`，当前授权可见账户由 `investment_networth_account_scopes` 限定。切换授权后保留历史存储，并按新授权账户范围读取。

曲线在缺记录或账户集合变化时断开，避免将账户范围变动显示为投资收益。每日明细提供对应日期、账户数与净值；尚无记录时显示空态。

## 后续计划

- 新窗口打开、页面铺满（隐藏工作台导航）、浏览器全屏等图表窗口操作后续再做；恢复时沿用服务端 `view` 偏好（`expanded`）记住页面铺满，入口位置另定，不遮挡图表工具栏和时间轴。
- 首屏加载待评估：合并首屏所需的账户摘要读取；预取首个标的的报价与 K 线；订单跨页缓存（按授权代次、账户和范围隔离并失效，首屏未完成订单覆盖全部非终态，`fromEnteredTime` 按下单时间）；Schwab 订单代理加短时缓存（数秒至十几秒，按授权代次、账户和查询参数隔离，账户活动时失效），并由服务端按非终态状态汇总未完成订单，减少终端启动和补读的请求耗时。

## 数据、验证与参考

模块构造时要求数据库和通知服务。价格监控通过行情接口读取交易时段与报价，Schwab 适配器在提交前保护授权版本检查。Streamer 接收凭据读取、上游地址和日志依赖；富途网关在 Go 中通过 REST 读取标的、报价、历史 K 线，通过富途 WebSocket 接收实时行情。应用配置表为 `investment_schwab_app`，个人授权表为 `investment_schwab_connections`，共享富途配置为 `investment_futu`，共享 K 线缓存在 `investment_futu_bars`。WebAPI 行情使用 `webapi:none:<session>:<resolution>` 区分时段与周期。升级迁移移除历史演示表 `investment_quotes` 和 `investment_summary`，旧迁移文件保留。SQL 和 sqlc 生成代码均在模块目录。

React 投资页目前不读取偏好的 `view` 项（接口与 schema 保留，供后续页面铺满使用）；图表选择、账户和布局由终端各自校验。删除偏好后的空值保留版本号，后续保存仍参与版本冲突检查。

Go 测试覆盖配置、OAuth、代理、连接确认、断线恢复和配置变更竞态；Node 测试直接导入终端 JS，覆盖交易安全约束、历史/实时 K 线与时段合并、偏好与自选保存及身份隔离。`./scripts/test.sh` 执行 sqlc 漂移检查、Go 测试、React/终端 JS lint、Node 测试与生产构建；浏览器预览回归见[脚本说明](../../scripts/README.md#投资图表预览)。模拟服务验证不替代真实券商端到端验收。

参考：[原始适配器 demo](https://github.com/invmy/schwab_API-tradingview_adapter)、[Cloudflare 代理](https://github.com/invmy/CF_schwab-API)、[Schwabdev](https://github.com/tylerebowers/Schwabdev)、[TradingView 账户切换契约](https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IBrokerConnectionAdapterHost/)。
