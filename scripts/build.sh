#!/bin/sh
set -eu

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repo_root"
sh scripts/build-assets.sh
bundle_dir="$(dirname "${OUTPUT:-$repo_root/workbench}")/ai-runtime"
mkdir -p "$bundle_dir"
cp ai-runtime/dist/runtime.mjs "$bundle_dir/"
exec ./scripts/compile.sh
