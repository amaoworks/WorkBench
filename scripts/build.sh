#!/bin/sh
set -eu

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repo_root/web"
npm ci
npm run build

cd "$repo_root"
npm ci --prefix ai-runtime
npm run check --prefix ai-runtime
npm run build --prefix ai-runtime
bundle_dir="$(dirname "${OUTPUT:-$repo_root/workbench}")/ai-runtime"
mkdir -p "$bundle_dir"
cp ai-runtime/dist/runtime.mjs "$bundle_dir/"
exec ./scripts/compile.sh
