# 架构与目录

Workbench 是本地优先、支持多用户的个人工作台。当前采用 Go 模块化单体、React 前端和共享数据库工作空间；个人业务数据按用户隔离，管理员管理系统与共享服务配置。原生运行默认 SQLite，Docker Compose 默认 PostgreSQL。前端生产资源嵌入 Go 程序，数据库与本地运行目录见[数据设计](data-model.md)，权限与升级见[用户与权限](multi-user.md)。

## 三层职责

| 层级 | 后端目录 | 职责 |
|---|---|---|
| 业务应用层 | `internal/modules/` | 待办、投资等具体业务，拥有各自数据、规则、接口、任务与界面 |
| 通用能力层 | `internal/capabilities/` | AI、对话、调度、通知、总览等可复用服务 |
| 基础设施层 | `internal/foundation/` | 数据库生命周期、鉴权、可靠事件、模块注册、HTTP 与 ID 工具 |

`internal/contracts` 存放跨层接口、可信用户身份与资源描述。`internal/app` 负责装配、运行生命周期及平台配置接口；它不是业务模块目录。`internal/webui` 负责嵌入前端资源和 SPA 路由回退。

## 当前目录

```text
cmd/workbench/                 启动参数、环境变量、信号处理
internal/
  app/                         依赖装配、平台路由、设置、备份入口
  contracts/                   Module、外部协议类型、可选生命周期/路由、Event、Job、AI、Notification、Widget
  foundation/
    auth/                      用户、角色、凭据、Session、设备令牌、PAT/OAuth 2.1、Host/Origin/CSRF
    database/                  SQLite/PostgreSQL、迁移、SQLite 备份及平台 SQL
    events/                    事务事件存储与投递
    modules/                   内置与外部目录、启停门控、外部控制客户端与同源代理
    httpapi/                   JSON 请求与响应
    identity/                  实体 ID
    logging/                   JSON 日志、等级校验与动态过滤
  capabilities/
    ai/                        Pi AI 运行时进程管理、NDJSON IPC、文本生成、工具执行与用量统计
    conversation/              对话持久化、普通响应与流式响应
    dashboard/                 Widget 目录和总览布局
    notifications/             通知持久化、状态操作、SSE、第三方统一推送网关
    mobilepush/                APNs/FCM 设备令牌与投递
    webhooks/                  Webhook 订阅、HMAC-SHA256 签名投递与 SSRF 拨号控制
    mcp/                       Streamable HTTP MCP 服务端（复用 AI 工具运行时）
    scheduler/                 调度、执行记录、重试与恢复
  modules/
    todo/                      待办、独立与关联提醒、原生周期与完成历史
    investment/                Schwab 个人券商代理、Futu 行情、Lightweight Charts 投资终端
    news/                      RSS/Atom、关注规则、翻译摘要、简报
  webui/dist/                  已检入的前端生产资源
web/src/
  app/                         登录、OAuth 授权确认页、可折叠侧栏与移动底栏外壳（Sidebar、MobileNav、UserMenu、navigation.ts）、路由兜底、主题
  features/                    AI 面板、总览、通知、平台设置
  modules/
    registry.ts                编译期业务界面注册表（pages、widgets、widgetMeta、icons、settings、adminSettings、menu、subpages）
    todo/                      Todo 页面、Widget、设置、查询、schema
    investment/                行情、持仓与订单页面、Widget、个人授权及共享行情设置、查询、schema
    news/                      资讯、来源、规则、简报、设置、查询、schema
  components/
    ExternalFrame.tsx          外部模块页面与设置 iframe 容器
    dashboard/                 总览卡片页眉组件（WidgetHeader）
    ui/                        Badge、Button、Card、Checkbox、ConfirmDialog、Dialog、EmptyState、Field、Notice、PageHeader、Select、Sheet、Skeleton、Switch、Tabs、useConfirmDelete
  shared/                      HTTP 客户端、平台共享 schema、工具
  styles.css                   主题变量与共享样式
  assets/fonts/                本地打包的 Outfit 标题字体（woff2 与 SIL OFL 许可证）
deploy/                        systemd、反向代理、源码构建与低内存配置
ai-runtime/                    轻量 Node.js Pi AI Runtime（`@earendil-works/pi-ai` + `@earendil-works/pi-agent-core`）
.github/workflows/             CI 验证与版本标签发布
Dockerfile                     应用镜像构建
compose.yaml                   发布镜像与内置 PostgreSQL
compose.app.yaml               公共应用配置，可独立运行 SQLite 或连接外部 PostgreSQL
examples/external-module/      独立进程的外部模块协议示例（不编入核心）
scripts/                       构建、发布、部署验证与浏览器回归脚本
doc/                           当前设计和使用开发说明
sqlc.yaml                      平台和各模块的 SQL 生成配置
```

业务按模块优先组织，前后端使用同一个模块 ID 对应两个目录。模块专属的类型、查询、设置和第三方联动留在模块内；通用目录保留平台或明确共享的内容。

Go 模块内部先按职责拆文件、保留同一 package。`module.go` 聚焦构造、Manifest、迁移声明与注册，业务操作、HTTP 入口、Job、事件和 AI Tool 按实际需要分文件。SQL 和迁移随业务归档，不建立横跨全部业务的 handlers、services 或 models 目录。

## 依赖边界

```text
cmd/workbench → app（配置还使用 auth.Mode）
app → contracts + foundation + capabilities + modules + webui
modules/<id> → contracts + 自身代码/sqlc + foundation/httpapi、identity
capabilities → contracts + foundation；部分能力相互组合
foundation → contracts + 自身基础设施
contracts → 标准库
```

业务通过构造函数接收数据库连接、事件发布器、通知服务和文本生成等依赖，不直接依赖其他业务或通用能力实现。能力层可以组合能力，例如 conversation 使用 ai Gateway。底座不依赖业务，模块不读写其他业务的表。

前端业务目录使用共享组件、HTTP 客户端和平台描述类型，通过 `*.module.ts` 提供页面、Widget、图标，以及可选的个人设置 `settings` 和后台共享设置 `adminSettings`。Shell 根据平台返回的标识映射本地注册项，不包含具体业务页面实现。模块之间不直接导入彼此实现。组件选型、页面状态、可达性和响应式约定见[前端界面规范](frontend-guidelines.md)。

[架构测试](../internal/modules/architecture_test.go) 检查后端业务跨模块导入和直接依赖能力/app 实现；[ESLint 配置](../web/eslint.config.js) 按模块目录生成前端跨模块及 app 导入限制。SQL 表归属仍需审查；共享数据库连接没有提供模块级权限隔离。

## 装配与启停

[App.New](../internal/app/app.go) 打开并锁定所选数据库、执行对应方言的平台迁移，创建事件存储并调用 `ResetConsumers` 清理一次旧消费者注册元数据，再创建通用服务与业务模块。SQLite 使用工作空间文件锁；PostgreSQL 使用独立连接持有同一数据库和 schema 范围的 advisory lock。Registry 校验模块声明、执行对应方言的模块迁移、收集注册资源、同步模块元数据并加载启停状态，对所有实现 `ModuleLifecycle` 的模块恢复持久化意图；随后装配通知 SSE、事件投递（启动时调用一次 `Dispatcher.Register` 写入消费者主题并补齐历史投递）、调度、鉴权、AI、对话和 HTTP 路由，加载持久化设置。

注册目录先在内存收集并校验，失败时不发布可用目录。模块迁移在注册目录构建前执行，不与全部注册操作组成一个可回滚事务。

`App.Run` 绑定 HTTP 监听地址，启动调度器、事件投递和 HTTP 服务，再调用模块声明的 `ModuleStartup.OnStarted`；后台初始化随运行 context 结束。模块资源的会话加载与响应包装通过 `ModuleSessionPolicyProvider` 声明。HTTPS 在反向代理处终止，应用以固定外部 URL 配置 Cookie 和来源校验；部署方式见[部署指南](deployment.md)，发布流程见[发布指南](release.md)。退出时先调用 `scheduler.Shutdown` 取消并等待在途定时与补跑任务结束，再由 Registry 关闭业务入口、外部模块探测与代理 WebSocket，并按构造顺序逆序释放内置模块生命周期资源；随后关闭 HTTP 服务与数据库。宿主退出不会把外部模块改写为用户停用。

新增模块通过 `internal/app/app.go` 的后端清单及前端 `<id>.module.ts` 文件注册，代码随程序构建。已保存外部模块的历史协议见[外部模块第一阶段](archive/external-modules-phase-1.md)。内置启停影响模块 HTTP、Job、事件消费者、AI Tool、导航和总览卡片。外部模块的 `enabled` 是用户期望；业务页面/API/WS 只在当前连接的当前代数确认启用且健康不是 `offline`/`incompatible` 后开放。设置页在停用时仍可访问。停用不会删除表、历史数据或布局偏好。隐藏 Widget 只影响总览展示。

内置模块的 `enabled` 同样表示持久化期望；`observedEnabled` 表示生命周期回调确认的状态。回调执行期间 `pending=true`、实际状态未知，业务入口关闭；回调失败返回 HTTP 503，目录显示 `health=degraded` 和 `lastError`，保留意图且不开放业务入口。管理员可在后台业务管理重试同一意图，重启时也会重新恢复。每个模块的持久化和回调串行执行，关闭不会与该模块回调并发。初始化失败会关闭所有已传入模块的资源，正常关闭每个资源一次。这里的确认表示回调完成，业务上游连接状态由各模块分别检查。

## 关键协作流程

- 业务写入与领域事件使用同一 `*sql.Tx`，`Store.PublishTx` 按 `event_consumer_topics` 在同一事务内扇出投递记录；PostgreSQL 默认以 Serializable 开启显式事务，序列化冲突会回滚并返回错误。启动时 `ResetConsumers` 清空旧消费者元数据，`Dispatcher.Register` 写入当前消费者主题并按消费者配置决定是否补齐历史投递（`SkipBackfill: true` 时仅投递新事件，如 `core.webhooks`）；运行期 Dispatcher 只按租约领取和执行投递，不重复扫描全部历史，失败按策略重试，超过次数记为 `dead`，业务消费者承担幂等处理。
- 开放接入通过可选契约 `ModuleOpenAPIProvider` 装配版本化路由 `/api/v1/<module>/*`，并与 `/api/v1/notifications`、`/mcp` 及 OAuth 2.1 端点共用外部 Bearer 鉴权与作用域校验，详见[开放 API 与 MCP](open-api.md)。
- Job 的定义来自代码，数据库保存调度状态和运行记录。支持 cron、interval、once，运行前检查模块状态；恢复时依据 misfire 配置跳过或补跑一次，启动补跑与正常调度共享单实例执行门控，并在 `Shutdown` 时统一取消和等待。
- 通知服务统一保存通知及变更事件。SSE 将变更告知浏览器，浏览器再查询通知数据；它不提供完整事件历史回放。
- 对话、翻译、摘要与简报统一经 `ai.PiProvider` 与按需启动的 Node.js Pi AI Runtime（stdio NDJSON 多路复用）执行；未启用 AI 时不启动子进程，空闲 5 分钟自动停止。工具循环由 `pi-agent-core` 驱动，但所有业务工具校验、权限身份（`contracts.Principal`）、幂等与审计全部在 Go `ai.ToolRuntime` 内执行，Node 进程不接触数据库或业务实现。
- Dashboard 合并模块 Widget 声明和持久化布局，业务 Widget 自己读取数据。平台设置和业务设置分别由 `features/settings` 与模块的设置组件负责。个人设置位于 `/settings`，管理员也在此管理本人配置；后台设置位于受管理员路由保护的 `/admin/settings`，负责用户、全局启停及共享服务。模块两类设置通过 Registry 装配，不在外壳绑定具体业务组件。外部模块使用宿主通用 iframe 容器加载远端页面和后台业务设置，不注册总览 Widget、Job、事件或 AI Tool。

