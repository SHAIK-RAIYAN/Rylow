import { createRequire } from "node:module";
import { defineConfig } from "tsdown";

const require = createRequire(import.meta.url);
const pkg = require("./package.json") as { version: string };

export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    index: "src/index.ts",
  },
  format: ["esm"],
  clean: true,
  dts: false,
  define: {
    __RYLOW_VERSION__: JSON.stringify(pkg.version),
  },
  deps: {
    alwaysBundle: [/^@rylow\//],
  },
  banner: {
    js: "#!/usr/bin/env node",
  },
});
