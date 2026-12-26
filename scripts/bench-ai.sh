#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export LC_ALL=C WORKBENCH_AI_RUNTIME="$PWD/ai-runtime/dist/runtime.mjs"
[ -d ai-runtime/node_modules ] || npm ci --prefix ai-runtime
npm run build --prefix ai-runtime
# ps reports current RSS and lifetime average CPU for each process.
"${GO_BIN:-go}" test ./internal/capabilities/ai -run '^$' -bench '^BenchmarkPi' -benchtime=100x -count=1
