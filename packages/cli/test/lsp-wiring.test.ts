import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { SessionStore } from "@rylow/core";
import { LspClient, LspFramer, type LspServerConfig } from "@rylow/integrations";
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolRegistry } from "../src/runtime/tools.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-lspw-")));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const session = {} as SessionStore;
const ctx = () =>
  ({ session, signal: new AbortController().signal, callId: "c", projectRoot: dir }) as never;

function settings(lsp: Record<string, unknown> = {}): Settings {
  return settingsSchema.parse({ ...DEFAULT_SETTINGS, lsp: { ...DEFAULT_SETTINGS.lsp, ...lsp } });
}

/** A scripted language server: answers initialize and publishes diagnostics on didOpen/didChange. */
function scriptedSpawn(counter: { spawns: number }, diagnostics: unknown[]) {
  return async (_name: string, _cfg: LspServerConfig, root: string) => {
    counter.spawns++;
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const server: LspFramer = new LspFramer(clientToServer, serverToClient, (msg) => {
      if (msg.method === "initialize") {
        server.write({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });
      } else if (msg.method === "shutdown") {
        server.write({ jsonrpc: "2.0", id: msg.id, result: null });
      } else if (msg.method === "textDocument/didOpen" || msg.method === "textDocument/didChange") {
        const uri = (msg.params as { textDocument: { uri: string } }).textDocument.uri;
        server.write({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics },
        });
      } else if (msg.method === "textDocument/documentSymbol") {
        server.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: [
            {
              name: "Thing",
              kind: 5,
              range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
              selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
            },
          ],
        });
      }
    });
    return new LspClient(serverToClient, clientToServer, { workspaceRoot: root });
  };
}

const DIAGS = [
  {
    range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } },
    severity: 1,
    code: "TS2322",
    message: "Type 'number' is not assignable to type 'string'.",
  },
  {
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } },
    severity: 2,
    code: "TS6133",
    message: "'unused' is declared but never read.",
  },
];

async function build(s: Settings, spawn?: ReturnType<typeof scriptedSpawn>) {
  const built = await createToolRegistry({
    workspaceRoot: dir,
    settings: s,
    session,
    env: {},
    onWarning: () => {},
    lspSpawnClientFn: spawn,
  });
  return built;
}

describe("LSP wiring (P09-T04)", () => {
  it("registers the four lsp tools (R0) and starts nothing at launch", async () => {
    const counter = { spawns: 0 };
    const built = await build(settings(), scriptedSpawn(counter, []));
    for (const n of ["lsp_diagnostics", "lsp_definition", "lsp_references", "lsp_symbols"]) {
      expect(built.registry.get(n)?.contract.risk).toBe("R0");
    }
    expect(counter.spawns).toBe(0);
    await built.dispose();
  });

  it("lsp.enabled=false registers no lsp tools", async () => {
    const built = await build(settings({ enabled: false }));
    expect(built.registry.has("lsp_diagnostics")).toBe(false);
    await built.dispose();
  });

  it("no language server installed: no lsp tools sent to the model (CLI-R06)", async () => {
    // env {} has no PATH, so none of the default servers is found; no test transport either.
    const none = await build(settings());
    expect(none.registry.has("lsp_diagnostics")).toBe(false);
    await none.dispose();
    // A server whose command exists (absolute path) brings them back.
    const one = await build(
      settings({
        servers: { fake: { command: [process.execPath], extensions: [".zz"], rootMarkers: [] } },
      }),
    );
    expect(one.registry.has("lsp_diagnostics")).toBe(true);
    await one.dispose();
  });

  it("lsp_diagnostics starts the server lazily once and returns parsed diagnostics", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "const x: string = 1;\nconst unused = 2;\n");
    const counter = { spawns: 0 };
    const built = await build(settings(), scriptedSpawn(counter, DIAGS));
    const tool = built.registry.get("lsp_diagnostics");
    const res = await tool?.execute({ path: "a.ts" }, ctx());
    expect(res?.ok).toBe(true);
    const data = res?.data as {
      diagnostics: Array<{ severity: string; code: string }>;
      content: string;
    };
    expect(data.diagnostics.map((d) => d.severity)).toEqual(["error", "warning"]);
    expect(data.diagnostics[0]?.code).toBe("TS2322");
    expect(data.content).toContain("a.ts:1:7 error TS2322");
    await tool?.execute({ path: "a.ts" }, ctx());
    expect(counter.spawns).toBe(1);
    await built.dispose();
  });

  it("lsp_symbols works through the scripted server", async () => {
    await fs.writeFile(path.join(dir, "b.ts"), "class Thing {}\n");
    const built = await build(settings(), scriptedSpawn({ spawns: 0 }, []));
    const res = await built.registry.get("lsp_symbols")?.execute({ path: "b.ts" }, ctx());
    expect((res?.data as { content: string } | undefined)?.content).toContain("class Thing");
    await built.dispose();
  });

  it("a missing server degrades to a clear message and is not retried", async () => {
    await fs.writeFile(path.join(dir, "c.ts"), "x\n");
    let calls = 0;
    const built = await build(settings(), (async () => {
      calls++;
      return null;
    }) as never);
    const run = () => built.registry.get("lsp_diagnostics")?.execute({ path: "c.ts" }, ctx());
    const first = await run();
    expect((first?.data as { content: string } | undefined)?.content).toContain(
      "No language server",
    );
    await run();
    expect(calls).toBe(1);
    await built.dispose();
  });

  it("rejects paths outside the workspace", async () => {
    const built = await build(settings(), scriptedSpawn({ spawns: 0 }, []));
    const res = await built.registry
      .get("lsp_diagnostics")
      ?.execute({ path: path.join(dir, "..", "outside.ts") }, ctx());
    expect(res?.ok).toBe(false);
    expect(res?.error).toContain("outside the workspace");
    await built.dispose();
  });

  it("appends errors only (max 10) to edit results when a server matches", async () => {
    const counter = { spawns: 0 };
    const many = Array.from({ length: 14 }, (_, i) => ({
      range: { start: { line: i, character: 0 }, end: { line: i, character: 1 } },
      severity: 1,
      code: `E${i}`,
      message: `bad ${i}`,
    })).concat(DIAGS.slice(1) as never);
    const built = await build(settings(), scriptedSpawn(counter, many));
    const res = await built.registry
      .get("write_file")
      ?.execute({ path: "d.ts", content: "let a = 1;\n" } as never, ctx());
    expect(res?.ok).toBe(true);
    const report = (res?.data as { diagnostics?: string } | undefined)?.diagnostics ?? "";
    expect(report.split("\n")).toHaveLength(10);
    expect(report).not.toContain("warning");
    expect(report).toContain("error E0 bad 0");
    expect(counter.spawns).toBe(1);

    // Non-matching file types never start a server or add diagnostics.
    const md = await built.registry
      .get("write_file")
      ?.execute({ path: "notes.md", content: "hi\n" } as never, ctx());
    expect(md).toBeDefined();
    expect((md?.data as { diagnostics?: string } | undefined)?.diagnostics).toBeUndefined();
    expect(counter.spawns).toBe(1);
    await built.dispose();
  });
});
