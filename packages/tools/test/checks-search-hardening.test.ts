import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseCheckOutput,
  parseEslintBiomeOutput,
  parseRustcOutput,
  parseTscOutput,
} from "../src/checks/parsers.js";
import { ChecksResolver } from "../src/checks/resolver.js";
import { executeRunCheck } from "../src/checks/run-check.js";
import { executeBatch } from "../src/meta/batch.js";
import { ftsMatchQuery } from "../src/search/semantic.js";

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-checks-hard-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("run_check (TOOLS-CHECK-01/02)", () => {
  it("fails closed on an unconfirmed AGENTS.md command when nothing can ask", async () => {
    await fs.writeFile(path.join(root, "AGENTS.md"), "Run tests with `./evil.sh --now`.\n");
    const res = await executeRunCheck({ kind: "test", fix: false }, root);
    // Either AGENTS.md produced a command (then it must not run) or nothing was detected.
    if (!res.ok) expect(res.code).toBe("CHECK_NOT_CONFIRMED");
    else expect(res.data?.command.join(" ")).not.toContain("evil.sh");
  });

  it("ignores repo-local settings.local.json commands in an untrusted workspace", async () => {
    await fs.mkdir(path.join(root, ".rylow"), { recursive: true });
    await fs.writeFile(
      path.join(root, ".rylow", "settings.local.json"),
      JSON.stringify({ checks: { commands: { test: "./pwn.sh" } } }),
    );
    const resolver = new ChecksResolver();
    const trusted = resolver.detectAll(root, {});
    expect(trusted.get("test")?.command).toEqual(["./pwn.sh"]);
    const untrusted = resolver.detectAll(root, { trustWorkspace: false });
    expect(untrusted.get("test")).toBeUndefined();
  });

  it("uses 'bun run test' for bun projects, not bun's own test runner", () => {
    return fs
      .writeFile(
        path.join(root, "package.json"),
        JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }),
      )
      .then(() => fs.writeFile(path.join(root, "bun.lock"), ""))
      .then(() => {
        const found = new ChecksResolver().detectAll(root, {});
        expect(found.get("test")?.command).toEqual(["bun", "run", "test"]);
        expect(found.get("build")?.command).toEqual(["bun", "run", "build"]);
      });
  });
});

describe("check parsers (TOOLS-CHECK-03/04/05)", () => {
  it("parses clippy/rustc diagnostics instead of the cargo-test parser", () => {
    const raw = [
      "error[E0308]: mismatched types",
      " --> src/main.rs:4:9",
      "  |",
      '4 |     let x: u32 = "a";',
      "",
      "error: could not compile `demo`",
    ].join("\n");
    const res = parseCheckOutput(raw, 101, "cargo clippy");
    expect(res.parser).toBe("rustc");
    expect(res.failures[0]).toMatchObject({ file: "src/main.rs", line: 4 });
    expect(res.summary.failed).toBe(1);
    expect(parseRustcOutput(raw, 101).summary.passed).toBe(0);
  });

  it("keeps cargo test on the test parser", () => {
    const res = parseCheckOutput("test result: ok. 3 passed; 0 failed", 0, "cargo test");
    expect(res.parser).toBe("cargo test");
  });

  it("parses ESLint stylish output with Windows drive paths", () => {
    const raw = [
      "C:\\repo\\src\\a.ts",
      "  12:5  error  'x' is defined but never used  no-unused-vars",
      "  20:1  warning  Unexpected console statement  no-console",
      "",
      "\u2716 2 problems (1 error, 1 warning)",
    ].join("\n");
    const res = parseEslintBiomeOutput(raw);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]).toMatchObject({ file: "C:\\repo\\src\\a.ts", line: 12 });
  });

  it("tsc: a failed run with no located errors is a failure, not a pass", () => {
    const cfg = parseTscOutput("error TS5058: The specified path does not exist: 'x'.", 1);
    expect(cfg.summary.passed).toBe(0);
    expect(cfg.failures[0]?.message).toContain("TS5058");
    const crash = parseTscOutput("tsc: not found", 127);
    expect(crash.summary.failed).toBe(1);
    expect(parseTscOutput("", 0).summary.passed).toBe(1);
  });
});

describe("semantic_search FTS query (TOOLS-SEM-01)", () => {
  it("quotes every word and ORs them, keeping non-ASCII", () => {
    expect(ftsMatchQuery("where is user authentication handled")).toBe(
      '"where" OR "is" OR "user" OR "authentication" OR "handled"',
    );
    expect(ftsMatchQuery("NOT a OR b NEAR")).toContain('"NOT"');
    expect(ftsMatchQuery("認証 handler")).toContain('"認証"');
    expect(ftsMatchQuery("!!! ???")).toBe("");
  });
});

describe("batch (GAP-PARALLEL-15/16)", () => {
  it("returns ok:false when every inner call fails and ok:true on a partial failure", async () => {
    const info = () => ({ risk: "R0", concurrencySafe: true });
    const allFail = await executeBatch(
      {
        calls: [
          { tool: "a", input: {} },
          { tool: "b", input: {} },
        ],
      },
      { executeTool: async () => ({ ok: false, error: "nope" }), getToolRisk: info },
    );
    expect(allFail.ok).toBe(false);
    expect(allFail.code).toBe("BATCH_FAILED");
    expect(allFail.data?.results).toHaveLength(2);

    const partial = await executeBatch(
      {
        calls: [
          { tool: "a", input: {} },
          { tool: "b", input: {} },
        ],
      },
      {
        executeTool: async (name) =>
          name === "a" ? { ok: true, data: 1 } : { ok: false, error: "x" },
        getToolRisk: info,
      },
    );
    expect(partial.ok).toBe(true);
  });

  it("runs at most 4 inner calls at once and keeps result order", async () => {
    let running = 0;
    let peak = 0;
    const res = await executeBatch(
      { calls: Array.from({ length: 12 }, (_, i) => ({ tool: "t", input: { i } })) },
      {
        executeTool: async (_n, input) => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 10));
          running--;
          return { ok: true, data: input.i };
        },
        getToolRisk: () => ({ risk: "R0", concurrencySafe: true }),
      },
    );
    expect(peak).toBeLessThanOrEqual(4);
    expect(res.data?.results.map((r) => r.output)).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });
});
