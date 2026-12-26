#!/bin/sh
set -eu

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo_root"
: "${VERSION:?set VERSION to a release tag, for example v1.0.0}"
if ! printf '%s\n' "$VERSION" | LC_ALL=C grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$'; then
    echo "VERSION must be vMAJOR.MINOR.PATCH with an optional prerelease suffix" >&2
    exit 1
fi
export VERSION
COMMIT=${COMMIT:-$(git rev-parse HEAD)}
BUILD_DATE=${BUILD_DATE:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
export COMMIT BUILD_DATE
release_dir="$repo_root/dist/release/$VERSION"
mkdir -p "$release_dir"
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT HUP INT TERM

if [ -n "${BUILD_ARTIFACTS_DIR:-}" ]; then
    for arch in amd64 arm64; do
        source_dir="$BUILD_ARTIFACTS_DIR/$arch"
        (cd "$source_dir" && sha256sum --check SHA256SUMS)
        cp "$source_dir/workbench_${VERSION}_linux_${arch}.tar.gz" "$release_dir/"
    done
else
    cd "$repo_root/web"
    npm ci
    npm run build
    cd "$repo_root"

    npm ci --prefix ai-runtime
    npm run check --prefix ai-runtime
    npm run build --prefix ai-runtime
    for arch in amd64 arm64; do
        name="workbench_${VERSION}_linux_${arch}"
        mkdir -p "$staging/$name/ai-runtime"
        cp ai-runtime/dist/runtime.mjs "$staging/$name/ai-runtime/"
        GOOS=linux GOARCH="$arch" OUTPUT="$staging/$name/workbench" ./scripts/compile.sh
        cp README.md LICENSE.md "$staging/$name/"
        mkdir -p "$staging/$name/web/public"
        cp web/public/*.txt "$staging/$name/web/public/"
        cp -R doc deploy "$staging/$name/"
        tar -czf "$release_dir/$name.tar.gz" -C "$staging" "$name"
    done
fi
tar -czf "$release_dir/workbench_${VERSION}_deployment.tar.gz" compose.image.yaml .env.example deploy doc README.md LICENSE.md web/public/*.txt
cd "$release_dir"
sha256sum ./*.tar.gz > SHA256SUMS
printf 'Release artifacts: %s\n' "$release_dir"
