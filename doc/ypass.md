# YPASS 单点登录

## 注册应用

在 YPAGE 中创建或编辑 Workbench 项目，绑定 OIDC 客户端。

| 配置 | 示例 |
|---|---|
| 项目地址 | `https://workbench.example.com` |
| 登录回调 | `https://workbench.example.com/api/auth/oidc/callback` |
| 登出后跳转地址 | `https://workbench.example.com/signed-out` |
| 客户端认证方式 | `client_secret_post` |
| 允许访问的用户组 | `workbench-admin`、`workbench-user` |

把 Workbench 管理员加入 `workbench-admin`。YPASS 初始化管理员也需要属于该组才能管理 Workbench。普通用户由 YPAGE 的应用访问设置授权。开启「跳过授权确认」后，已登录 YPASS 的用户从 YPAGE 打开 Workbench 会直接进入工作台。

## 配置 Workbench

为 OIDC 部署创建新的工作空间。原生运行指定新的 SQLite 文件，Compose 使用新的 PostgreSQL 数据库。将以下变量写入部署环境，替换为实际 HTTPS 地址和客户端凭据。Compose 从 `.env` 读取这些变量。

```dotenv
WORKBENCH_AUTH=oidc
WORKBENCH_PUBLIC_URL=https://workbench.example.com
WORKBENCH_OIDC_ISSUER=https://pass.example.com
WORKBENCH_OIDC_CLIENT_ID=app_替换为客户端ID
WORKBENCH_OIDC_CLIENT_SECRET=替换为客户端密钥
WORKBENCH_OIDC_ADMIN_GROUP=workbench-admin
WORKBENCH_OIDC_TOKEN_AUTH_METHOD=client_secret_post
```

`WORKBENCH_OIDC_ISSUER` 使用 YPASS 注册页显示的 Issuer。若客户端选择 `client_secret_basic`，同步更改 `WORKBENCH_OIDC_TOKEN_AUTH_METHOD`。启动时 Workbench 从 Issuer 读取 Discovery，并要求全部认证端点使用同一 HTTPS origin。反向代理保留 Workbench 的 Host，访问日志省略查询参数。可使用仓库提供的 [Nginx 模板](../deploy/nginx.conf.example)。

systemd 部署时，修改 [/etc/workbench/workbench.env](../deploy/workbench.env.example) 中已有的 `WORKBENCH_AUTH`，再填写 OIDC 参数。YPAGE 提供的 `OIDC_ISSUER`、`OIDC_CLIENT_ID` 和 `OIDC_CLIENT_SECRET` 在 Workbench 中均需加上 `WORKBENCH_` 前缀。

## 接入验证

1. 用已加入管理员组的账号打开 Workbench，确认可以进入管理设置。
2. 在另一个浏览器会话中用普通账号登录，确认无法访问管理设置，且个人数据相互隔离。
3. 在 YPAGE 撤销测试账号的应用访问权限，等待 5 分钟后刷新工作台，确认受保护接口拒绝访问。

OIDC 仅用于网页登录。原生设备登录需要 `password` 模式。已有本地账号不会按同名 YPASS 账号自动绑定，切换前请保留原数据库和配置。

## 账号与会话

首次登录时自动建立 Workbench 用户，身份由 Issuer 和 `sub` 标识。重建同名 YPASS 账号会得到新的工作空间身份。账号、密码和角色由 YPASS 管理。Workbench 管理员可禁用本地用户、分配通知目标。用户可在个人设置注销已登录的 Workbench 会话。

Workbench 在每个会话距上次验证满 5 分钟后的下一次认证请求中，通过 UserInfo 复核应用访问权限和管理员组。复核失败会撤销该网页会话。持续连接在复核到期且尚未获得更新时关闭。网页会话至多持续到 YPASS 令牌过期，YPASS v0.2.4 的令牌有效期为 1 小时。再次登录可以复用 YPASS 会话。

「退出登录」先关闭当前 Workbench 网页会话，再打开 YPASS 的退出确认页。「全部注销」撤销本人所有 Workbench 会话。YPASS 退出只结束当前浏览器的单点登录会话，其他应用各自管理已建立的会话。

参考 [YPASS 接入指南](https://github.com/amaoworks/YPAGE/blob/main/docs/oidc-integration-guide.md)。
