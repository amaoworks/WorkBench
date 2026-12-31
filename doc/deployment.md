# 部署指南

从 [GitHub Releases](https://github.com/amaoworks/WorkBench/releases) 下载对应压缩包和 `SHA256SUMS`，校验后解压。已有工作空间先看[升级、备份与恢复](#升级备份与恢复)。构建和发布流程见[发布指南](release.md)。

| 部署方式 | 所需文件 | 数据位置 |
|---|---|---|
| [内置 PostgreSQL 17](#内置-postgresql) | 部署包中的 `compose.yaml` 和 `compose.app.yaml` | `postgres_data`、`workbench_data` |
| [SQLite 或外部 PostgreSQL](#独立应用) | 部署包中的 `compose.app.yaml` | `workbench_data`，外部数据库另行备份 |
| [Linux 二进制](#二进制部署) | amd64 或 arm64 压缩包 | 默认 `~/.workbench/data.db` |
| [systemd](#systemd-托管) | Linux 包中的程序和服务模板 | `/var/lib/workbench/` |

默认访问 [本机工作台](http://127.0.0.1:8080)。公网访问请配置 [HTTPS 反向代理](#反向代理)。同一数据库只运行一个 Workbench 实例。

## Docker Compose 部署

在空目录下载并校验部署包。安装其他版本时修改 `VERSION`。包内 `.env.example` 已指定同版本镜像。

```bash
set -eu
VERSION=v0.6.0
BASE="https://github.com/amaoworks/WorkBench/releases/download/$VERSION"
FILE="workbench_${VERSION}_deployment.tar.gz"
curl -fLO "$BASE/$FILE"
curl -fLO "$BASE/SHA256SUMS"
awk -v file="$FILE" '$2 == file || $2 == "./" file' SHA256SUMS | sha256sum --check
tar -xzf "$FILE"
```

以下两种数据库方式任选一种。

### 内置 PostgreSQL

首次安装在没有 `.env` 的目录执行。命令生成数据库密码并保存到 `.env`。

```bash
set -eu
umask 077
test ! -e .env
PASSWORD=$(openssl rand -hex 24)
sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$PASSWORD/" .env.example > .env
docker compose up -d
docker compose logs workbench
```

`compose.yaml` 通过 `extends` 复用 `compose.app.yaml`。PostgreSQL 健康后启动 Workbench，数据库端口仅在容器网络内开放。

- 手动配置时复制 `.env.example` 为 `.env`，设置权限 `0600` 并填写 `POSTGRES_PASSWORD`。`POSTGRES_USER` 和 `POSTGRES_DB` 默认均为 `workbench`。
- 已有数据库沿用原密码。修改 `.env` 不会重设数据库密码。
- 密码含 URI 保留字符时，在 `POSTGRES_PASSWORD` 中保留原值，另设含编码密码的连接串。例如原密码 `p/q` 对应以下配置。

```dotenv
POSTGRES_PASSWORD='p/q'
WORKBENCH_DATABASE_URL=postgresql://workbench:p%2Fq@postgres:5432/workbench?sslmode=disable
```

### 独立应用

`compose.app.yaml` 只启动 Workbench，无需 `POSTGRES_PASSWORD`。首次安装复制 `.env.example` 为 `.env`，设为 `0600`，启用其中的 `COMPOSE_FILE=compose.app.yaml`。

**SQLite** 默认将数据库写入 `/data/data.db`。复用旧配置时设 `WORKBENCH_DB_DRIVER=sqlite` 并清空 `WORKBENCH_DATABASE_URL`。

**外部 PostgreSQL** 按[数据库要求](#postgresql-新部署)建库，在 `.env` 中设置以下两项。

```dotenv
WORKBENCH_DB_DRIVER=postgres
WORKBENCH_DATABASE_URL=postgresql://workbench:替换密码@db.example.com:5432/workbench?sslmode=require
```

两种配置都执行以下命令。未设置 `COMPOSE_FILE` 时，`docker compose` 使用 `compose.yaml` 并要求 `POSTGRES_PASSWORD`。

```bash
docker compose up -d
docker compose logs workbench
```

### 组合配置

`.env` 中的 `COMPOSE_FILE` 固定本目录使用的 Compose 文件，多个文件以冒号分隔并按顺序合并，后续命令无需 `-f`。

| 场景 | `COMPOSE_FILE` |
|---|---|
| 内置 PostgreSQL | 不设置 |
| SQLite 或外部 PostgreSQL | `compose.app.yaml` |
| [低内存](#低内存部署) | `compose.yaml:deploy/compose.low-memory.yaml` |
| [代理容器](#反向代理也运行在-docker-中) | `compose.yaml:deploy/compose.proxy.yaml` |
| [源码构建](#从源码构建) | `compose.yaml:deploy/compose.build.yaml` |
| [自定义挂载](#自定义挂载) | 在末尾追加 `:compose.override.yaml` |

未设置 `COMPOSE_FILE` 时，Compose 自动加载存在的 `compose.override.yaml`；设置后需显式列出。

### 访问与存储

首次用 `admin` 和日志中的初始密码登录，按提示修改密码。以后沿用数据库中的凭据。

| 配置 | 默认行为 |
|---|---|
| `WORKBENCH_IMAGE`、`WORKBENCH_VERSION` | 使用 `ghcr.io/amaoworks/workbench` 和指定标签。私有镜像先执行 `docker login ghcr.io` |
| `WORKBENCH_HOST_PORT` | 宿主机 `127.0.0.1:8080`，容器内监听 `0.0.0.0:8080` |
| `WORKBENCH_PUBLIC_URL` | 同源本机访问留空。反代时填写完整 HTTPS 来源 |
| `workbench_data` | 挂载到 `/data`，保存运行文件、SQLite 数据库及其备份 |
| `postgres_data` | 仅内置 PostgreSQL 使用，挂载到 `/var/lib/postgresql/data` |

Compose 允许容器内 HTTP。切勿将后端 HTTP 直接暴露到公网。更多参数见[配置与运行](configuration.md#启动参数和环境变量)。

### 导入本地镜像

仅下载 Actions 构建产物时需要此步骤。解压单个架构的构建产物，在该目录执行以下命令，再解压配套部署包。

```bash
sha256sum --check SHA256SUMS
docker load --input workbench_*_linux_*_docker.tar.gz
```

### 低内存部署

内置 PostgreSQL 可叠加[低内存配置](../deploy/compose.low-memory.yaml)。在 `.env` 设置以下组合后执行 `docker compose up -d`。切换配置会重建容器，保留数据卷。

```dotenv
COMPOSE_FILE=compose.yaml:deploy/compose.low-memory.yaml
```

该配置限制 PostgreSQL 连接数为 20，共享缓冲区为 32 MB，关闭 JIT。Go 软限制 `GOMEMLIMIT=192MiB` 和 AI 空闲超时 `WORKBENCH_AI_RUNTIME_IDLE_TIMEOUT=60s` 可在 `.env` 覆盖。独立应用直接设置这两项。Go 软限制不包含 Node.js 和数据库内存。

### 反向代理也运行在 Docker 中

将代理加入已有的专用网络，默认名为 `proxy`，可用 `WORKBENCH_PROXY_NETWORK` 指定。上游设为 `http://workbench:8080`。在 `.env` 设置以下组合后执行 `docker compose up -d`。独立应用将首项换成 `compose.app.yaml`。

```dotenv
COMPOSE_FILE=compose.yaml:deploy/compose.proxy.yaml
```

该覆盖文件保留默认网络、加入代理网络并移除宿主机端口。`!reset` 需 Docker Compose 2.24.4 或更高版本。

### 自定义挂载

宿主机目录和凭据文件写入 `compose.override.yaml`，只保留需要的行。部署包不含该文件，升级解压不会覆盖。设置了 `COMPOSE_FILE` 时将其追加到末尾，如 `COMPOSE_FILE=compose.app.yaml:compose.override.yaml`。

```yaml
services:
  workbench:
    volumes:
      - ./data:/data
      - ./secrets/futu.pem:/run/secrets/workbench/futu.pem:ro
      - ./secrets/AuthKey.p8:/run/secrets/workbench/apns.p8:ro
      - ./secrets/fcm-service-account.json:/run/secrets/workbench/fcm-service-account.json:ro
```

`./data:/data` 替换默认的 `workbench_data` 数据卷。容器以 `65532:65532` 运行，首次启动前设置目录权限。Rootless Docker 按实际 UID/GID 映射调整。

```bash
mkdir -p data
sudo chown 65532:65532 data
sudo chmod 700 data
```

SQLite 使用文件锁和 WAL，数据目录放在本地持久化磁盘。迁移前停止旧进程，复制完整目录并确认容器用户可读写。

### 富途行情

创建仅含 `quote:read` 权限的 AppKey，上传公钥。将 Ed25519 或 RSA 私钥存为 `./secrets/futu.pem`，授予容器用户读取权限。在 [`compose.override.yaml`](#自定义挂载) 添加对应只读挂载，在 `.env` 设置以下路径。

```dotenv
WORKBENCH_FUTU_PRIVATE_KEY_FILE=/run/secrets/workbench/futu.pem
```

原生部署直接填写私钥路径。更换私钥后重启。在「后台设置 → 业务管理 → 投资」保存 AppKey 并测试连接。放行 `webapi.futunn.com:443` 和 `webapi-quote.futunn.com:443`。详见[富途快速开始](https://open.futunn.com/zh-cn/api/overview/getting-started)。

## 二进制部署

在空目录下载并校验 [GitHub Releases](https://github.com/amaoworks/WorkBench/releases) 中的 Linux 包。安装其他版本时修改 `VERSION`。

```bash
set -eu
VERSION=v0.6.0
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
```

本机试用执行 `./workbench`，默认使用 SQLite 和 `local` 模式。Linux 主机需有 CA 根证书。启用 AI 需 Node.js 24+ 和压缩包内的 `ai-runtime/runtime.mjs`。默认 Docker 镜像已包含两者。

服务器使用密码登录，先将示例域名换成实际域名。

```bash
./workbench -listen 127.0.0.1:8080 -data ./data/data.db \
  -auth password -public-url https://workbench.example.com
```

从日志读取初始密码，配置反代后用 `admin` 登录并改密。单点登录见 [YPASS](ypass.md)。

### systemd 托管

首次安装时执行以下命令。已有 `workbench` 用户时跳过第一行。

```bash
sudo useradd --system --user-group --home-dir /var/lib/workbench --shell /usr/sbin/nologin workbench
sudo install -m 0755 workbench /usr/local/bin/workbench
sudo install -d -m 0750 /etc/workbench
sudo install -m 0600 deploy/workbench.env.example /etc/workbench/workbench.env
sudo install -m 0644 deploy/workbench.service /etc/systemd/system/workbench.service
```

在 `/etc/workbench/workbench.env` 设置 `WORKBENCH_PUBLIC_URL`。启用 AI 时，确认服务用户能执行 `node`，安装运行文件并设置 `WORKBENCH_AI_RUNTIME=/usr/local/lib/workbench/runtime.mjs`。

```bash
sudo install -Dm 0644 ai-runtime/runtime.mjs /usr/local/lib/workbench/runtime.mjs
```

启动服务并查看初始密码。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now workbench
sudo journalctl -u workbench -f
```

systemd 创建权限为 `0700` 的 `/var/lib/workbench`。环境文件不展开 shell 变量。修改后执行 `sudo systemctl restart workbench`。

## PostgreSQL 新部署

先创建空数据库，授予账号建表和建索引权限。连接串密码中的 URI 保留字符需 URL 编码。原生部署示例使用 TLS。

```bash
mkdir -p ./data
export WORKBENCH_DB_DRIVER=postgres
export WORKBENCH_DATABASE_URL='postgresql://workbench:替换密码@db.example.com:5432/workbench?sslmode=require'
export WORKBENCH_DATA='./data/data.db'
./workbench -listen 127.0.0.1:8080
```

连接串通过环境变量传入。保留 `WORKBENCH_DATA` 的父目录以保存图表缓存等文件。应用不会自动迁移 SQLite 数据。

PostgreSQL 用独立会话持有 advisory lock。连接必须绑定会话，不能使用事务池代理。锁连接丢失后实例停止数据库读写，恢复连接后需重启。

## 反向代理

1. 将 `WORKBENCH_PUBLIC_URL` 设为外部 HTTPS 来源，如 `https://workbench.example.com`。仅支持根路径。
2. 将所有路径转发到 `http://127.0.0.1:8080` 或[容器上游](#反向代理也运行在-docker-中)。保留原始 Host，启用 WebSocket Upgrade，关闭 SSE 响应缓冲。
3. 通过外部 HTTPS 地址验证登录。应用自动允许该地址的 Host，依据配置确定 Cookie 安全属性，忽略 `Forwarded` 和 `X-Forwarded-*` 对来源的声明。

| 代理 | 配置 |
|---|---|
| [Nginx](../deploy/nginx.conf.example) | 替换域名、证书和上游。模板使用 1.25.1+ 的 `http2 on;`，`map` 放在 `http` 中。请求体上限 8 MiB，读写超时 3600 秒。执行 `nginx -t` 后重载 |
| [Caddy](../deploy/Caddyfile.example) | 替换域名和上游，确认 DNS 和 80/443 端口可用，由 Caddy 管理证书 |

### 移动端入口

- 使用同一 HTTPS 域名。转发 `Authorization`、`Content-Type`、`X-Request-ID`、`Set-Cookie` 和 WebSocket 握手。
- 日志中隐藏 Bearer 令牌和 `/api/auth/browser-session` 的查询串。Nginx 使用 `$uri`，避免记录一次性 ticket。
- Schwab 回调地址为 `https://实际域名/oauth/schwab`，须与 Developer Portal 一致。允许服务端访问 Schwab、APNs、FCM 等上游。

设备认证和 WebView 换票见[移动端接入](mobile.md)，推送凭据见[配置与运行](configuration.md)。

## 健康检查和运行信息

`GET /health/live` 检查 HTTP 服务，`GET /health/ready` 同时检查数据库。两者免登录，仍校验 Host。

```bash
docker compose exec -T workbench /workbench -healthcheck
docker compose exec -T workbench /workbench -version
docker compose logs --tail 100 workbench
```

原生运行使用相同环境执行 `./workbench -healthcheck`，成功退出码为 0。外部 DNS、证书和代理需另行验证。日志等级和字段见[运行日志](configuration.md#运行日志)。

## 升级、备份与恢复

1. 备份数据库和本地文件。SQLite 在「后台设置 → 数据与运行」创建在线备份，复制到工作空间外。PostgreSQL 使用 `pg_dump` 或数据库服务备份。备份含凭据，限制读取权限。
2. 用原配置停止服务。Compose 执行 `down`，保留 `.env`、密钥和数据卷。**不要执行 `down --volumes`**。
3. 按下表升级。沿用原项目名和文件组合。默认项目名为 `workbench`，旧版使用自定义项目名时保留 `COMPOSE_PROJECT_NAME`。
4. 启动时自动执行数据库迁移。检查版本、健康状态和登录后的数据。

| 原部署 | 升级操作 |
|---|---|
| Compose | 在原目录解压新版部署包，更新 `.env` 的 `WORKBENCH_VERSION`，执行 `docker compose pull` 和 `docker compose up -d` |
| 源码构建 | 更新仓库，按[源码构建](#从源码构建)重建 |
| 二进制 | 替换 `workbench` 和配套 AI 运行文件，保留环境文件并重启 |

旧版 `compose.image.yaml` 或直接修改过 Compose 文件的部署，先按[组合配置](#组合配置)设置 `COMPOSE_FILE`，把自定义挂载移到 `compose.override.yaml`。`compose.app.yaml` 默认使用 SQLite；原先连接外部 PostgreSQL 的部署须保留 `WORKBENCH_DATABASE_URL` 并显式设置 `WORKBENCH_DB_DRIVER=postgres`，否则会启动一个空的 SQLite 工作空间。

导出 SQLite 备份时，将示例文件名替换为页面返回值。

```bash
docker compose cp workbench:/data/backups/备份文件名.db ./workbench-backup.db
```

回退前停机并保留完整工作空间。旧程序可能无法读取新数据库。必要时在新目录恢复升级前备份，避免混用旧 WAL。详见[备份和恢复](configuration.md#备份和恢复)。

## 从源码构建

在仓库根目录执行。原生构建需要 Go 1.27.1、Node.js 24+ 和 npm 11+。

```bash
./scripts/build.sh
./workbench -version
```

从仓库源码构建容器时，按所选数据库准备 `.env`，在 `COMPOSE_FILE` 中追加 `deploy/compose.build.yaml`。下例使用内置 PostgreSQL。独立应用将首项换成 `compose.app.yaml`。可继续追加低内存或代理覆盖文件。

```dotenv
COMPOSE_FILE=compose.yaml:deploy/compose.build.yaml
```

```bash
docker compose up -d --build
```

本地构建使用 `workbench:local`。Compose 在合并文件前会校验 `WORKBENCH_VERSION`，保留示例中的版本即可。旧源码部署的 `.env` 如缺少此项可填写 `WORKBENCH_VERSION=local`。复用已构建的本地镜像时，把 `--build` 换为 `--no-build`。
