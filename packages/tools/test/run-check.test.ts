import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ChecksResolver,
  executeRunCheck,
  parseCargoTestOutput,
  parseCheckOutput,
  parseEslintBiomeOutput,
  parseGenericOutput,
  parseGoTestOutput,
  parseJestOutput,
  parseNodeTestOutput,
  parsePytestOutput,
  parseTscOutput,
  parseVitestOutput,
  runCheckContract,
} from "../src/checks/index.js";

describe("run_check & ChecksResolver (M2-T07)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-check-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  describe("ChecksResolver Manifest Detection", () => {
    it("detects npm commands from package.json with tsconfig typecheck", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          scripts: {
            test: "vitest run",
            lint: "eslint .",
            build: "vite build",
          },
        }),
      );
      fs.writeFileSync(path.join(tmpDir, "tsconfig.json"), "{}");

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["npm", "test"]);
      expect(detected.get("lint")?.command).toEqual(["npm", "run", "lint"]);
      expect(detected.get("typecheck")?.command).toEqual(["npx", "tsc", "--noEmit"]);
      expect(detected.get("build")?.command).toEqual(["npm", "run", "build"]);
      expect(detected.get("test")?.confirmed).toBe(false);
    });

    it("detects pnpm from pnpm-lock.yaml", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          scripts: {
            test: "vitest run",
            lint: "biome check .",
            typecheck: "tsc -b",
          },
        }),
      );
      fs.writeFileSync(path.join(tmpDir, "pnpm-lock.yaml"), "");

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["pnpm", "test"]);
      expect(detected.get("lint")?.command).toEqual(["pnpm", "lint"]);
      expect(detected.get("typecheck")?.command).toEqual(["pnpm", "typecheck"]);
    });

    it("detects yarn from yarn.lock", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          scripts: {
            test: "jest",
            lint: "eslint .",
          },
        }),
      );
      fs.writeFileSync(path.join(tmpDir, "yarn.lock"), "");

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["yarn", "test"]);
      expect(detected.get("lint")?.command).toEqual(["yarn", "lint"]);
    });

    it("detects bun from bun.lock", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          scripts: {
            test: "bun test",
          },
        }),
      );
      fs.writeFileSync(path.join(tmpDir, "bun.lock"), "");

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["bun", "run", "test"]);
    });

    it("detects Python pytest with uv.lock or poetry.lock", () => {
      fs.writeFileSync(path.join(tmpDir, "pyproject.toml"), "[tool.pytest]");
      fs.writeFileSync(path.join(tmpDir, "uv.lock"), "");

      const resolver = new ChecksResolver();
      const detectedUv = resolver.detectAll(tmpDir);
      expect(detectedUv.get("test")?.command).toEqual(["uv", "run", "pytest"]);
      expect(detectedUv.get("lint")?.command).toEqual(["uv", "run", "ruff", "check"]);
      expect(detectedUv.get("typecheck")?.command).toEqual(["uv", "run", "mypy", "."]);

      // Switch to poetry
      fs.unlinkSync(path.join(tmpDir, "uv.lock"));
      fs.writeFileSync(path.join(tmpDir, "poetry.lock"), "");
      const detectedPoetry = resolver.detectAll(tmpDir);
      expect(detectedPoetry.get("test")?.command).toEqual(["poetry", "run", "pytest"]);
    });

    it("detects Rust Cargo.toml commands", () => {
      fs.writeFileSync(path.join(tmpDir, "Cargo.toml"), '[package]\nname = "test"');

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["cargo", "test"]);
      expect(detected.get("lint")?.command).toEqual(["cargo", "clippy", "--", "-D", "warnings"]);
      expect(detected.get("typecheck")?.command).toEqual(["cargo", "check"]);
      expect(detected.get("build")?.command).toEqual(["cargo", "build"]);
      expect(detected.get("format")?.command).toEqual(["cargo", "fmt", "--check"]);
    });

    it("detects Go go.mod commands", () => {
      fs.writeFileSync(path.join(tmpDir, "go.mod"), "module example.com/test");

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir);

      expect(detected.get("test")?.command).toEqual(["go", "test", "./..."]);
      expect(detected.get("lint")?.command).toEqual(["go", "vet", "./..."]);
      expect(detected.get("build")?.command).toEqual(["go", "build", "./..."]);
      expect(detected.get("format")?.command).toEqual(["gofmt", "-l", "."]);
    });

    it("parses proposals from AGENTS.md headings and code blocks", () => {
      const agentsMd = `
# Project Guide

## Commands
npm test · npm run build · npm run lint · npm run typecheck
`;
      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir, { agentsMdContent: agentsMd });

      expect(detected.get("test")?.command).toEqual(["npm", "test"]);
      expect(detected.get("build")?.command).toEqual(["npm", "run", "build"]);
      expect(detected.get("lint")?.command).toEqual(["npm", "run", "lint"]);
      expect(detected.get("typecheck")?.command).toEqual(["npm", "run", "typecheck"]);
      expect(detected.get("test")?.source).toBe("agents_md");
      expect(detected.get("test")?.confirmed).toBe(false);
    });

    it("prefers explicit settings commands over manifests with confirmed=true", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ scripts: { test: "npm test" } }),
      );

      const resolver = new ChecksResolver();
      const detected = resolver.detectAll(tmpDir, {
        settingsCommands: {
          test: "vitest run --coverage",
        },
      });

      expect(detected.get("test")?.command).toEqual(["vitest", "run", "--coverage"]);
      expect(detected.get("test")?.source).toBe("settings");
      expect(detected.get("test")?.confirmed).toBe(true);
    });

    it("persists confirmed commands to .rylow/settings.local.json", () => {
      const resolver = new ChecksResolver();
      resolver.confirmCommands(
        {
          test: "pnpm vitest run",
          lint: "pnpm biome check",
        },
        tmpDir,
      );

      const localPath = path.join(tmpDir, ".rylow", "settings.local.json");
      expect(fs.existsSync(localPath)).toBe(true);
      const content = JSON.parse(fs.readFileSync(localPath, "utf-8"));
      expect(content.checks.commands.test).toBe("pnpm vitest run");
      expect(content.checks.commands.lint).toBe("pnpm biome check");

      // Reloading resolver now sees them as confirmed
      const reloaded = resolver.detectAll(tmpDir);
      expect(reloaded.get("test")?.confirmed).toBe(true);
      expect(reloaded.get("test")?.command).toEqual(["pnpm", "vitest", "run"]);
    });
  });

  describe("Summary Parsers", () => {
    it("parses Vitest output with pass/fail counts and test failure names", () => {
      const raw = `
 RUN  v2.1.8 /workspace

 ❯ test/auth.test.ts (2 tests | 1 failed) 45ms
   ❯ Auth suite
     ✓ generates valid token 5ms
     × rejects expired token 12ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/auth.test.ts > Auth suite > rejects expired token
AssertionError: expected false to be true
 ❯ test/auth.test.ts:42:15

 Tests  1 failed | 14 passed (15)
 Duration  250ms
`;
      const res = parseVitestOutput(raw);
      expect(res.parser).toBe("vitest");
      expect(res.summary.failed).toBe(1);
      expect(res.summary.passed).toBe(14);
      expect(res.failures).toHaveLength(1);
      expect(res.failures[0]?.file).toBe("test/auth.test.ts");
      expect(res.failures[0]?.name).toBe("Auth suite > rejects expired token");
    });

    it("parses Jest output", () => {
      const raw = `
FAIL src/user.test.ts
  ● User service › should fetch profile
    Error: Network timeout

Tests:       1 failed, 2 skipped, 10 passed, 13 total
`;
      const res = parseJestOutput(raw);
      expect(res.parser).toBe("jest");
      expect(res.summary.failed).toBe(1);
      expect(res.summary.skipped).toBe(2);
      expect(res.summary.passed).toBe(10);
      expect(res.failures[0]?.name).toBe("User service › should fetch profile");
    });

    it("parses node:test TAP output", () => {
      const raw = `
TAP version 13
# Subtest: math tests
    ok 1 - addition
    not ok 2 - division by zero
  ---
  duration_ms: 1.2
  ...
# tests 2
# pass 1
# fail 1
# skip 0
`;
      const res = parseNodeTestOutput(raw);
      expect(res.parser).toBe("node:test");
      expect(res.summary.passed).toBe(1);
      expect(res.summary.failed).toBe(1);
      expect(res.failures[0]?.name).toBe("division by zero");
    });

    it("parses Pytest output", () => {
      const raw = `
============================= test session starts ==============================
FAILED tests/test_db.py::test_connection - ConnectionRefusedError: [Errno 111]
======================== 1 failed, 24 passed in 1.15s ==========================
`;
      const res = parsePytestOutput(raw);
      expect(res.parser).toBe("pytest");
      expect(res.summary.failed).toBe(1);
      expect(res.summary.passed).toBe(24);
      expect(res.failures[0]?.file).toBe("tests/test_db.py");
      expect(res.failures[0]?.name).toBe("test_connection");
      expect(res.failures[0]?.message).toContain("ConnectionRefusedError");
    });

    it("parses Go test output", () => {
      const raw = `
=== RUN   TestServer
--- PASS: TestServer (0.01s)
=== RUN   TestDatabase
--- FAIL: TestDatabase (0.02s)
FAIL
FAIL    example.com/test        0.045s
`;
      const res = parseGoTestOutput(raw);
      expect(res.parser).toBe("go test");
      expect(res.summary.passed).toBe(1);
      expect(res.summary.failed).toBe(1);
      expect(res.failures[0]?.name).toBe("TestDatabase");
    });

    it("parses Cargo test output", () => {
      const raw = `
running 4 tests
test tests::test_add ... ok
test tests::test_sub ... ok
test tests::test_div ... FAILED
test tests::test_mul ... ok

failures:

failures:
    tests::test_div

test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out
`;
      const res = parseCargoTestOutput(raw);
      expect(res.parser).toBe("cargo test");
      expect(res.summary.passed).toBe(3);
      expect(res.summary.failed).toBe(1);
      expect(res.failures[0]?.name).toBe("tests::test_div");
    });

    it("parses tsc output with file, line, and error message", () => {
      const raw = `
src/auth/token.ts(41,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.
src/auth/token.ts(58,3): error TS2554: Expected 2 arguments, but got 1.
`;
      const res = parseTscOutput(raw);
      expect(res.parser).toBe("tsc");
      expect(res.summary.errors).toBe(2);
      expect(res.summary.failed).toBe(2);
      expect(res.failures).toHaveLength(2);
      expect(res.failures[0]?.file).toBe("src/auth/token.ts");
      expect(res.failures[0]?.line).toBe(41);
      expect(res.failures[0]?.message).toContain("TS2322");
    });

    it("parses ESLint / Biome output", () => {
      const raw = `
src/index.ts:15:3  error  'unusedVar' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (1 error, 0 warnings)
`;
      const res = parseEslintBiomeOutput(raw);
      expect(res.parser).toBe("eslint/biome");
      expect(res.summary.errors).toBe(1);
      expect(res.failures[0]?.file).toBe("src/index.ts");
      expect(res.failures[0]?.line).toBe(15);
    });

    it("falls back to generic parser with exit code", () => {
      const res = parseGenericOutput("Unknown check failed completely", 1);
      expect(res.parser).toBe("generic");
      expect(res.summary.failed).toBe(1);
      expect(res.failures[0]?.message).toBe("Unknown check failed completely");
    });

    it("auto-detects parser via parseCheckOutput", () => {
      const vitestRes = parseCheckOutput("Tests 5 passed", 0, "npx vitest run");
      expect(vitestRes.parser).toBe("vitest");

      const pytestRes = parseCheckOutput("5 passed in 0.12s", 0, "pytest");
      expect(pytestRes.parser).toBe("pytest");
    });
  });

  describe("executeRunCheck Tool Execution", () => {
    it("contract has risk R2 and concurrencySafe false", () => {
      expect(runCheckContract.name).toBe("run_check");
      expect(runCheckContract.risk).toBe("R2");
      expect(runCheckContract.concurrencySafe).toBe(false);
    });

    it("returns status: not_configured when no command is found", async () => {
      const res = await executeRunCheck({ kind: "test" }, tmpDir);
      expect(res.ok).toBe(true);
      expect(res.data?.status).toBe("not_configured");
      expect(res.data?.command).toEqual([]);
      expect(res.data?.failures).toEqual([]);
    });

    it("executes a passing command cleanly returning status: passed", async () => {
      const res = await executeRunCheck({ kind: "test" }, tmpDir, {
        settingsCommands: {
          test: [process.execPath, "-e", "console.log('Tests: 3 passed, 3 total')"],
        },
      });

      expect(res.ok).toBe(true);
      expect(res.data?.status).toBe("passed");
      expect(res.data?.exitCode).toBe(0);
      expect(res.data?.summary.passed).toBe(3);
    });

    it("executes a failing command returning status: failed with parsed details", async () => {
      const res = await executeRunCheck({ kind: "test" }, tmpDir, {
        settingsCommands: {
          test: [
            process.execPath,
            "-e",
            "console.error('Tests 1 failed | 5 passed'); process.exit(1)",
          ],
        },
      });

      expect(res.ok).toBe(true);
      expect(res.data?.status).toBe("failed");
      expect(res.data?.exitCode).toBe(1);
      expect(res.data?.summary.failed).toBe(1);
      expect(res.data?.summary.passed).toBe(5);
    });

    it.runIf(process.platform === "win32")(
      "runs .cmd shims via cmd.exe and rejects cmd metacharacters in target (P02-T03)",
      async () => {
        const shim = path.join(tmpDir, "check.cmd");
        fs.writeFileSync(
          shim,
          ["@echo off", 'echo ran %1> "%~dp0marker.txt"', "exit /b 0", ""].join("\r\n"),
        );

        const ok = await executeRunCheck({ kind: "test", target: "safe-target" }, tmpDir, {
          settingsCommands: { test: [shim] },
        });
        expect(ok.data?.status).toBe("passed");
        expect(fs.readFileSync(path.join(tmpDir, "marker.txt"), "utf8")).toContain(
          "ran safe-target",
        );

        const bad = await executeRunCheck(
          { kind: "test", target: "x & echo pwned> pwned.txt" },
          tmpDir,
          { settingsCommands: { test: [shim] } },
        );
        // P08-T04: the target is now rejected before anything runs (the runner's own
        // UNSAFE_CMD_ARGUMENT check stays as a second layer, covered in sandbox tests).
        expect(bad.ok).toBe(false);
        expect(bad.code).toBe("INVALID_TARGET");
        expect(fs.existsSync(path.join(tmpDir, "pwned.txt"))).toBe(false);
      },
    );

    it("appends target argument when provided", async () => {
      const res = await executeRunCheck(
        { kind: "test", target: "packages/core/test/foo.test.ts" },
        tmpDir,
        {
          settingsCommands: {
            test: [process.execPath, "-e", "process.exit(0)"],
          },
        },
      );

      expect(res.ok).toBe(true);
      expect(res.data?.command).toContain("packages/core/test/foo.test.ts");
    });

    it("appends fix flag for lint autofix", async () => {
      const res = await executeRunCheck({ kind: "lint", fix: true }, tmpDir, {
        settingsCommands: {
          lint: [process.execPath, "-e", "process.exit(0)", "eslint"],
        },
      });

      expect(res.ok).toBe(true);
      expect(res.data?.command).toContain("--fix");
    });

    it("asks for confirmation if command is unconfirmed and confirmChecks is supplied", async () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ scripts: { test: "node -v" } }),
      );

      let promptCalled = false;
      const res = await executeRunCheck({ kind: "test" }, tmpDir, {
        confirmChecks: async (_cmd) => {
          promptCalled = true;
          return true; // user confirmed
        },
      });

      expect(promptCalled).toBe(true);
      expect(res.ok).toBe(true);
      expect(res.data?.status).toBe("passed");
    });

    it("rejects execution if user declines confirmation", async () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ scripts: { test: "node -v" } }),
      );

      const res = await executeRunCheck({ kind: "test" }, tmpDir, {
        confirmChecks: async () => false, // user declined
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe("CHECK_NOT_CONFIRMED");
    });
  });
});
