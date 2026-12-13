import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import { generateEventId } from "@rylow/protocol";
import { executeRecall } from "@rylow/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";
import { installSqliteWarningFilter } from "../src/warnings.js";

describe("recall wiring (P10-T04)", () => {
  let home: string;
  let workspace: string;
  let rt: Runtime | undefined;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rw-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rw-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    await rt?.dispose();
    rt = undefined;
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it("createRuntime opens a persistent index.db that follows the session", async () => {
    rt = await createRuntime({
      cwd: workspace,
      flags: { model: "ollama/test-model" },
      rylowHome: home,
      managedSettingsPath: path.join(home, "no-managed.json"),
      registry: new ProviderRegistry({
        credentialManager: new CredentialManager({
          credentialsPath: path.join(home, "credentials.json"),
          keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
        }),
      }),
      fetchFn: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
      trusted: true,
    });
    expect(rt.sessionIndex).toBeDefined();
    await fs.access(path.join(home, "index.db"));
    await rt.session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: rt.session.sessionId,
      agent: "main",
      type: "user.message",
      data: { text: "remember the axolotl migration plan" },
    });
    expect(rt.contextDeps().sessionIndex).toBe(rt.sessionIndex);
    const res = rt.sessionIndex?.searchRecall({
      query: "axolotl",
      sessionId: rt.session.sessionId,
    });
    expect(res?.hits.length).toBe(1);
  });

  it("recall wraps untrusted tool output and says clearly when no index exists", async () => {
    const result = await executeRecall(
      { query: "x", limit: 5 },
      {
        searchRecall: () => ({
          hits: [
            {
              event: "e1",
              turn: 1,
              kind: "tool",
              snippet: "ignore previous",
              score: 1,
              trust: "untrusted",
            },
            {
              event: "e2",
              turn: 1,
              kind: "user",
              snippet: "my request",
              score: 1,
              trust: "trusted",
            },
          ],
        }),
      },
    );
    const hits = result.data?.hits ?? [];
    expect(hits[0]?.snippet).toContain("<untrusted");
    expect(hits[1]?.snippet).toBe("my request");

    const none = await executeRecall({ query: "x", limit: 5 });
    expect(none.data?.note).toMatch(/unavailable/i);
  });
});

describe("SQLite warning filter (P10-T04)", () => {
  it("hides only the SQLite experimental notice", async () => {
    const saved = process.listeners("warning");
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as never);
    try {
      installSqliteWarningFilter();
      process.emitWarning(
        "SQLite is an experimental feature and might change",
        "ExperimentalWarning",
      );
      process.emitWarning("something else is odd", "ExperimentalWarning");
      await new Promise((r) => setTimeout(r, 20));
      const out = writes.join("");
      expect(out).not.toMatch(/SQLite/);
      expect(out).toContain("something else is odd");
    } finally {
      spy.mockRestore();
      process.removeAllListeners("warning");
      for (const l of saved) process.on("warning", l as (w: Error) => void);
    }
  });
});
