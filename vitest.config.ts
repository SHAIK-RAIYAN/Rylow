import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const cliPkg = require("./packages/cli/package.json") as { version: string };

export default defineConfig({
  define: {
    __RYLOW_VERSION__: JSON.stringify(cliPkg.version),
  },
  test: {
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["packages/**/test/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/fixtures/**"],
    passWithNoTests: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
