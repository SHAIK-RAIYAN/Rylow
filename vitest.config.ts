import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const cliPkg = JSON.parse(
  readFileSync(new URL("./packages/cli/package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
  // Mirror the tsdown build-time constant so RYLOW_VERSION is real under test.
  define: {
    __RYLOW_VERSION__: JSON.stringify(cliPkg.version),
  },
  test: {
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["packages/**/test/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/fixtures/**"],
    passWithNoTests: false,
    // Git-heavy tests (checkpoints, ledger, worktrees, /git, /undo) exceed the
    // 5s default on Windows, where git process startup is slow.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
