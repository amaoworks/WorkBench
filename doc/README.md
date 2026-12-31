# 项目文档

| 文档 | 内容 |
|---|---|
| [架构与目录](architecture.md) | 三层职责、模块归属、依赖方向、启动与运行流程 |
| [业务开发指南](business-development.md) | 模块结构、后端装配、前端注册、能力接入与验证 |
| [接口与契约](contracts.md) | Module、事件、调度、AI、通知、Widget 和 HTTP 入口 |
| [数据设计](data-model.md) | 表归属、迁移、事务、生成查询、备份与维护 |
| [v0.6.0 更新说明](releases/v0.6.0.md) | Compose 部署重构、升级提醒与发布改进 |
| [部署指南](deployment.md) | Compose、二进制、systemd、反向代理、备份和升级 |
| [发布指南](release.md) | 本地打包、CI 产物、GHCR 和 GitHub Release |
| [配置与运行](configuration.md) | 构建、启动参数、设置、开发服务、备份恢复 |
| [安全边界](security.md) | 鉴权模式、请求保护、凭据与外部服务处理 |
| [用户与权限](multi-user.md) | 管理员、个人数据隔离、券商连接和单用户升级 |
| [文案与文档规范](copywriting-guidelines.md) | 界面文案与技术文档编写规范 |
| [前端界面规范](frontend-guidelines.md) | 侧边栏与底栏导航、通用组件、页面状态、控件、主题、可达性与响应式约定 |
| [Todo](modules/todo.md) | 待办、独立与关联提醒、原生周期、完成记录、AI Tool 和代码入口 |
| [Investment](modules/investment.md) | Schwab / 富途行情、个人持仓与订单、Lightweight Charts 终端与 Schwab 监控规则 |
| [投资终端优化清单](modules/investment-terminal-optimization.md) | Lightweight Charts 终端与 TradingView 体验差距分析及分阶段优化项 |
| [资讯](modules/news.md) | RSS/Atom、关注规则、翻译摘要、定时简报和推送 |
| [外部通知](notifications.md) | 监控规则、资讯简报及第三方推送中继的外部投递配置、测试与重试策略 |
| [开放 API 与 MCP](open-api.md) | `/api/v1/*`、PAT、统一推送网关、Webhook、Streamable HTTP MCP 与 OAuth 2.1 |
| [移动端接入](mobile.md) | Bearer 登录、待办、通知、推送与 Schwab 授权 |
| [移动端 OpenAPI](mobile.openapi.yaml) | 原生客户端使用的 HTTP 契约 |
| [AI 协作指南](../AGENTS.md) | 面向 AI 助手的架构红线、命令速查与开发工作流 |

## 历史归档

- [外部业务模块第一阶段历史记录](archive/external-modules-phase-1.md)（**已废弃归档**）：网址动态接入已取消；现行方式仅为进程内模块（`internal/modules/<id>/`、`web/src/modules/<id>/`），示例见 [`examples/external-module`](../examples/external-module)。已有外部模块记录的兼容管理接口见[接口与契约](contracts.md)。
