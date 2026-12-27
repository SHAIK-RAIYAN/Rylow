import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  CredentialManager,
  type KeyringAdapter,
  type ModelClient,
  type StreamEvent,
} from "@rylow/ai";
import type { ContentBlock } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHeadless } from "../src/headless/runner.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { wireCredentialRedaction } from "../src/runtime/bootstrap.js";

const CANARY = "sk-CANARY-123";

const noKeyring: KeyringAdapter = {
  isAvailable: async () => false,
  getPassword: async () => null,
  setPassword: async () => undefined,
  deletePassword: async () => false,
};

class Scripted implements ModelClient {
  private turn = 0;
  constructor(
    private readonly turns: Array<{
      text?: string;
      calls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }>,
  ) {}
  async *stream(): AsyncIterable<StreamEvent> {
    const t = this.turns[this.turn++] ?? { text: "done" };
    yield { type: "start", model: "mock-model" };
    if (t.text) yield { type: "text.delta", text: t.text };
    const content: ContentBlock[] = [];
    if (t.text) content.push({ type: "text", text: t.text });
    for (const c of t.calls ?? []) {
      content.push({ type: "tool_call", id: c.id, name: c.name, args: c.args });
    }
    yield {
      type: "end",
      stopReason: t.calls?.length ? "tool_use" : "end_turn",
      message: { role: "assistant", content },
    };
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

describe("canary secret never leaves the process (P08-T06)", () => {
  let home: string;
  let ws: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-canary-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-canary-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("a key from the credential store is absent from events.jsonl, NDJSON, tool output and logs", async () => {
    // 1. The key lives only in the credential store (file fallback).
    const creds = new CredentialManager({ rylowHome: home, keyring: noKeyring });
    await creds.store("openai", CANARY, { preferFile: true });

    // 2. A workspace file leaks it (as a .env-style config would), alongside a helper script
    //    executed by the shell tool (running a workspace script is R2, unlike inline `node -e` R3).
    await fs.writeFile(path.join(ws, "notes.txt"), `token=${CANARY}\n`, "utf8");
    await fs.writeFile(
      path.join(ws, "print-notes.cjs"),
      'const txt = require("node:fs").readFileSync("notes.txt","utf8"); process.stdout.write(txt); process.stderr.write("err:" + txt);\n',
      "utf8",
    );

    // 3. Resolving the credential (what building the model client does) registers it with
    //    the redactor; the runtime wires that up at startup.
    wireCredentialRedaction();
    const resolved = await creds.resolve("openai");
    expect(resolved?.value).toBe(CANARY);

    const client = new Scripted([
      {
        calls: [
          { id: "r1", name: "read_file", args: { path: "notes.txt" } },
          {
            id: "s1",
            name: "shell",
            args: {
              command: [process.execPath, "print-notes.cjs"],
              description: "print notes",
            },
          },
        ],
      },
      { text: "Finished reading the notes." },
    ]);

    let stdout = "";
    let stderr = "";
    const result = await runHeadless({
      prompt: "read the notes",
      workspaceRoot: ws,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      json: true,
      yes: true,
      mode: "auto",
      io: {
        stdout: {
          write: (d: string) => {
            stdout += d;
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        stderr: {
          write: (d: string) => {
            stderr += d;
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        env: { ...process.env, RYLOW_HOME: home },
      },
    });
    expect(result.exitCode).toBe(0);

    // The session really ran both tools to completion and actively redacted the canary.
    const events = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; data?: Record<string, unknown> });
    const completed = events.filter((e) => e.type === "tool.completed");
    expect(completed.some((e) => e.data?.name === "read_file" && e.data?.ok === true)).toBe(true);
    expect(completed.some((e) => e.data?.name === "shell" && e.data?.ok === true)).toBe(true);
    expect(stdout).toContain("[REDACTED:OPENAI_CREDENTIAL]");

    const b64 = Buffer.from(CANARY).toString("base64");
    const leaks = (text: string): boolean => text.includes(CANARY) || text.includes(b64);
    expect(leaks(stdout)).toBe(false);
    expect(leaks(stderr)).toBe(false);

    // Everything persisted under RYLOW_HOME (events.jsonl, logs) except the credential
    // store itself, and the workspace's .rylow folder.
    const files = [...(await walk(home)), ...(await walk(path.join(ws, ".rylow")).catch(() => []))];
    const sessionFiles = files.filter((f) => path.basename(f) !== "credentials.json");
    expect(sessionFiles.some((f) => f.endsWith("events.jsonl"))).toBe(true);
    for (const f of sessionFiles) {
      expect(leaks(await fs.readFile(f, "utf8")), `leak in ${f}`).toBe(false);
    }
  });

  it("still blocks inline R3 interpreter shell execution under --yes without relaxing security policy", async () => {
    const client = new Scripted([
      {
        calls: [
          {
            id: "s1",
            name: "shell",
            args: {
              command: `${process.execPath} -e "process.stdout.write('hello')"`,
              description: "inline script",
            },
          },
        ],
      },
      { text: "Blocked." },
    ]);

    let stdout = "";
    let stderr = "";
    const result = await runHeadless({
      prompt: "run inline script",
      workspaceRoot: ws,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      json: true,
      yes: true,
      mode: "auto",
      io: {
        stdout: {
          write: (d: string) => {
            stdout += d;
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        stderr: {
          write: (d: string) => {
            stderr += d;
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        env: { ...process.env, RYLOW_HOME: home },
      },
    });
    expect(result.exitCode).toBe(6);
    expect(stdout).toContain("POLICY_DENIED");
    // Where an OS sandbox is active (macOS, Linux) Rylow prints one known notice
    // that the network allowlist is not enforced yet (KI-008); nothing else may
    // reach stderr.
    const unexpected = stderr
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "" && !l.startsWith("Warning: sandbox.network=allowlist"));
    expect(unexpected).toEqual([]);
  });
});
