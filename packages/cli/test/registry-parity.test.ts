import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createFakeMcpServerScript } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHeadless } from "../src/headless/runner.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

describe("interactive and headless expose the same tools (P09-T07)", () => {
  let root: string;
  let home: string;
  let ws: string;
  const saved = { home: process.env.RYLOW_HOME };

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-parity-")));
    home = path.join(root, "home");
    ws = path.join(root, "ws");
    await fs.mkdir(home, { recursive: true });
    await fs.mkdir(ws, { recursive: true });
    const script = await createFakeMcpServerScript(path.join(root, "fake-mcp.mjs"));
    // Fake MCP server (stdio), web at defaults (keyless search on), LSP on with a server whose
    // command exists (node; never spawned here: servers start lazily and this test makes no
    // lsp_* call and no edits). The lsp_* tools only appear when a server is installed.
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({
        mcp: { servers: { fake: { type: "stdio", command: process.execPath, args: [script] } } },
        web: { enabled: true },
        lsp: {
          enabled: true,
          servers: {
            fake: { command: [process.execPath, "--stdio"], extensions: [".zz"], rootMarkers: [] },
          },
        },
      }),
    );
    process.env.RYLOW_HOME = home;
  });

  afterEach(async () => {
    if (saved.home === undefined) delete process.env.RYLOW_HOME;
    else process.env.RYLOW_HOME = saved.home;
    await new Promise((r) => setTimeout(r, 200));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });

  const sink = { write: () => true } as unknown as NodeJS.WritableStream;

  async function interactiveToolNames(): Promise<string[]> {
    const client = new ScriptedClient([{ text: "ok" }]);
    const { io } = createMockIo();
    const app = new InteractiveApp({
      workspaceRoot: ws,
      modelClient: client,
      model: "mock/echo",
      mode: "ask",
      trusted: true,
      io,
      plain: true,
    });
    await app.init();
    await app.runTurn("Inspect available tools.");
    app.exit(0);
    return (client.requests[0]?.tools ?? []).map((t) => t.name).sort();
  }

  async function headlessToolNames(): Promise<string[]> {
    const client = new ScriptedClient([{ text: "ok" }]);
    const result = await runHeadless({
      prompt: "Inspect available tools.",
      workspaceRoot: ws,
      model: "mock/echo",
      mode: "ask",
      modelClient: client,
      io: { stdout: sink, stderr: sink },
    });
    expect(result.exitCode).toBe(0);
    return (client.requests[0]?.tools ?? []).map((t) => t.name).sort();
  }

  it("produce the same tool name set, including the integrations", async () => {
    // update_settings changes the running app (theme, mode) and needs the person at the screen,
    // so only the interactive app has it.
    const interactive = (await interactiveToolNames()).filter((n) => n !== "update_settings");
    const headless = await headlessToolNames();
    expect(interactive).toEqual(headless);

    const builtins = createDefaultToolRegistry()
      .list()
      .map((t) => t.contract.name);
    expect(builtins.length).toBeGreaterThanOrEqual(21);
    for (const name of [
      ...builtins,
      "web_fetch",
      "web_search",
      "mcp__fake__echo",
      "lsp_diagnostics",
    ]) {
      expect(headless, `missing ${name}`).toContain(name);
    }
  });
});
