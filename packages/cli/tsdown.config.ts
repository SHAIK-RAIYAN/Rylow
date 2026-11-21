import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    index: "src/index.ts",
  },
  format: ["esm"],
  clean: true,
  dts: false,
  deps: {
    alwaysBundle: [/^@rylow\//],
  },
  banner: {
    js: "#!/usr/bin/env node",
  },
});
