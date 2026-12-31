# 发布指南

安装、升级和恢复见[部署指南](deployment.md)。下列命令在仓库根目录执行。

## 本地打包

需要 Go 1.27.1、Node.js 24+、npm 11+、Git、tar 和 sha256sum。

```bash
set -eu
VERSION="v$(node -p "require('./web/package.json').version")"
VERSION="$VERSION" ./scripts/release.sh
(cd "dist/release/$VERSION" && sha256sum --check SHA256SUMS)
```

`dist/release/<版本>/` 包含以下文件。

| 文件 | 内容 |
|---|---|
| `workbench_<版本>_linux_amd64.tar.gz` | Linux x86_64 程序、`ai-runtime/runtime.mjs`、服务模板、文档和许可证 |
| `workbench_<版本>_linux_arm64.tar.gz` | 同一版本的 Linux arm64 包 |
| `workbench_<版本>_deployment.tar.gz` | `compose.yaml`、`compose.app.yaml`、带版本的 `.env.example`、部署模板、文档和许可证 |
| `SHA256SUMS` | 三个压缩包的校验值 |

本地打包只生成文件。部署包默认引用 `ghcr.io/amaoworks/workbench:<版本>`，该标签需已发布。

## 构建脚本

| 脚本 | 职责 |
|---|---|
| `scripts/build-assets.sh` | 按锁文件安装依赖，生成 `internal/webui/dist/`，检查并打包 `ai-runtime/dist/runtime.mjs` |
| `scripts/build.sh` | 构建资源，复制 AI 运行文件到程序同级的 `ai-runtime/`，调用 `compile.sh` |
| `scripts/compile.sh` | 用 `CGO_ENABLED=0` 编译 Go 程序。支持 `GO_BIN`、`GOOS`、`GOARCH`、`OUTPUT`、`VERSION`、`COMMIT`、`BUILD_DATE` |
| `scripts/release.sh` | 本地构建一次资源并交叉编译两个架构。设置 `BUILD_ARTIFACTS_DIR` 后，校验并复用 `amd64/` 和 `arm64/` 下的 CI 二进制压缩包 |
| `scripts/export-build.sh` | 从已验证的本地镜像提取程序和 AI 运行文件，导出单架构镜像、Linux 包、部署包和校验文件 |
| `scripts/package.sh` | 统一生成 Linux 包和部署包。`deploy/compose.build.yaml` 只在源码仓库提供 |

`Dockerfile` 默认目标 `runtime` 基于 Node.js 24 bookworm-slim，包含 AI 运行文件。`runtime-core` 基于 scratch，仅用于关闭 AI 的部署。CI 从 `go.mod` 读取 Go 版本，升级时同步 `Dockerfile` 的默认值。

## CI 产物

| 触发方式 | 结果 |
|---|---|
| PR | 检查工作流和脚本，运行基准检查、PostgreSQL 集成测试和指定包的竞态检测，构建并验证 amd64、arm64 镜像 |
| 推送 `main` 或手动构建分支 | 完成上述检查，导出并验证构建产物，保留 14 天 |
| 推送 `v*` 标签 | 检查提交是否已在 `origin/main`，通过后调用同一 CI，发布 GHCR 镜像和 GitHub Release |

CI 对两个架构分别运行 SQLite 和内置 PostgreSQL 的容器测试，验证登录、健康检查、备份能力和重建后的数据。导出后检查部署包的镜像标签、外部 PostgreSQL 配置及二进制启动。部署测试命令见仓库 `scripts/README.md`。

分支版本为 `v0.0.0-dev.<运行序号>-<提交号前12位>`。下载 `workbench-linux-<架构>-<完整提交号>` 后按[本地镜像导入步骤](deployment.md#导入本地镜像)操作。配套的 `.env.example` 指向 `workbench:sha-<完整提交号>-<架构>`。

本地导出已有的带标签镜像时，`ARCH` 必须匹配镜像架构。文件写入 `dist/build/`。

```bash
IMAGE=workbench:local
ARCH=$(docker image inspect "$IMAGE" --format '{{.Architecture}}')
IMAGE="$IMAGE" ARCH="$ARCH" VERSION=v0.0.0-dev.1 ./scripts/export-build.sh
```

## 发布版本

1. 在 `dev` 更新 `web/package.json`、`web/package-lock.json`、`.env.example`、README 和版本示例，编写 `doc/releases/<版本>.md` 并提交。标签格式为 `v主版本.次版本.修订号`，可带 `-rc.1` 等预发布后缀。
2. 准备 sqlc 1.31.x 和 ShellCheck。首次检查前运行 `npm ci --prefix web`。检查通过后快进合入 `main`，推送新标签。已发布标签保持不变。

```bash
set -eu
git switch dev
git pull --ff-only origin dev
./scripts/check-workflows.sh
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

3. 检查 `.github/workflows/release.yml`。工作流串行发布，先上传 `sha-<提交号>-amd64` 和 `sha-<提交号>-arm64`，再合成版本标签和 `sha-<提交号>` 的多架构清单。
4. 核对 GitHub Release 的提交号、镜像摘要、版本说明和三个压缩包。只有最高稳定版更新 GitHub 和 GHCR 的 `latest`。镜像上传、创建 Release、更新 `latest` 分步执行，失败时逐项检查。

镜像任务需 `packages: write`，发布任务另需 `contents: write`。首次发布检查 GHCR 可见性及 Actions 权限。Fork 使用小写仓库路径，部署时相应修改 `WORKBENCH_IMAGE`。
