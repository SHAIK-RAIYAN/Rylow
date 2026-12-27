import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { PolicyEngine } from "../src/policy/engine.js";
import { matchesPathPattern, pathsOf } from "../src/policy/paths.js";
import { ApprovalRuleManager } from "../src/policy/rules.js";
import type { PolicyInput, PolicyRule } from "../src/policy/types.js";

const engine = new PolicyEngine();

function call(
  tool: string,
  args: unknown,
  rules: PolicyRule[],
  extra: Partial<PolicyInput> = {},
): ReturnType<PolicyEngine["evaluate"]> {
  return engine.evaluate({
    tool,
    args,
    risk: "R2",
    mode: "ask",
    workspace: { root: "/repo", trusted: true },
    rules,
    ...extra,
  });
}

describe("pathsOf (CORE-POLICY-04)", () => {
  it("reads every path-carrying argument shape", () => {
    expect(pathsOf({ from: "a", to: "b" })).toEqual(["a", "b"]);
    expect(pathsOf({ items: [{ path: "x" }, { path: "y" }] })).toEqual(["x", "y"]);
    expect(pathsOf({ patch: "*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch" })).toEqual(
      ["src/a.ts"],
    );
    expect(pathsOf({ patch: "--- a/x.ts\n+++ b/x.ts\n@@" })).toEqual(["x.ts", "x.ts"]);
  });

  it("normalizes ./ and .. and supports globs", () => {
    expect(matchesPathPattern("src/a.ts", "./src/a.ts")).toBe(true);
    expect(matchesPathPattern("src/a.ts", "src/x/../a.ts")).toBe(true);
    expect(matchesPathPattern("src/**/*.ts", "src/a/b/c.ts")).toBe(true);
    expect(matchesPathPattern("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(matchesPathPattern("secrets/*", "secrets/x")).toBe(true);
    expect(matchesPathPattern("secrets/*", "secretsfoo")).toBe(false);
  });
});

describe("path deny rules see every tool's paths (CORE-POLICY-04)", () => {
  const deny: PolicyRule[] = [{ effect: "deny", tool: "*", path: "secrets/*", scope: "user" }];

  it("denies move_path, read_many and apply_patch touching a denied path", () => {
    expect(call("move_path", { from: "a.txt", to: "secrets/a.txt" }, deny).effect).toBe("deny");
    expect(
      call("read_many", { items: [{ path: "ok.ts" }, { path: "secrets/k" }] }, deny).effect,
    ).toBe("deny");
    const patch = "*** Begin Patch\n*** Add File: secrets/new.txt\n+x\n*** End Patch";
    expect(call("apply_patch", { patch }, deny).effect).toBe("deny");
    expect(call("read_file", { path: "./secrets/k" }, deny).effect).toBe("deny");
  });

  it("blocks the credential store through any path argument", () => {
    const r = call("move_path", { from: ".rylow/credentials.json", to: "x" }, []);
    expect(r.code).toBe("CREDENTIAL_PROTECTED");
    const r2 = call("read_many", { items: [{ path: "./.rylow/../.rylow/credentials.json" }] }, []);
    expect(r2.code).toBe("CREDENTIAL_PROTECTED");
  });
});

describe("argv-array shell commands (CROSS-CUTTING-03)", () => {
  it("applies deny rules and the credential guards to argv arrays", () => {
    const deny: PolicyRule[] = [{ effect: "deny", tool: "shell", pattern: "curl*", scope: "user" }];
    expect(call("shell", { command: ["curl", "http://x"] }, deny).effect).toBe("deny");
    expect(call("shell", { command: ["cat", ".env"] }, []).code).toBe("CREDENTIAL_PROTECTED");
    expect(call("shell", { command: ["cat", ".rylow/credentials.json"] }, []).code).toBe(
      "CREDENTIAL_PROTECTED",
    );
  });

  it("guards glob reads of the credential store", () => {
    expect(call("shell", { command: "cat ~/.rylow/*" }, []).code).toBe("CREDENTIAL_PROTECTED");
  });
});

describe("pwsh segmentation (CORE-POLICY-02)", () => {
  const allow: PolicyRule[] = [
    { effect: "allow", tool: "shell", pattern: "npm test*", scope: "user" },
  ];
  it("does not let a backslash hide a pwsh statement separator", () => {
    const r = engine.evaluate({
      tool: "shell",
      args: { command: "npm test \\; Remove-Item -Recurse -Force src" },
      risk: "R2",
      mode: "ask",
      workspace: { root: "/repo", trusted: true },
      rules: allow,
    });
    // On Windows the host dialect is pwsh: `;` splits. On POSIX `\;` is a literal argument.
    expect(r.effect).toBe(process.platform === "win32" ? "ask" : "allow");
  });
  it("treats a parenthesised argument as a hidden command", () => {
    expect(call("shell", { command: "npm test (Remove-Item x)" }, allow).effect).toBe("ask");
  });
});

describe("OS sandbox relaxation (CROSS-CUTTING-05)", () => {
  const sandbox = { active: true, kind: "bwrap", network: "off" } as const;
  it("auto-allows R2 for shell but not for MCP or web tools", () => {
    const base = { mode: "auto" as const, sandbox };
    expect(call("shell", { command: "npm test" }, [], base).effect).toBe("allow");
    expect(call("mcp__db__write", {}, [], base).effect).toBe("ask");
    expect(call("web_fetch", { url: "https://a.example" }, [], base).effect).toBe("ask");
  });
});

describe("approve-for-session narrowing (CORE-POLICY-01)", () => {
  it("narrows a delete_path approval to that path and never auto-allows R3 tool-wide", async () => {
    const mgr = new ApprovalRuleManager();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-b5-"));
    const res = await mgr.resolveDecision({
      decision: "session",
      tool: "delete_path",
      args: { path: "tmp/a.txt" },
      risk: "R3",
      workspaceRoot: root,
    });
    expect(res.rule?.path).toBe("tmp/a.txt");
    const rules = mgr.getSessionRules();
    const other = call("delete_path", { path: ".", recursive: true }, rules, { risk: "R3" });
    expect(other.effect).toBe("ask");
    const same = call("delete_path", { path: "./tmp/a.txt" }, rules, { risk: "R3" });
    expect(same.effect).toBe("allow");
  });

  it("narrows web_fetch to the approved host", async () => {
    const mgr = new ApprovalRuleManager();
    const res = await mgr.resolveDecision({
      decision: "session",
      tool: "web_fetch",
      args: { url: "https://docs.example.com/a" },
      risk: "R2",
      workspaceRoot: os.tmpdir(),
    });
    expect(res.rule?.domain).toBe("docs.example.com");
    const rules = mgr.getSessionRules();
    expect(call("web_fetch", { url: "https://docs.example.com/b" }, rules).effect).toBe("allow");
    expect(call("web_fetch", { url: "https://evil.example.net/b" }, rules).effect).toBe("ask");
  });

  it("a broad session rule never auto-allows R3", () => {
    const rules: PolicyRule[] = [{ effect: "allow", tool: "write_file", scope: "session" }];
    expect(call("write_file", { path: ".env" }, rules, { risk: "R3" }).effect).toBe("ask");
  });
});

describe("rule matching details (CORE-POLICY-05/08/09/10)", () => {
  it("an ask rule beats a matching allow rule", () => {
    const rules: PolicyRule[] = [
      { effect: "allow", tool: "shell", pattern: "git*", scope: "user" },
      { effect: "ask", tool: "shell", pattern: "git push*", scope: "user" },
    ];
    expect(call("shell", { command: "git push origin" }, rules).effect).toBe("ask");
    expect(call("shell", { command: "git status" }, rules).effect).toBe("allow");
  });

  it("deny rules ignore command case", () => {
    const deny: PolicyRule[] = [{ effect: "deny", tool: "shell", pattern: "curl*", scope: "user" }];
    expect(call("shell", { command: "CURL http://x" }, deny).effect).toBe("deny");
  });

  it("domain rules support *.example.com", () => {
    const rules: PolicyRule[] = [
      { effect: "allow", tool: "web_fetch", domain: "*.example.com", scope: "user" },
    ];
    expect(call("web_fetch", { url: "https://docs.example.com/x" }, rules).effect).toBe("allow");
    expect(call("web_fetch", { url: "https://example.org/x" }, rules).effect).toBe("ask");
  });

  it("always-allow does not generalise npm run", async () => {
    const { generalizeCommandPattern } = await import("../src/policy/rules.js");
    expect(generalizeCommandPattern("npm run deploy --prod")).toBe("npm run deploy --prod");
    expect(generalizeCommandPattern("npm test --watch")).toBe("npm test*");
  });
});
