# 业务模块开发指南

按本次需求定位模块与文件。遵循精简原则（KISS / YAGNI）：按当前具体需求直接编写实现，不预留未使用的抽象层、不编写冗余的包装层或空壳函数，不预先创建空目录。现有内置模块为参考实现，新业务一律以进程内模块加入；通过网址接入外部模块已取消（历史兼容见 [归档文档](archive/external-modules-phase-1.md)）。

## 代码归属

一个业务对应 `internal/modules/<id>/` 和 `web/src/modules/<id>/`。模型、查询、迁移、业务用例、HTTP、定时任务、事件、工具、页面和模块设置都归该业务管理。第三方集成如果只服务一个业务，先留在该模块内，例如 Investment 的券商代理。

```text
internal/modules/reading/       示例：按需求添加的业务
  module.go                    构造、Manifest、Migrations、Register
  book.go                      模型与业务操作
  http.go                      HTTP 请求处理
  jobs.go                      有定时任务时添加
  events.go                    有事件消费时添加
  tools.go                     有 AI Tool 时添加
  migrations/00001_reading.sql
  migrations-postgres/00001_reading.sql
  query/books.sql
  sqlc/                        生成查询
  *_test.go                    对应行为的测试
web/src/modules/reading/
  reading.module.ts            前端注册入口
  ReadingPage.tsx
  ReadingWidget.tsx            提供总览卡片时添加
  ReadingSettings.tsx          提供业务设置时添加
  queries.ts                   接口函数、查询 hooks、缓存刷新
  schema.ts                    业务响应校验和类型
```

Go 同一模块先按文件分工，出现独立职责和实际复用需求后再拆子包。公共契约放 `internal/contracts`，前端业务类型放模块的 `schema.ts`；`web/src/shared/schema.ts` 用于模块目录、Widget、通知等平台共享数据。

## 后端接入

1. 选择稳定的模块 ID：小写字母开头，其余使用小写字母、数字和下划线，最多 63 字符。业务表使用 `<id>_` 前缀，资源标识使用 `<id>.` 前缀，HTTP 使用 `/api/modules/<id>/...`。
2. 实现 [contracts.Module](../internal/contracts/module.go)：`Manifest()`、`Migrations()`、`Register()`。当前 Registry 支持 `ContractVersion: 1`；业务版本独立维护。
3. 在构造函数显式接收所需依赖并检查必需项。Todo 使用位置参数，Investment 使用 `Dependencies`；根据依赖数量选择清楚的签名。
4. 在 [internal/app/app.go](../internal/app/app.go) 创建模块并加入 `modules.InitializeWith` 清单。模块注册阶段只声明资源，检查并返回每个注册错误，不执行远程请求或业务写入，也不启动后台循环。有长连接或进程资源时实现 `ModuleLifecycle`；OAuth 回调或静态资源实现 `ModuleRouteProvider`；资源会话策略使用 `ModuleSessionPolicyProvider`；HTTP 启动后的后台初始化使用 `ModuleStartup`；需对外暴露 `/api/v1/<id>/*` 开放接口时实现 `ModuleOpenAPIProvider`。Registry 自动恢复和管理生命周期，App 通过契约装配额外行为。启停回调必须支持重试，失败后目录保留期望状态、实际状态为未知，业务入口关闭。
5. 模块通过同一个 `embed.FS` 嵌入 `migrations/*.sql` 和 `migrations-postgres/*.sql`，`MigrationSet` 分别声明 `Dir` 与 `PostgresDir`。两个目录使用相同版本号并表达相同结构；PostgreSQL DDL 使用 `BIGINT`、`BYTEA`、`DOUBLE PRECISION` 和 TEXT JSON 校验。固定 SQL 放 `query/`，在 [sqlc.yaml](../sqlc.yaml) 登记 SQLite engine 的 schema、query 和生成目标，运行 `sqlc generate` 并提交 `sqlc/` 代码；运行时适配 PostgreSQL 占位符。

业务不直接 import 其他业务、`internal/app` 或 `internal/capabilities` 实现。使用 `contracts` 接口注入，底层 HTTP/ID 工具可使用 `foundation/httpapi` 和 `foundation/identity`。共享数据库连接用于本业务表；跨业务读取应先设计公开契约或事件。

## 使用通用能力

| 需求 | 接入方式 | 业务需要负责 |
|---|---|---|
| 保存数据 | 注入 `*sql.DB`，使用自身 sqlc Queries | 两种方言的表和迁移、校验、事务 |
| 发布可靠事件 | `EventPublisher.PublishTx` | 主题、版本、载荷和聚合 ID |
| 消费事件 | `ModuleRegistrar.Consume` | 消费者 ID、主题、超时、重试次数、幂等 Handler |
| 定时任务 | `ModuleRegistrar.Job` | 时间规则、时区、超时、重试、misfire、Handler |
| 站内通知 | `NotificationService.Create/CreateTx` | 提醒条件、纯文本、站内跳转、幂等键 |
| 生成文本 | `TextGenerator.GenerateText` | 指令、必要的业务输入、不可用和失败反馈 |
| AI 调用业务 | `ModuleRegistrar.Tool` | 严格参数 schema、风险、Handler |
| HTTP 接口 | `ModuleRegistrar.Handle` | `net/http.Handler`、请求校验和响应 |
| 导航和卡片 | Manifest Navigation、`ModuleRegistrar.Widget` | 稳定标识、路由、数据接口和前端组件 |

业务写入与对应事件放在同一事务里，使用 `queries.WithTx(tx)` 和 `PublishTx(ctx, tx, event)`，成功后通过事件发布器的 `CommitEvents(tx)` 提交并唤醒调度器。远程读取、AI 请求放在写事务外。事件按至少一次交付设计，Job 也可能重试，幂等应使用业务语义，例如行情的 `(symbol, asOf)`、提醒的 `todo:reminder:<id>:<revision>:<firedAt>`。

新建提醒统一调用通知服务，不直接插入通知表。`actionRoute` 使用站内路径，组件统一由通知中心渲染。模块停用会阻止后续入口，隐藏卡片不会停止业务；功能需要自行关闭时可增加模块设置。

业务主动生成文本时处理 `contracts.ErrAIUnavailable`，保留非 AI 功能可用。AI Tool 的对象 schema 要求 `additionalProperties: false`，属性进入 `required`，可选值通过可空类型表达。写工具需要幂等键；高风险工具还需要运行时确认信息，当前聊天界面没有通用高风险确认流程。具体契约见[接口与契约](contracts.md)。

## 前端注册和查询

在 `<id>.module.ts` 导出满足 [ModuleUI](../web/src/modules/registry.ts) 的声明：

```ts
import { lazy } from "react";
import type { ModuleUI } from "../registry";

export default {
  id: "reading",
  pages: { "reading.list": lazy(() => import("./ReadingPage")) },
  widgets: { "reading.summary": lazy(() => import("./ReadingWidget")) },
  // 可选：总览卡片图标与排序、侧栏与移动端子导航菜单、模块子页面
  widgetMeta: { "reading.summary": { icon: List, summaryOrder: 10 } },
  menu: [
    { label: "列表", to: "/reading", description: "全部条目", icon: List },
    { label: "统计", to: "/reading/stats", description: "阅读进度" }
  ],
  subpages: { stats: lazy(() => import("./ReadingStatsPage")) }
} satisfies ModuleUI;
```

`menu` 是模块在侧边栏（展开时缩进列表、收起时侧向浮层）与移动端顶栏下方的子导航项。`to` 是站内路径，可以带查询参数，用于深链到页面内的视图（如 `?view=`、`?tab=`）。不声明 `menu` 时，一级入口只是一个普通链接；目前只有投资声明了菜单，待办、资讯用页内标签切换视图。菜单只能由模块在自己的 `<id>.module.ts` 中声明；总览、通知、设置是平台普通链接，共用的导航类型与匹配规则在 `web/src/app/navigation.ts`，外壳不导入业务实现，ESLint 边界保持不变。

`subpages` 把额外页面挂到模块导航路由下，路径为 `${route}/${path}`，如 `/investment/positions`。路径只允许小写字母、数字、连字符和 `/`。子页面只在模块的导航路由可用时渲染，模块停用或启动中时由平台路由兜底显示对应状态。子页面不需要后端 pageKey，所以不能和后端已经占用的路径重名，例如 `/investment/terminal`。新功能优先放到新的子页面上，不要改动已有页面的结构。

Registry 通过 `./*/*.module.ts` 收集声明，校验模块和资源标识。页面 key、Widget kind 必须与后端对应；组件通过 `React.lazy` 加载。个人业务配置声明为可选的 `settings` 懒加载组件，在 `/settings` 展示；共享业务配置声明为可选的 `adminSettings`，仅在 `/admin/settings` 展示。两者接收 `{ enabled: boolean }`，只登记实际提供的资源；目前投资同时提供本人 Schwab 授权与后台共享投资配置。设置组件仍归业务模块，外壳通过 Registry 装配，不直接导入业务实现。业务关闭时暂停业务查询，并按用户权限展示启用入口或联系管理员的状态。

接口函数与查询 hooks 放 `queries.ts`，响应的 Zod schema 和推导的业务类型放 `schema.ts`。`api` 返回 `unknown`；需要读取响应时使用 `apiValidated` 或 `schema.parse`，不要通过类型断言绕过校验。新增或修改关键接口时，在 `internal/app/frontend_contract_test.go` 捕获真实响应，并在 `web/tests/contracts.test.mjs` 注册对应生产 schema。页面保留表单状态、交互反馈和渲染。参考 [Todo queries](../web/src/modules/todo/queries.ts) 与 [Investment queries](../web/src/modules/investment/queries.ts)。

业务查询 key 通过 [moduleQueryKey](../web/src/shared/queryKeys.ts) 以模块 ID 开头，例如 `["todo", "tasks"]`；业务卡片使用 `["todo", "widget", widget.id]`。写入后刷新受影响的模块前缀；修改总览布局或模块目录时刷新 `["dashboard"]`。启停模块通过 `clearModuleQueries` 取消并移除该模块查询，其他模块与平台查询继续执行。列表读取 `nextCursor`，沿用后端分页语义，不能只请求第一页后在客户端当作全量数据。

共享 `api` 客户端处理同源凭据、CSRF 和标准错误。复用 `components/ui` 中的页面标题、卡片、按钮和确认弹窗，配色使用 `styles.css` 语义变量，图标使用 Lucide；其余交互约定见 [web/README](../web/README.md)。

## 前端页面

新业务页面按[前端界面规范](frontend-guidelines.md)选用共享组件。加载使用 `Skeleton`，空数据使用 `EmptyState`，请求失败使用 `Notice`；布尔设置使用 `Switch`。删除流程使用 `ConfirmDialog` 与 `useConfirmDelete`，不新增重复的确认弹窗、状态组件或焦点恢复实现。

页面在桌面和最小 360px 宽度下保持可操作，使用主题变量并验证浅色与深色主题。图标按钮提供 `aria-label`，帮助和错误文字通过 `aria-describedby` 关联控件，任何操作都不能只在悬停时出现。

## 外部模块

当前仅从项目代码和文件注册新业务，不开放通过网址新增外部模块。已保存的外部模块仍以独立 HTTP 服务运行，不导入 `workbench/internal/...`，也不编入核心二进制；宿主保留管理和页面加载兼容。现行接口见[接口与契约](contracts.md)，远端 v1 类型见 [contracts/external.go](../internal/contracts/external.go)，第一阶段设计与协议见[历史记录](archive/external-modules-phase-1.md)。[examples/external-module](../examples/external-module/README.md) 用于兼容测试。

前端 `web/src/modules/registry.ts` 仍只收集内置页面。外部页面走 `/apps/{id}/{pageName}` 和通用 iframe；未知图标回退到宿主默认图标。历史外部业务的管理与设置入口位于后台业务管理，设置弹窗在业务停用时保持可开；启用超时显示 pending，不能显示成功。

## 验证和文档维护

测试聚焦核心主链路、权限与多用户隔离、数据一致性、模块 import 边界和关键接口契约，不追求全覆盖，不跨层重复验证同一规则。修改 SQL 时检查迁移与生成查询，修改页面或交互时按需手工验证。完整检查入口：

```bash
./scripts/test.sh
```

该脚本检查 sqlc 生成漂移、Go 测试、前端 lint、前后端契约测试和生产构建，通过即代表满足仓库合入标准。`scripts/*.e2e.cjs` 为重型 Playwright 浏览器回归，不作为日常合入前置，也不需要为常规功能新增 E2E 脚本。

新增模块后，在 [internal/modules/README](../internal/modules/README.md) 和 [文档入口](README.md) 登记，并在 `doc/modules/` 记录当前功能、数据归属与接口。调整公共能力、配置或数据库结构时同步更新对应文档。
