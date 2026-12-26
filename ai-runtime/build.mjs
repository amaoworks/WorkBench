import { build } from "esbuild";
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/runtime.mjs",
  platform: "node",
  target: "node24",
  bundle: true,
  minify: true,
  format: "esm",
  banner: {
    js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
  },
});
