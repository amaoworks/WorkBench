#!/bin/sh
set -eu

npm ci --prefix web
npm run build --prefix web
npm ci --prefix ai-runtime
npm run check --prefix ai-runtime
npm run build --prefix ai-runtime
