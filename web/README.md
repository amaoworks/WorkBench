# Workbench 前端

React + TypeScript 前端，使用 Vite、Tailwind CSS、Radix UI、Lucide、React Router、TanStack Query 和 Zod。安装版本以 `package-lock.json` 为准。

## 目录与归属

```text
src/app/                 登录、应用装配、可折叠侧栏与移动底栏外壳、路由兜底、主题
src/features/ai/         平台 AI 对话面板
src/features/dashboard/ 总览及布局配置
src/features/notifications/ 通知列表与 SSE
src/features/settings/  个人设置、后台设置及共享分类布局
src/modules/registry.ts 编译期业务注册目录
src/modules/<id>/       业务页面、Widget、模块设置、queries.ts、schema.ts
src/components/
  ExternalFrame.tsx     外部模块页面与设置 iframe 容器
  dashboard/            总览卡片页眉组件（WidgetHeader）
  ui/                   通用界面组件
src/shared/             HTTP 客户端、平台共享 schema、工具
src/styles.css          主题变量和共享样式
src/assets/fonts/       本地打包的 Outfit 标题字体（woff2 与 SIL OFL 许可证）
```

业务前端与 `internal/modules/<id>/` 一一对应。业务接口函数、查询 hooks 和缓存刷新放模块内 `queries.ts`，数据校验和推导类型放 `schema.ts`。共享 `api` 返回 `unknown`，读取字段前调用 `apiValidated` 或 schema 的 `parse`；设置类型也由 `features/settings/schema.ts` 推导。页面保留表单与交互状态；平台 shared 不存放 Task 等业务专属模型。业务之间不直接导入彼此实现。

## 模块注册和缓存

`src/modules/<id>/<id>.module.ts` 声明 pages、widgets，以及可选的 `widgetMeta`（总览卡片图标和排序）、icons、settings、adminSettings、`menu`（侧栏与移动端子导航项；目前只有投资声明，空菜单渲染为普通链接）和 `subpages`（挂在 `${route}/${path}` 下的子页面）。共用的导航类型与匹配规则在 `src/app/navigation.ts`。Registry 自动收集声明，组件按需加载。后端 `pageKey/widgetKind` 只映射到已编译的本地注册项；Shell 和总览不包含业务组件实现。外部模块不进入该注册表，页面为 `/apps/{id}/{pageName}`，由通用 iframe 容器加载 `/modules/{id}/ui/*` 与设置 `/modules/{id}/settings/*`。未知图标回退到宿主默认图标。

`settings` 声明个人业务配置，`adminSettings` 声明管理员共享业务配置，均接收 `{ enabled: boolean }`，停用时不发起业务查询。Registry 分别装配到个人设置和后台设置，弹窗由平台管理；没有对应配置组件时不显示设置按钮。管理员自己的授权与偏好仍在个人设置中。

业务 queryKey 以模块 ID 开头，Widget 使用 `[moduleId, "widget", widget.id]`。启停模块后平台取消旧查询、清除对应业务和 Widget 缓存，再刷新模块、总览与 AI 状态；业务写入后刷新实际受影响的查询。分页使用后端 nextCursor。接入示例见[业务开发指南](../doc/business-development.md)。

## 界面约定

完整的组件选型、状态、可达性与响应式要求见[前端界面规范](../doc/frontend-guidelines.md)。

- 图标使用 Lucide。标题使用 PageHeader，通用容器与交互复用共享 Card、Button、Dialog、Sheet、Tabs；按钮形式的站内跳转使用 ButtonLink。
- 配色读取 `styles.css` 的语义变量，兼容明暗主题，尊重系统及工作空间的减少动态效果设置。默认 palette `default`（宝蓝），可选 `claude`（陶橙）；两套色板仅切换颜色变量，不改变字体、圆角与控件尺寸；主题默认跟随系统。标题字体 Outfit 随构建打包，不访问外部字体 CDN。
- 桌面端使用可折叠左侧边栏（折叠状态由用户手动控制，声明子菜单的分组项仅展开或弹出菜单，点击子项跳转），移动端使用顶部精简栏（含子导航条）与底部常驻导航栏。右上角「AI」入口或 `Ctrl+J`（macOS 上是 `⌘J`）切换 AI 工作区（桌面端在右侧展开可拖动调宽、收起与全屏的非模态 IDE 分栏，主区自动适应剩余宽度；移动端为底部模态弹层）；账户菜单包含个人设置、仅管理员可见的后台设置，以及 password/oidc 模式下的退出登录；主题只在「个人设置 → 外观」切换。
- 删除确认使用共享 ConfirmDialog 与 useConfirmDelete，支持键盘操作，并按操作结果恢复焦点。
- 个人设置 `/settings` 包含外观、业务、通知推送、开放接入、账户安全；后台设置 `/admin/settings` 包含用户管理、业务管理、AI 服务、通知服务、数据与运行。后台先检查角色再挂载管理查询。两页共用左侧吸顶分类与右侧分区布局，`?tab=` 定位分类，`?tab=modules&module=<id>` 打开各自作用范围的业务弹窗。旧 `/settings?tab=ai|users|data` 只为管理员重定向后台，个人投资链接仍指向本人授权。OAuth 外部应用授权确认页挂载在 `/oauth/authorize`。
- 业务设置弹窗使用统一 Dialog 规范，支持 Escape、遮罩及关闭按钮，接入 `useReportDirty` 拦截未保存草稿关闭，并将焦点还给触发按钮。
- 通知的查看、已读、归档使用共享 Button/ButtonLink 的 ghost 紧凑规格；业务只提供 actionRoute 和 actionLabel。
- 布局断点使用 `@container workspace`，需要切换组件时用 `useNarrowWorkspace` 观察同一主区。桌面端 AI 分栏下，待办详情与窄栏文章阅读保留在主区。全屏 AI 暂停主区交互，左侧导航仍可用。
- 待办快速创建选择提醒或重复周期后须选择截止时间。提醒列表与待办详情均通过 `nextCursor` 分页，尚有下一页时待触发计数附加 `+`。
- 设置页默认保留页首，主区宽度不超过 760px 时分类变为横向滚动胶囊。
- `/investment` 只显示图表，图表通过同源消息将当前标的同步到 AI 页面位置。价格监控在 `/investment/monitor`。行情路由见[投资模块](../doc/modules/investment.md#行情来源与权限)。
- 富途与 Schwab App 配置在 `/admin/settings?tab=modules&module=investment`，本人 OAuth 在 `/settings?tab=modules&module=investment`。只读行情不能启用账户、持仓、订单或交易；总览行情卡可显示本人自选及数据源，资产快照仍按券商授权状态展示。富途代码查询使用精确美股/ETF 代码，不提供全市场模糊搜索。

## 开发与构建

推荐在仓库根目录执行 `./scripts/dev.sh`，统一启动后端和 Vite。脚本透传后端参数，自动匹配代理地址与允许的 Host；支持 `--web-port`、`--web-host` 和 `--dev-url`。React/CSS 使用热更新，投资终端的磁盘资源修改后自动刷新。Go 不监听文件，重新执行脚本才编译。启动与退出说明见 [scripts/README](../scripts/README.md#开发模式)。

在本目录执行 `npm ci`，使用 `npm run dev` 开发、`npm run lint` 检查、`npm run test:contracts` 验证真实后端响应与前端 schema、`npm run build` 执行类型检查和生产构建。产物直接写入 `internal/webui/dist/` 并检入，随后可嵌入 Go 程序。

Vite 代理和 Host 配置见[配置与运行](../doc/configuration.md)，完整检查及浏览器回归见 [scripts/README](../scripts/README.md)。
