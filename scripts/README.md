# 构建和验证脚本

## 开发模式

需要项目要求的 Go、Node.js 和 npm。首次执行 `npm ci --prefix web && npm ci --prefix ai-runtime` 安装依赖，之后从仓库根目录运行：

```bash
./scripts/dev.sh -auth password \
  -listen 127.0.0.1:9091 \
  -allowed-host w.vm2.de5.net \
  -public-url https://w.vm2.de5.net \
  --web-port 9090
```

首次使用密码模式时，沿用 `WORKBENCH_PASSWORD` 设置初始密码。`-data`、`-public-url`、`-log-level`、重复的 `-allowed-host` 等后端参数原样支持，对应环境变量也继续生效；命令行优先于环境变量。命令行 `-data`、Shell 环境和 `--config` 文件都未设置数据路径时，开发脚本使用仓库内的 `.workbench/dev/data.db`（按仓库根目录解析，目录不存在时自动创建，已被 Git 忽略），不与原生默认的 `~/.workbench/data.db` 共用工作空间；启动日志和 `--print-config` 会标明 `from dev default`。沿用原工作空间时显式传 `-data ~/.workbench/data.db`。

脚本每次启动编译一次 Go，然后运行后端和 Vite。上例反代目标为 `http://127.0.0.1:9090`，浏览器访问 `https://w.vm2.de5.net`。直接本机调试时可使用 `./scripts/dev.sh -auth password`，前端默认地址为 `http://127.0.0.1:5173`。访问后端端口仍会得到内嵌的生产页面。开发代理要求 `-listen` 使用 1–65535 的固定数字端口，不支持随机端口 `:0`。

| 开发参数 | 用途 |
|---|---|
| `--web-port 5173` | Vite 前端端口；占用时失败，不自动改端口 |
| `--web-host 127.0.0.1` | Vite 监听地址 |
| `--dev-url https://w.vm2.de5.net` | 浏览器访问的外部来源，用于热更新连接；默认采用已有 `-public-url` |
| `--mode dev\|prod` | `dev`（默认）启动 Go 后端和 Vite；`prod` 先在 `web/` 执行 `npm run build`（失败即退出），再以生产构建（不带 `-tags dev`）编译 Go 以嵌入新产物，只启动后端，反代应指向后端端口 |
| `--config .env.dev` | 加载环境变量文件，可重复，后者覆盖前者；见下文 |
| `--print-config` | 输出解析后的地址、数据路径和文件变量（隐藏密钥）后退出，不编译、不启动 |
| `--help` | 查看开发脚本用法 |

### 配置文件

`--config FILE`（也可写 `-config FILE`、`--config=FILE`）读取与 Compose `.env` 相同格式的文件，变量注入后端和 Vite 进程。优先级为命令行参数 → Shell 已有环境变量 → 配置文件 → 默认值；Shell 中已定义的变量（含空值）不被文件覆盖，与 Compose 处理 `.env` 插值时一致。多个 `--config` 按顺序加载，后者覆盖前者。

```bash
cp scripts/dev.env.example .env.dev && chmod 600 .env.dev
./scripts/dev.sh --config .env.dev --print-config
./scripts/dev.sh --config .env.dev
```

全部参数都可写入配置文件，只用 `./scripts/dev.sh --config FILE` 启动。后端参数使用程序已有的环境变量（`WORKBENCH_LISTEN`、`WORKBENCH_HTTP_PORT`、`WORKBENCH_AUTH`、`WORKBENCH_PUBLIC_URL`、逗号分隔的 `WORKBENCH_ALLOWED_HOSTS`、`WORKBENCH_LOG_LEVEL`、`WORKBENCH_DATA`、`WORKBENCH_DB_DRIVER`、`WORKBENCH_DATABASE_URL` 等），Vite 代理目标随最终监听地址变化，Vite 允许的 Host 包含允许列表和外部地址的主机。开发参数对应：

| 开发参数 | 环境变量 |
|---|---|
| `--web-port` | `WORKBENCH_DEV_WEB_PORT`（兼容旧名 `WORKBENCH_DEV_PORT`） |
| `--web-host` | `WORKBENCH_DEV_WEB_HOST`（兼容旧名 `WORKBENCH_DEV_HOST`） |
| `--dev-url` | `WORKBENCH_DEV_URL` |
| `--mode` | `WORKBENCH_MODE`（`dev`/`prod`） |

`--print-config` 显示监听地址、Vite 端口与监听地址各自的来源，以及最终 Host 允许列表。临时改端口时可在命令行或 Shell 中覆盖，例如 `WORKBENCH_LISTEN=127.0.0.1:19091 ./scripts/dev.sh --config .env.dev --web-port 19090`。

支持的语法：`KEY=VALUE`、`#` 整行注释和值前带空白的行尾注释、空行、`export ` 前缀、单引号（原样，不插值）、双引号（支持 `\n`、`\t`、`\"` 转义和跨行）、单独的 `KEY`（沿用 Shell 中的值）。未加引号和双引号的值支持 `$VAR`、`${VAR}`、`${VAR:-默认}`、`${VAR-默认}`、`${VAR:+替换}`、`${VAR:?提示}`，`$$` 表示字面 `$`；引用先查 Shell 环境，再查已加载的文件变量。无法读取的文件或无效行会报出文件和行号并以退出码 2 结束，错误与日志只显示变量名；`--print-config` 对名称含 `PASSWORD`、`SECRET`、`TOKEN`、`API_KEY`、`DATABASE_URL` 等的变量只显示是否设置。

同一个文件也可用于 `docker compose --env-file`，但 `.env.example` 面向容器：数据库主机为 Compose 服务名 `postgres`，`WORKBENCH_DATA=/data/data.db` 是容器路径，且内置 PostgreSQL 不发布宿主机端口。原生开发时在开发文件中把连接串主机改为 `127.0.0.1`（或实际地址）、数据路径改为本地目录，可参考 [dev.env.example](dev.env.example)；也可叠加 `--config .env --config .env.dev`，由后者覆盖这些差异项。根目录 `.env`、`.env.*` 和 `.workbench/` 已被 Git 忽略。

### PostgreSQL 开发库

`./scripts/db-manage.sh` 在 Docker 中管理开发用 PostgreSQL，并生成可直接启动开发环境的配置文件：

```bash
./scripts/db-manage.sh init --public-url https://w.vm2.de5.net
./scripts/dev.sh --config .env.dev-pg
```

| 命令 | 作用 |
|---|---|
| `init` | 创建或复用容器与卷，等待 `pg_isready` 通过，写入配置文件；重复执行安全 |
| `start` | 启动已有容器并等待就绪；未初始化时提示先执行 `init` |
| `stop` | 停止容器，数据保留在卷中；已停止或不存在时只给出提示 |
| `status` | 显示容器状态、端口、卷和配置文件，不显示密码 |
| `uninit` | 删除容器、卷和生成的配置文件；终端中逐项确认，非交互环境须加 `--yes`，否则只列出待删除内容并失败退出 |

`init` 默认创建容器 `workbench-pg-dev`（镜像与 `compose.yaml` 相同，为 `postgres:17-alpine`，`--restart unless-stopped`）、命名卷 `workbench-pg-dev-data`，端口只发布到宿主机 `127.0.0.1:5432`，数据库和用户均为 `workbench`。首次创建时生成 32 位字母数字随机密码，不输出到终端。配置文件默认为仓库根目录的 `.env.dev-pg`（权限 600，已被 `.env.*` 忽略），包含：

- 数据库：`WORKBENCH_DB_DRIVER=postgres`、指向 `127.0.0.1` 的 `WORKBENCH_DATABASE_URL`，以及 `WORKBENCH_DATA=.workbench/dev-pg/data.db`，使图表缓存与 SQLite 开发工作空间分开；
- 开发运行：`WORKBENCH_AUTH=password`、`WORKBENCH_LISTEN=127.0.0.1:9091`、`WORKBENCH_DEV_WEB_PORT=9090`，以及 `WORKBENCH_PUBLIC_URL`、`WORKBENCH_ALLOWED_HOSTS`（未传 `--public-url` 时为注释行）。

| 参数 | 用途 |
|---|---|
| `--name`、`--volume`、`--port`、`--env-file`、`--timeout` | 容器、卷、宿主机端口、配置文件位置、就绪等待秒数；适用于全部命令，也可用 `WORKBENCH_PG_*` 环境变量 |
| `--db`、`--user`、`--image`、`--data` | `init` 使用的库名、用户、镜像和本地运行文件路径 |
| `--public-url`、`--allowed-host`、`--listen`、`--web-port`、`--auth` | 写入配置文件的开发运行参数；`--public-url` 的主机同时写入允许列表 |
| `--force` | `init` 改写已有配置文件，沿用其中的密码 |
| `--yes` | `uninit` 免确认 |

容器已存在时 `init` 直接复用，沿用配置文件中的密码，不改写文件。容器或卷存在而配置文件缺失时报错，提示用 `--env-file` 指定原文件或 `uninit` 重建；端口被占用时报错，由 `--port` 改用其他端口。脚本只操作带 `io.workbench.dev-db` 标签的容器和卷。新数据库是空的工作空间，首次以密码模式启动时初始密码出现在日志中，原有 SQLite 数据不会迁移。

`-version` 和 `-healthcheck` 会在编译后仅执行对应后端命令，保留退出码，不启动 Vite；健康检查沿用原始后端参数和 Host 配置。

React 和 CSS 使用 Vite 热更新，终端代码变动自动触发刷新。修改 Go 后按 Ctrl+C，再执行同一条开发命令；脚本不监听 Go 文件，开发模式下也不执行生产前端构建。

`--mode prod`（或配置文件中 `WORKBENCH_MODE=prod`，例如 `./scripts/dev.sh --config .env.prod-pg`）用于以打包产物对外服务：每次启动先执行 `npm run build`（会改写已提交的 `internal/webui/dist`），再编译并只运行 Go 后端，没有热更新；前端或 Go 修改后重新执行同一命令。反向代理改为指向 `WORKBENCH_LISTEN` 的端口（如 `127.0.0.1:9091`）。

通过 HTTPS 域名调试的完整示例：

```bash
./scripts/dev.sh -auth password \
  -listen 127.0.0.1:9090 \
  -allowed-host w.vm2.de5.net \
  -public-url https://w.vm2.de5.net \
  --web-port 5173
```

反向代理应把这个域名转发到 `http://127.0.0.1:5173`。可参考 [Nginx 模板](../deploy/nginx.conf.example)，将 `proxy_pass` 的端口改为前端端口；保留原始 Host、WebSocket Upgrade 和关闭响应缓冲的设置。Vite 再把 API、投资终端、OAuth 回调等请求转发至 `127.0.0.1:9090`。脚本不会修改服务器上的反代配置。`--dev-url` 只配置开发服务器；HTTPS 的后端 Cookie 和来源检查仍由 `-public-url` 决定。

通过 HTTPS 登录时，如果 `/api/auth/status` 和 `/api/auth/csrf` 成功、登录返回 `403 invalid_origin`，检查启动日志中的 `publicURL`。该值为空时，补充 `-public-url https://你的域名` 后重启开发脚本；`-allowed-host` 只配置 Host 白名单。后端按 HTTP 校验来源时会拒绝 HTTPS 登录请求。

Ctrl+C、SIGTERM、关闭终端产生的 SIGHUP、启动失败或任一服务退出都会触发清理：先通知本次启动的进程组退出，超时再强制终止，最后清理临时编译产物。脚本不按进程名或端口杀进程，不会终止已在运行的其他服务。生产打包继续使用 `build.sh`，终端资源仍嵌入二进制。

## 常规检查

在仓库根目录执行：

```bash
./scripts/test.sh
```

脚本按顺序检查 sqlc 重新生成前后的平台/全部业务生成目录、校验并打包 `ai-runtime/`、运行 Go 测试、开发资源与进程清理及发布产物/版本测试、前端及终端 JS lint、前后端契约测试、投资适配器 Node 测试和生产构建。它不要求工作区无未提交改动，也不自动运行浏览器测试。

`SQLC_BIN` 可指定 sqlc 1.31.x 路径；未设置时查找 `.tools/bin/sqlc`，再使用 PATH。`GO_BIN` 可指定 Go 可执行文件。首次运行前先执行 `npm ci --prefix web && npm ci --prefix ai-runtime`。部分 Go 测试使用本机临时 HTTP 服务，测试环境须允许监听 loopback 端口。

### AI 运行时性能基准

`./scripts/bench-ai.sh` 使用本机模拟 LLM 上游与真实打包产物 `ai-runtime/dist/runtime.mjs` 实测冷启动耗时、IPC Ping、文本生成、流式 TTFT/中继延迟、工具调用往返延迟，以及 Go 与 Node 进程的 RSS 内存与 CPU 占用。

```bash
SQLC_BIN=/path/to/sqlc ./scripts/test.sh
```

生成结果漂移时脚本会保留新结果并失败，核对 SQL 和生成差异后再验证。生产前端产物也会更新到 `internal/webui/dist/`。

需要检查 Go 并发访问时，在允许监听本机临时端口的环境执行 `go test -race ./...`。这会运行全项目测试及 race detector，包括投资连接重建、配置替换和 WebSocket 关闭场景。

## 前后端契约测试

`npm run test:contracts --prefix web` 使用 Node 24 原生 TypeScript 支持，不需要额外测试运行器。它执行 `TestFrontendContracts`，通过真实 App HTTP Handler 和临时数据库生成响应到临时文件，再用前端生产 Zod schema 校验。覆盖认证、模块目录/启停/失败重试、总览、设置、通知、Todo 和投资配置，以及错误响应。测试同时验证缺失字段、字段类型和枚举漂移会被拒绝；退出后删除响应文件。

该检查已接入 `scripts/test.sh` 和现有 CI。新增关键接口时同步扩展 Go 响应样例与 Node schema 映射，不能提交手写响应代替真实接口。新增可选字段应包含一个实际返回该字段的样例。它不替代券商代理、WebSocket、SSE 或浏览器交互测试。

## 构建

`./scripts/build.sh` 从锁文件安装前端与 `ai-runtime` 依赖、构建前端与 `ai-runtime/dist/runtime.mjs`，再通过 `compile.sh` 输出根目录 `workbench` 静态可执行文件。`compile.sh` 支持 `OUTPUT`、`GOOS`、`GOARCH`、`VERSION`、`COMMIT`、`BUILD_DATE`，并强制禁用 CGO；时区数据由程序内嵌。仅重新编译已有产物时可使用 `go build -o workbench ./cmd/workbench`。部署、工作空间和备份操作见[配置与运行](../doc/configuration.md)。

## 工作流检查

修改 GitHub Actions 时执行：

```bash
./scripts/check-workflows.sh
```

需要 Go 和 ShellCheck；脚本使用固定版本 actionlint，并检查工作流中的 shell 脚本及构建辅助脚本。可通过 `ACTIONLINT_BIN`、`SHELLCHECK_BIN` 指定本地工具。缺少 ShellCheck 时直接失败，不能把跳过 shell 检查的结果当作 CI 验证通过。

actionlint v1.7.12 尚未识别 GitHub 的 `concurrency.queue`；`.github/actionlint.yaml` 仅对 Release 工作流中的这一属性忽略未知键诊断，其余诊断正常生效。

## 发布和部署验证

`VERSION=v0.4.2 ./scripts/release.sh` 重新构建前端并生成 Linux amd64、arm64 压缩包、部署文件包及 SHA256 校验文件，输出到 `dist/release/v0.4.2/`。版本号需符合 `vMAJOR.MINOR.PATCH`，可带预发布后缀。Actions 的版本、权限、产物和部署步骤见[部署与发布](../doc/deployment.md)。

Release 工作流传入 `BUILD_ARTIFACTS_DIR`，其 `amd64/`、`arm64/` 子目录分别保存本次 CI 导出的完整 artifact。`release.sh` 校验各目录的 `SHA256SUMS` 后直接复制二进制压缩包，并生成部署包与发布校验文件，不调用 Go 或 npm。`publish-release.sh` 在 Release 串行队列中创建 GitHub Release；仅最高稳定版将 GitHub Release 与 GHCR `latest` 更新到同一版本，旧版和预发布保留当前 `latest`。

主分支推送或在 Actions 手动运行 **CI and Build** 会生成可下载的二进制和 Docker 镜像文件，保留在运行的 Artifacts 中 14 天。`scripts/export-build.sh` 从已构建的本地镜像提取二进制、执行 `docker save`，附带部署包和 SHA256 校验文件，输出到 `dist/build/`：

```bash
IMAGE=workbench:local VERSION=v0.0.0-dev.1 ARCH=amd64 ./scripts/export-build.sh
```

`ARCH` 必须与镜像架构一致。镜像文件可用 `docker load --input` 导入；导出的二进制与镜像内程序相同。正式标签调用的 CI 也导出这些产物，后续 Release 复用它们组装发布包和多架构镜像。

`deployment-smoke.py` 仅依赖 Python 3 标准库，使用随机端口、临时密码和独立工作空间，验证首次初始化、登录、健康探针、在线备份、退出，以及重建后的数据和凭据保留。容器模式用 `--pull never` 启动已经构建的应用镜像，支持默认 SQLite 与 `--database postgres`（验证默认 PostgreSQL Compose 健康依赖与数据保留）。PostgreSQL 模式会先拉取 Compose 中的 `postgres` 服务镜像。脚本检查非 root 用户；测试结束清理自己的 Compose 项目和临时卷。

```bash
./scripts/build.sh
python3 scripts/deployment-smoke.py --binary ./workbench
docker build -t workbench:smoke .
python3 scripts/deployment-smoke.py --image workbench:smoke
python3 scripts/deployment-smoke.py --image workbench:smoke --database postgres
```

`internal/app/proxy_test.go` 使用真实的本机 HTTPS 代理转发到 HTTP 后端，检查 Secure Cookie、登录、来源与 Host 拒绝、CSRF、SSE 和代理头伪造。普通 Go 测试会执行此项。全部服务使用临时数据和模拟凭据。

## 浏览器回归

浏览器脚本使用 Playwright 的 chromium API，需要可解析的 Playwright 包与 Chromium。可通过 `PLAYWRIGHT_MODULE` 指定包的绝对路径，`CHROMIUM_PATH` 指定浏览器可执行文件；未指定时使用 Node 模块解析和 Playwright 默认浏览器。

可将测试依赖安装到临时目录，避免修改项目依赖：

```bash
npm install --prefix /tmp/workbench-e2e playwright
```

### 投资图表预览

`investment-preview.e2e.cjs` 在 Chromium 中运行真实 Workbench 和 Lightweight Charts，用临时 SQLite、WebView 换票接口和虚构行情验证双源、四种时段、历史与实时 K 线、断线回补、标的搜索、报价详情、偏好与自选保存/冲突、布局导入与指标画线、快捷仓位、切换标的、锁定改单有效期、模拟交易请求、账户切换、图表快捷键、窄屏布局和重启恢复。

```bash
npm --prefix web run build
go build -o /tmp/workbench-investment-preview-test ./cmd/workbench
PLAYWRIGHT_MODULE=/tmp/workbench-e2e/node_modules/playwright \
  CHROMIUM_PATH=/usr/bin/chromium node scripts/investment-preview.e2e.cjs
```

## 数据库兼容验证

`TestPostgres` 使用测试连接创建独立 schema，完成后删除；覆盖新工作空间迁移、全部生成查询、事务回滚与并发冲突、业务接口、密码修改、重启，以及锁会话丢失后拒绝数据库读写。测试账号需要创建 schema 和终止自己会话的权限。

```bash
export WORKBENCH_TEST_POSTGRES_URL='postgresql://workbench:测试密码@127.0.0.1:5432/workbench_test?sslmode=disable'
go test ./internal/app -run '^TestPostgres' -v
```

不设置该变量时，本地标准检查跳过 PostgreSQL 集成测试；设置后也可运行 `./scripts/test.sh` 完成两种数据库的检查。GitHub Actions 的 `check` 任务已挂载 PostgreSQL 17 Alpine 服务并自动注入 `WORKBENCH_TEST_POSTGRES_URL`。
