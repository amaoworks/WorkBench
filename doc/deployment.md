# 部署与发布

Workbench 发布 Linux amd64、arm64 二进制包（随附 `ai-runtime/runtime.mjs`），以及相同架构的 Docker 镜像。两种方式运行同一个 Go 程序：前端、两种数据库方言的迁移和时区数据嵌入程序。二进制默认使用 SQLite，源码仓库和发布镜像的 Compose 默认启动 PostgreSQL 17 Alpine。未启用 AI 时原生运行无需 Node.js；启用 AI 时需主机具备 Node.js 24+。默认 Docker 镜像内置精简 Node.js 24 运行时与打包后的 `runtime.mjs`（不含 npm / `node_modules`），也保留不启用 AI 的 `runtime-core`（scratch）构建目标。Linux 主机需有 CA 根证书，镜像已包含根证书。

应用始终提供 HTTP 服务，HTTPS 由已有 Nginx、Caddy 等反向代理负责。浏览器和原生客户端访问工作台的同一 HTTPS 域名，代理转发到本机 HTTP 端口。应用使用 `WORKBENCH_PUBLIC_URL` 确定外部来源和安全 Cookie 属性；该地址不是监听地址，也不会让应用加载证书。

```bash
./workbench
```

默认访问 `http://127.0.0.1:8080`。安装包校验与服务器参数见[二进制部署](#二进制部署)。

## 选择部署方式

| 方式 | 获取程序 | HTTP 后端 | 数据位置 |
|---|---|---|---|
| 本机试用 | 解压二进制包 | `127.0.0.1:8080`，默认 local 模式 | `~/.workbench/data.db` |
| 二进制 + systemd | 解压后安装 `workbench` | `127.0.0.1:8080`，密码模式 | `/var/lib/workbench/` |
| 源码 Docker Compose | 从当前源码构建本地镜像 | 容器内 `0.0.0.0:8080`，宿主机仅发布到 `127.0.0.1:8080` | PostgreSQL 与应用各使用命名卷 |
| 发布镜像 Compose | 从 GHCR 拉取指定版本镜像 | 与源码 Compose 相同 | PostgreSQL 与应用各使用命名卷 |

Compose 的 `postgres_data` 卷保存默认数据库，`workbench_data` 卷保存应用运行文件。切换 SQLite 后，数据库和备份也保存到 `workbench_data`。

同一数据库只运行一个 Workbench 实例。SQLite 使用文件锁和 WAL，应放在本地持久化磁盘；容器挂载整个 `/data`，包含主数据库、WAL、SHM、锁文件和 `backups/`。PostgreSQL 使用独立会话的 advisory lock 限制同一数据库和 schema 的第二个实例启动；锁连接丢失后，当前实例停止数据库读写并变为未就绪，需重启。连接须保持会话绑定，不能通过事务池模式的代理连接。

投资终端的 Lightweight Charts 库随应用打包。行情、券商和 AI 联动需要访问各自服务。

## 二进制部署

在空目录下载并校验 [GitHub Releases](https://github.com/amaoworks/WorkBench/releases) 中的 Linux 包。安装其他版本时修改 `VERSION`。

```bash
set -eu
VERSION=v0.4.2
case "$(uname -m)" in
  x86_64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "需要 Linux amd64 或 arm64" >&2; exit 1 ;;
esac
BASE="https://github.com/amaoworks/WorkBench/releases/download/$VERSION"
NAME="workbench_${VERSION}_linux_${ARCH}"
curl -fLO "$BASE/$NAME.tar.gz"
curl -fLO "$BASE/SHA256SUMS"
awk -v file="$NAME.tar.gz" '$2 == file || $2 == "./" file' SHA256SUMS | sha256sum --check
tar -xzf "$NAME.tar.gz"
cd "$NAME"
./workbench -version
./workbench
```

本机试用访问 `http://127.0.0.1:8080`。服务器部署使用密码和外部访问地址，例如：

```bash
./workbench -listen 127.0.0.1:8080 -data ./data/data.db \
  -auth password -public-url https://workbench.example.com
```

随后从日志读取自动生成的初始密码，按下文配置反向代理，从 `https://workbench.example.com` 登录。首次登录必须设置新密码；新密码至少 8 个 Unicode 字符，且包含大写、小写、数字、特殊符号四类中的至少三类。

使用 YPASS 单点登录时，按 [客户端注册与环境变量](ypass.md) 配置 HTTPS 入口和认证。

### systemd 托管

压缩包中的 `deploy/workbench.service` 使用固定系统用户 `workbench`。首次安装时创建用户；已有该用户则跳过创建步骤：

```bash
sudo useradd --system --user-group --home-dir /var/lib/workbench --shell /usr/sbin/nologin workbench
sudo install -m 0755 workbench /usr/local/bin/workbench
sudo install -d -m 0750 /etc/workbench
sudo install -m 0600 deploy/workbench.env.example /etc/workbench/workbench.env
sudo install -m 0644 deploy/workbench.service /etc/systemd/system/workbench.service
```

编辑 `/etc/workbench/workbench.env`，填写实际的外部 HTTPS 地址，再启动：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now workbench
sudo systemctl status workbench
sudo journalctl -u workbench -f
```

首次启动的初始密码在 `journalctl` 中输出，登录后必须立即修改。

systemd 负责创建并赋予 `/var/lib/workbench` 正确的所有权和 0700 权限。环境文件使用 systemd `EnvironmentFile` 语法，不会执行 shell 变量展开。修改环境文件后执行 `sudo systemctl restart workbench`。

## PostgreSQL 新部署

先在 PostgreSQL 服务中创建空数据库和有权建表、建索引的账号。连接串只通过 `WORKBENCH_DATABASE_URL` 传入，不提供命令行参数。远程数据库示例启用 TLS：

```bash
mkdir -p ./data
export WORKBENCH_DB_DRIVER=postgres
export WORKBENCH_DATABASE_URL='postgresql://workbench:替换密码@db.example.com:5432/workbench?sslmode=require'
export WORKBENCH_DATA='./data/data.db'
./workbench -listen 127.0.0.1:8080
```

`WORKBENCH_DATA` 在 PostgreSQL 模式下不保存数据库，其父目录仍用于图表缓存等本地文件。持续部署时持久化该目录，并用仅运行用户可读的环境文件保存连接串。

Compose 默认创建 PostgreSQL 服务。连接外部数据库时，在 `.env` 中保留 `WORKBENCH_DB_DRIVER=postgres`，并把连接串替换为外部地址：

```dotenv
WORKBENCH_DB_DRIVER=postgres
WORKBENCH_DATABASE_URL=postgresql://workbench:替换密码@db.example.com:5432/workbench?sslmode=require
```

密码中的 `@`、`:`、`/`、`?`、`#`、`%` 等保留字符必须进行 URL 编码。内置 PostgreSQL 容器仍会启动，但应用只连接外部 DSN；不要把外部数据库端口发布到宿主机。`/data` 卷仍需保留本地运行文件。PostgreSQL 选项面向新工作空间，应用不把已有 SQLite 数据自动迁移到 PostgreSQL。

## Docker Compose 部署

仓库根目录的 `compose.yaml` 从当前源码构建 `workbench:local`，并启动 PostgreSQL 17 Alpine。PostgreSQL 不发布宿主机端口，Workbench 在数据库健康后启动。

```bash
cp .env.example .env
chmod 600 .env
docker compose up -d --build
docker compose logs workbench
```

首次启动会自动生成初始密码并写入 `workbench` 容器日志。使用该密码登录后必须立即设置新密码。后续启动沿用数据库中的凭据，不再生成新密码。

`.env.example` 默认将宿主机端口映射为 `127.0.0.1:8080`（可通过 `WORKBENCH_HOST_PORT` 修改，容器内固定监听 `8080`），并默认启用内置 PostgreSQL。`POSTGRES_PASSWORD` 为必填项且不提供默认值，启动前必须设置；Compose 自动使用变量插值生成 `WORKBENCH_DATABASE_URL` 和 `WORKBENCH_ALLOWED_HOSTS`，并固定 `WORKBENCH_DATA=/data/data.db` 与 `WORKBENCH_ALLOW_INSECURE_HTTP=true`。`.env` 已被 Git 和 Docker 构建上下文排除。

`POSTGRES_PASSWORD` 始终填写原始密码。密码包含 `@`、`:`、`/`、`?`、`#`、`%` 等 URI 保留字符时，手动覆盖 `WORKBENCH_DATABASE_URL`，仅对连接串中的密码进行 URL 编码，不再引用 `${POSTGRES_PASSWORD}`。例如，原始密码为 `p/q` 时：

```dotenv
POSTGRES_PASSWORD='p/q'
WORKBENCH_DATABASE_URL=postgresql://workbench:p%2Fq@postgres:5432/workbench?sslmode=disable
```

本机同源访问保持 `WORKBENCH_PUBLIC_URL` 和 `WORKBENCH_CORS_ALLOW_ORIGIN` 留空或注释。跨源前端调用时，后者填写以逗号分隔的完整来源白名单。通过反向代理公开时填写 `WORKBENCH_PUBLIC_URL=https://实际域名`，其 Host 会自动加入允许列表；如需额外允许其他 Host，可设置 `WORKBENCH_ALLOWED_HOSTS`。

切换 SQLite 需设置 `WORKBENCH_DB_DRIVER=sqlite` 并将 `WORKBENCH_DATABASE_URL=` 置空；`WORKBENCH_DATA=/data/data.db` 已指向持久化卷。默认 Compose 仍会启动 PostgreSQL 服务（`POSTGRES_PASSWORD` 仍须保持非空）。复用已经构建的 `workbench:local` 镜像时执行：

```bash
docker compose up -d --no-build
```

#### 富途行情

在富途控制台创建仅授予 `quote:read` 的 AppKey，上传对应公钥。Workbench 支持 Ed25519 或 RSA 私钥的 PEM 文件。原生部署设置 `WORKBENCH_FUTU_PRIVATE_KEY_FILE` 为文件路径，并授予运行用户读取权限。[富途快速开始](https://open.futunn.com/zh-cn/api/overview/getting-started)

Compose 部署将 `./secrets/futu.pem` 以只读方式挂载到 `/run/secrets/workbench/futu.pem`，取消 Compose 中对应的挂载注释。确保容器用户 `65532:65532` 可读取该文件，然后在 `.env` 设置：

```dotenv
WORKBENCH_FUTU_PRIVATE_KEY_FILE=/run/secrets/workbench/futu.pem
```

在「后台设置 → 业务管理 → 投资」保存 AppKey，点击「测试连接」，确认美股实时权限和夜盘权限后按需启用。服务端需要能出站访问 `webapi.futunn.com:443` 和 `webapi-quote.futunn.com:443`。更换私钥文件后重启 Workbench。

配置宿主机反向代理后，通过 `.env` 中的 HTTPS 地址访问。Workbench 容器以 UID/GID `65532:65532` 运行，`/data` 挂载持久化卷，`/tmp` 使用容器文件系统。日志输出到 stderr，并由 Compose 配置滚动保存。命名卷首次创建时继承镜像中 `/data` 的权限。

日常使用 `docker compose stop` 或 `docker compose down` 停止服务并保留 `workbench_data` 与 `postgres_data`。`docker compose down --volumes` 会同时删除应用运行文件和内置 PostgreSQL 数据，不用于升级或常规停机。

Compose 固定声明 `name: workbench`，更换目录解压新版发布包后仍使用同一组命名卷。如果此前在非 `workbench` 目录下使用不含 `name:` 的旧版 Compose，升级前在 `.env` 设置 `COMPOSE_PROJECT_NAME=<原目录名>` 以继续挂载旧卷。

### 使用发布镜像

从 Release 下载 `workbench_<版本>_deployment.tar.gz` 并解压，复制 `.env.example` 为 `.env`。部署包提供独立的 `compose.image.yaml`，无需源码或本地编译。编辑 `.env` 中的数据库密码与发布版本后启动：

```dotenv
WORKBENCH_IMAGE=ghcr.io/amaoworks/workbench
WORKBENCH_VERSION=v0.4.2
```

```bash
docker compose -f compose.image.yaml pull
docker compose -f compose.image.yaml up -d
docker compose -f compose.image.yaml logs workbench
```

`WORKBENCH_VERSION` 必须为已发布标签。导入 Actions 生成的 Docker 镜像包后，可把镜像名和版本改为导入时显示的本地值，再执行 `up -d --no-build`。

GHCR 公共镜像允许匿名拉取；私有镜像需要先用有读取该包权限的凭据登录 `ghcr.io`。仓库公开并不自动使新建的 GHCR 包公开，首次发布后需核对 Package 的可见性和 Actions 访问权限。[GHCR 文档](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

### 低内存部署

使用内置 PostgreSQL 的小型实例可叠加[低内存配置](../deploy/compose.low-memory.yaml)。在原部署目录执行对应命令。切换配置会重建容器并短暂中断服务，保留现有数据卷。升级时沿用相同的文件组合。

```bash
# 源码部署
docker compose -f compose.yaml -f deploy/compose.low-memory.yaml up -d --build

# 发布镜像
docker compose -f compose.image.yaml -f deploy/compose.low-memory.yaml up -d
```

该配置将 Go 运行时内存软限制设为 `192MiB`，Pi 空闲超时设为 `60s`。可在 `.env` 中覆盖这两项。PostgreSQL 使用 32 MB 共享缓冲区、2 MB 工作内存、32 MB 维护工作内存和 20 个连接上限，关闭 JIT。查询规划器使用 128 MB 缓存估计值。Workbench 仍使用最多 4 个业务连接和 1 个数据库锁连接。

原生运行或使用外部数据库时可单独设置 `GOMEMLIMIT=192MiB` 和 `WORKBENCH_AI_RUNTIME_IDLE_TIMEOUT=60s`。Go 软限制仅影响 Go 运行时管理的内存，Node.js 与数据库单独占用内存。若 GC 频繁且 CPU 占用上升，可提高软限制或移除配置。恢复默认 Compose 参数时，去掉第二个 `-f` 文件并清除对应环境变量，再执行部署命令。

### 反向代理也运行在 Docker 中

将代理与 Workbench 接入同一个专用 Docker 网络，代理的上游使用 `http://workbench:8080`。代理容器里的 `127.0.0.1` 指向它自身，不能用于访问 Workbench。

仓库提供 `deploy/compose.proxy.yaml`，删除宿主机端口映射并加入已有网络。示例网络名为 `proxy`；可通过 `WORKBENCH_PROXY_NETWORK` 指定已有网络名：

```bash
docker compose -f compose.yaml -f deploy/compose.proxy.yaml up -d --build
```

发布镜像部署改用：

```bash
docker compose -f compose.image.yaml -f deploy/compose.proxy.yaml up -d
```

先确认网络已存在且代理已加入。覆盖文件在保留默认网络的同时加入代理网络，因此 Workbench 仍可访问 `postgres`。此后更新、停止和查看日志均使用相同的两个 `-f` 参数。网络应允许 Workbench 访问外部服务，仅连接受信任的容器。覆盖文件的 `!reset` 语法需要 Docker Compose 2.24.4 或更新版本。

### 使用宿主机目录

需要直接查看 SQLite 备份文件或 PostgreSQL 模式的本地运行文件时，可将 `workbench_data:/data` 改成 `./data:/data`。启动前创建目录并设置权限：

```bash
mkdir -p data
sudo chown 65532:65532 data
sudo chmod 700 data
```

迁入已有 SQLite 工作空间时，先停止旧进程，复制完整目录，再让其中的数据库、运行文件和备份归属 UID/GID `65532:65532`。原生二进制和 Docker 使用同一 SQLite 格式，但不可同时打开同一工作空间。PostgreSQL 部署的数据库备份与搬迁由数据库服务管理，本地目录仍需单独搬运。Rootless Docker 或用户命名空间映射环境需使用实际映射到宿主机的 UID/GID。

## 反向代理

代理保留浏览器的原始 Host，转发全部路径，包括 `/api`、`/.well-known`、`/mcp`、`/oauth/*`、`/investment/terminal` 和 WebSocket。支持根路径部署，不能配置成 `/workbench/` 子路径。

`WORKBENCH_PUBLIC_URL` 的 Host（包括非标准端口）自动加入允许列表。应用不根据 `Forwarded` 或 `X-Forwarded-*` 判断安全来源，也不读取这些头来改变 Cookie 属性；无需配置可信代理 CIDR。后端的访问隔离由 loopback 监听、Compose 端口映射或专用容器网络保证，不应把 HTTP 后端直接发布到公网。

- **Nginx**：参考 `deploy/nginx.conf.example`，替换域名、证书路径和后端端口。示例使用 Nginx 1.25.1+ 的 `http2 on;`，需要构建时启用 `ngx_http_v2_module`；旧版本使用 `listen 443 ssl http2;` 并删除 `http2 on;`。示例保留 Host，配置 WebSocket Upgrade，关闭 SSE 响应缓冲，代理读写超时均为 3600 秒。请求体上限设置为 `8m`，与投资偏好接口的 8 MiB 上限对齐，兼容旧终端的布局保存请求。`map` 应放在 `http` 上下文。先执行 `nginx -t`，通过后重新加载配置。[HTTP/2 配置](https://nginx.org/en/docs/http/ngx_http_v2_module.html)、[WebSocket 代理说明](https://nginx.org/en/docs/http/websocket.html)
- **Caddy**：参考 `deploy/Caddyfile.example`。宿主机 Caddy 代理到 `127.0.0.1:8080`；容器 Caddy 代理到 `workbench:8080`。域名与 DNS、80/443 入口配置正确时，由 Caddy 管理外部 HTTPS。[reverse_proxy 说明](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

### 移动端入口

原生客户端复用 `WORKBENCH_PUBLIC_URL` 的 HTTPS origin，不配置独立 API 域名或 `/workbench/` 子路径。代理需要：

- 转发 `Authorization`、`Content-Type`、`X-Request-ID` 和原始 Host，不把 Bearer 写入访问日志。对 `/api/auth/browser-session` 禁止记录查询字符串，避免一次性 ticket 进入代理访问日志；Nginx 日志格式使用 `$uri`，不使用含查询的 `$request` 或 `$request_uri`，也可对该 location 关闭访问日志。
- 保留 `/api/auth/token`、`/api/auth/token/refresh`、`/api/mobile/*`、业务 API 与 `/oauth/schwab`。
- 支持 WebSocket Upgrade，关闭 SSE 响应缓冲，并为长连接设置足够的读写超时。
- 允许 Workbench 主动访问 APNs、FCM、Schwab 及已配置的业务上游；APNs/FCM 服务端凭据见[配置与运行](configuration.md)。

设备登录和刷新请求不携带 Cookie 或 Authorization；后续请求携带 Bearer。SSE 和 WebSocket 的 Authorization 在初始握手中传递，令牌不能放入查询参数。移动网络切换导致连接重建后，客户端重新查询通知列表并恢复行情订阅，不能依赖代理补发连接状态。

图表终端按网页 Cookie 会话设计。原生客户端先用 Bearer 调用 `/api/auth/browser-grant`，再在同域 WebView 中打开返回的 60 秒一次性 `urlPath`；消费成功后固定跳转终端。代理必须完整转发该路径和 `Set-Cookie`，但不能记录 ticket 查询值。access token 和 refresh token 不进入 URL。移动网络层、凭据保存和 Schwab 系统浏览器流程见[移动端接入](mobile.md)。

Schwab 的回调地址填写 `https://实际域名/oauth/schwab`，与 Developer Portal 登记完全一致；从同一个 HTTPS 入口开始授权。回调流程及排查见[配置与运行](configuration.md)。

应用把 Schwab 连接失败返回为 JSON 格式的 502。浏览器收到代理生成的 HTML 502 时，检查代理到工作台的连接、工作台日志和实际加载的代理配置。

## 健康检查和运行信息

`GET /health/live` 表示 HTTP 服务响应，`GET /health/ready` 检查数据库。健康路由无需登录，但仍受 Host 校验保护。

容器内置探针会读取当前环境配置，直接请求 HTTP 后端并携带正确的 Host，不依赖 shell 或 curl，也不重新打开数据库：

```bash
docker compose exec -T workbench /workbench -healthcheck
docker compose exec -T workbench /workbench -version
```

发布镜像部署在上述命令的 `compose` 后加 `-f compose.image.yaml`。

二进制也支持 `-healthcheck`，需使用与服务一致的监听地址、外部 URL 或允许 Host。成功退出码为 0，失败为非 0。此探针验证应用及数据库；外部证书、DNS、代理可用性需从实际 HTTPS 入口检查。

## 升级、备份与恢复

1. SQLite 在「后台设置 → 数据与运行」创建全库在线备份，并把备份保存到工作空间以外的位置。PostgreSQL 使用数据库服务备份或 `pg_dump`，应用不内置该工具。备份包含业务数据和凭据，应限制读取权限。
2. 停止服务。二进制部署更换可执行文件；源码 Compose 更新源码后执行 `docker compose up -d --build`；发布镜像 Compose 修改 `.env` 的版本后使用 `compose.image.yaml` 执行 `pull` 和 `up -d`。保留原数据卷及 Compose 项目名（旧版在非 `workbench` 目录启动时须在 `.env` 保留 `COMPOSE_PROJECT_NAME=<原目录名>`）。
3. 检查版本、健康状态和日志，登录确认数据。首次启动会执行所需数据库迁移。

SQLite 命名卷中的备份可复制到宿主机，例如将返回的文件名代入：

```bash
docker compose cp workbench:/data/backups/备份文件名.db ./workbench-backup.db
```

发布镜像部署同样在 `compose` 后加 `-f compose.image.yaml`。

回退前先停止服务并保留当前完整工作空间。旧版本未必兼容升级后的数据库。SQLite 必要时将升级前备份复制到新的数据目录，使用该目录和原版本启动；不要把旧 WAL 与恢复的数据库混用，也不要向运行中的数据库覆盖文件。PostgreSQL 使用数据库服务的恢复流程。详细恢复语义见[配置与运行](configuration.md#备份和恢复)。

## 从源码构建

```bash
./scripts/build.sh
./workbench -version
docker compose up -d --build
```

根 Compose 固定使用本地镜像名 `workbench:local`，`up -d --build` 会从当前源码构建应用。镜像已存在时使用 `docker compose up -d --no-build`。

`scripts/build.sh` 执行 `npm ci`、前端生产构建和 `scripts/compile.sh`。`compile.sh` 强制 `CGO_ENABLED=0`，支持 `GO_BIN`、`GOOS`、`GOARCH`、`OUTPUT`、`VERSION`、`COMMIT`、`BUILD_DATE`；直接调用前应构建最新前端。

Dockerfile 从源码多阶段构建，忽略本地 `internal/webui/dist` 并重新生成前端。Go 版本默认为 `go.mod` 当前版本，Actions 也从该文件读取；升级 Go 时同步 Dockerfile 默认值。多架构通过 Go 交叉编译构建，编译阶段无需 QEMU。最终为 scratch 镜像，仅包含程序、根证书及运行目录。

本地生成发布包：

```bash
VERSION=v0.4.2 ./scripts/release.sh
```

产物位于 `dist/release/v0.4.2/`，包括两个 Linux 压缩包、发布镜像部署文件包和 `SHA256SUMS`。部署文件包使用 `compose.image.yaml`，不包含需要源码构建的根 `compose.yaml`。本地打包需要 Go、Node.js/npm、tar 及 sha256sum；Go、前端依赖和 sqlc 要求见[配置与运行](configuration.md)。

## GitHub Actions 编译与发布

| 工作流 | 触发 | 结果 |
|---|---|---|
| CI and Build（`.github/workflows/ci.yml`） | PR、`main` 推送、`workflow_dispatch` | PR 只检查并验证镜像。`main` 与手动分支构建上传保留 14 天的 Artifacts |
| Release（`.github/workflows/release.yml`） | 推送 `v*` 标签 | 标签提交必须已在 `origin/main`。发布 GitHub Release 与 GHCR 镜像 |

1. `scripts/check-workflows.sh` 执行 actionlint 和 ShellCheck；缺少 ShellCheck 会失败。
2. `check` 挂载 PostgreSQL 17 并设置 `WORKBENCH_TEST_POSTGRES_URL`，覆盖 sqlc 漂移、Go 测试、前端 lint、契约、投资 JS、生产构建和部署并发。
3. amd64 与 arm64 分别构建镜像，并用 SQLite 与 `--database postgres` 两套 Compose 验证生命周期、登录、备份和数据保留。
4. `scripts/export-build.sh` 从已验证镜像导出二进制和部署包。分支版本为 `v0.0.0-dev.<运行序号>-<短提交号>`。产物为 `workbench-linux-amd64-<提交号>` 与 `workbench-linux-arm64-<提交号>`。
5. 下载后执行 `sha256sum --check SHA256SUMS`。`*_docker.tar.gz` 用 `docker load` 导入，镜像名为 `workbench:sha-<完整提交号>-<架构>`。在 `.env` 设置 `WORKBENCH_IMAGE=workbench` 与对应 `WORKBENCH_VERSION`，用 `compose.image.yaml` 启动。普通构建不推送 GHCR，也不创建正式 Release。
6. 正式发布接受 `vMAJOR.MINOR.PATCH` 及预发布后缀（如 `v0.4.2-rc.1`），不用带 `+` 的构建元数据。先在 `dev` 更新 `web/package.json`、锁文件及 `doc/releases/<版本>.md` 并提交。通过基准检查后快进合入 `main`，再推送标签。

```bash
git switch dev
git pull --ff-only origin dev
./scripts/test.sh
git push origin dev
git switch main
git pull --ff-only origin main
git merge --ff-only dev
git push origin main
VERSION="v$(node -p "require('./web/package.json').version")"
git tag -a "$VERSION" -m "Release $VERSION"
git push origin "$VERSION"
```

7. **Require commit on main** 用 `git merge-base --is-ancestor` 检查。未合入 `main` 时，后续检查、打包、GHCR 和 GitHub Release 不执行。通过后复用同一次运行的产物，把已验证的单架构镜像推到 GHCR 并合成多架构清单。Release 说明包含提交号、镜像摘要和对应的版本文档。
8. 镜像标签含版本原文、`sha-<完整提交号>`，以及 `sha-<提交号>-amd64/arm64`。同一并发组串行排队，最多保留 100 个等待运行。只有最高稳定版更新 `latest`；预发布和补发旧稳定版不移动 `latest`。不要移动已发布标签。
9. `GITHUB_TOKEN`：镜像任务 `packages: write`，Release 任务 `contents: write` 与 `packages: write`。推送镜像和创建 Release 不是同一事务。Fork 的镜像名取仓库小写路径，`.env` 的 `WORKBENCH_IMAGE` 需对应修改。

## 日志与排障

日志等级表和字段见[运行日志](configuration.md#运行日志)。页面保存的等级立即生效，并优先于启动参数。
