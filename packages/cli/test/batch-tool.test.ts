import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

/** P07-T07: batch validates inner inputs and cannot be used to get around policy. */
describe("batch tool input validation and policy (P07-T07)", () => {
  let workspace: string;
  let app: InteractiveApp;

  const batch = (id: string, calls: Array<{ tool: string; input: Record<string, unknown> }>) => ({
    toolCalls: [{ id, name: "batch", args: { calls } }],
  });

  beforeAll(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-batch-"));
    await fs.mkdir(path.join(workspace, "private"));
    await fs.writeFile(path.join(workspace, "a.ts"), "const foo = 1;\n");
    await fs.writeFile(path.join(workspace, "private", "p.txt"), "hidden foo\n");
    const client = new ScriptedClient([
      batch("b1", [{ tool: "grep", input: { pattern: "foo" } }]),
      { text: "searched" },
      batch("b2", [{ tool: "write_file", input: { path: "x.txt", content: "x" } }]),
      { text: "tried to write" },
      batch("b3", [{ tool: "grep", input: { pattern: "foo", maxResults: 0 } }]),
      { text: "bad input" },
      batch("b4", [{ tool: "read_file", input: { path: "private/p.txt" } }]),
      { text: "tried a denied read" },
    ]);
    const { io } = createMockIo();
    app = new InteractiveApp({
      workspaceRoot: workspace,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
    });
    await app.init();
  });

  afterAll(async () => {
    app.exit(0);
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const result = (id: string) =>
    app
      .getState()
      .session.getState()
      .messages.flatMap((m) => m.content)
      .find((b) => b.type === "tool_result" && b.toolCallId === id);

  it("applies schema defaults to inner calls (grep mode) and returns matches", async () => {
    await app.runTurn("search");
    const r = result("b1");
    expect(r?.type === "tool_result" && r.ok).toBe(true);
    expect(r?.type === "tool_result" && r.content).toContain("a.ts");
  });

  it("rejects a modifying tool inside batch", async () => {
    await app.runTurn("write");
    const r = result("b2");
    expect(r?.type === "tool_result" && r.ok).toBe(false);
    expect(r?.type === "tool_result" && r.content).toContain("POLICY_DENIED");
    expect(existsSync(path.join(workspace, "x.txt"))).toBe(false);
  });

  it("reports invalid inner input instead of running it", async () => {
    await app.runTurn("bad");
    const r = result("b3");
    expect(r?.type === "tool_result" && r.content).toContain("Invalid input for grep");
  });

  it("evaluates policy rules for every inner call", async () => {
    const runtime = (
      app as unknown as { runtime: { settings: { permissions: { rules: unknown[] } } } }
    ).runtime;
    runtime.settings.permissions.rules.push({
      effect: "deny",
      tool: "read_file",
      path: "private/*",
    });
    await app.runTurn("denied read");
    const r = result("b4");
    expect(r?.type === "tool_result" && r.ok).toBe(false);
    expect(r?.type === "tool_result" && r.content).not.toContain("hidden foo");
  });
});
