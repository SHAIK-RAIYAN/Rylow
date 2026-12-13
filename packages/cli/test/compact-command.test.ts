import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";

const SUMMARY = JSON.stringify({
  objective: "Ship the widget",
  currentState: "Midway",
  completed: [{ text: "Did early steps" }],
  nextActions: ["finish"],
});

class SummaryClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  constructor(private readonly fail = false) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    if (this.fail) throw new Error("connection reset");
    yield { type: "text.delta", text: SUMMARY };
  }
}

function ev<T extends RylowEvent["type"]>(
  session: string,
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session,
    agent: "main",
    type,
    data,
  } as RylowEvent;
}

describe("/compact uses a real model summarizer (P10-T01)", () => {
  let home: string;
  let workspace: string;
  const runtimes: Runtime[] = [];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmp-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmp-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    for (const rt of runtimes.splice(0)) await rt.dispose();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  async function boot(client: ModelClient): Promise<Runtime> {
    const rt = await createRuntime({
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
      modelClient: client,
      trusted: true,
    });
    runtimes.push(rt);
    return rt;
  }

  async function addTurns(rt: Runtime, n: number): Promise<void> {
    const id = rt.session.sessionId;
    for (let i = 1; i <= n; i++) {
      await rt.session.append(ev(id, "turn.started", { turnId: `turn_${i}` }));
      await rt.session.append(ev(id, "user.message", { text: `step ${i}` }));
      await rt.session.append(
        ev(id, "assistant.message", { content: [{ type: "text", text: `did ${i}` }] }),
      );
      await rt.session.append(ev(id, "turn.completed", { turnId: `turn_${i}`, status: "success" }));
    }
  }

  it("summarizes through the runtime model client and shortens the history", async () => {
    const client = new SummaryClient();
    const rt = await boot(client);
    await addTurns(rt, 6);
    const before = rt.session.getState().messages.length;
    const message = await rt.compactNow({ focus: "the widget" });
    expect(message).toContain("Context compacted");
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]?.toolChoice).toBe("none");
    expect(JSON.stringify(client.requests[0]?.messages)).toContain("the widget");
    expect(rt.session.getState().messages.length).toBeLessThan(before);
    expect(rt.session.getEvents().some((e) => e.type === "context.compacted")).toBe(true);
  });

  it("fails loudly and records nothing when the summarizer call fails", async () => {
    const rt = await boot(new SummaryClient(true));
    await addTurns(rt, 6);
    const before = rt.session.getState().messages.length;
    await expect(rt.compactNow({})).rejects.toThrow(/summarizer/i);
    expect(rt.session.getState().messages.length).toBe(before);
    expect(rt.session.getEvents().some((e) => e.type === "context.compacted")).toBe(false);
  });

  it("says so when there is nothing old enough to compact", async () => {
    const rt = await boot(new SummaryClient());
    await addTurns(rt, 1);
    expect(await rt.compactNow({})).toContain("Nothing to compact");
  });
});
