import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  CredentialManager,
  MockKeyringAdapter,
  type ModelClient,
  type NormalizedRequest,
  ProviderRegistry,
  type StreamEvent,
} from "@rylow/ai";
import { runAgent } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";

type Turn = { text?: string; toolCalls?: Array<{ id: string; name: string; args: object }> };

/** Scripted model that picks a script by a marker in the first user message. */
class RoutedClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  private readonly used = new Map<string, number>();
  constructor(private readonly scripts: Record<string, Turn[]>) {}

  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const firstUser = req.messages
      .find((m) => m.role === "user")
      ?.content.map((b) => (b.type === "text" ? b.text : ""))
      .join(" ");
    const key = Object.keys(this.scripts).find((k) => firstUser?.includes(k)) ?? "";
    const i = this.used.get(key) ?? 0;
    this.used.set(key, i + 1);
    const turn = this.scripts[key]?.[i] ?? { text: "Done." };
    yield { type: "start", model: req.model.id };
    if (turn.text) yield { type: "text.delta", text: turn.text };
    yield { type: "usage", usage: { inputTokens: 50, outputTokens: 10 } };
    const content: ContentBlock[] = [];
    if (turn.text) content.push({ type: "text", text: turn.text });
    for (const tc of turn.toolCalls ?? [])
      content.push({
        type: "tool_call",
        id: tc.id,
        name: tc.name,
        args: tc.args as Record<string, unknown>,
      });
    yield {
      type: "end",
      stopReason: turn.toolCalls?.length ? "tool_use" : "end_turn",
      message: { role: "assistant", content },
    };
  }
}

const answer = (summary: string, evidence: string) =>
  JSON.stringify({
    status: "completed",
    summary,
    findings: [{ claim: summary, evidence: [evidence], confidence: "high" }],
    assumptions: [],
    risks: [],
  });

describe("subagent wiring in createRuntime (P11-T03)", () => {
  let home: string;
  let workspace: string;
  let rt: Runtime | undefined;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sa-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sa-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    await fs.writeFile(path.join(workspace, "alpha.txt"), "alpha package\n");
    await fs.writeFile(path.join(workspace, "beta.txt"), "beta package\n");
  });
  afterEach(async () => {
    await rt?.dispose();
    rt = undefined;
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const make = (client: ModelClient) =>
    createRuntime({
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

  it("registers delegate, agent_wait and agent_cancel and builds an orchestrator", async () => {
    rt = await make(new RoutedClient({}));
    expect(rt.orchestrator).toBeDefined();
    for (const name of ["delegate", "agent_wait", "agent_cancel"]) {
      expect(rt.toolRegistry.has(name)).toBe(true);
    }
    expect(rt.orchestrator?.getSettings()).toMatchObject({
      maxConcurrent: 3,
      maxDepth: 1,
      maxPerTask: 6,
      maxPerSession: 30,
    });
    expect(rt.systemPrompt).toContain("delegate");
  });

  it("registers nothing when settings.agents.enabled is false", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ agents: { enabled: false } }),
    );
    rt = await make(new RoutedClient({}));
    expect(rt.orchestrator).toBeUndefined();
    expect(rt.toolRegistry.has("delegate")).toBe(false);
  });

  it("delegates two readers end to end with real read_file and no shell for children", async () => {
    const client = new RoutedClient({
      "PARENT-GO": [
        {
          toolCalls: [
            {
              id: "del1",
              name: "delegate",
              args: {
                agents: [
                  { role: "explore", task: "ALPHA-TASK summarize alpha.txt" },
                  { role: "explore", task: "BETA-TASK summarize beta.txt" },
                ],
              },
            },
          ],
        },
        { text: "merged both summaries" },
      ],
      "ALPHA-TASK": [
        {
          toolCalls: [
            { id: "a1", name: "read_file", args: { path: "alpha.txt" } },
            { id: "a2", name: "shell", args: { command: "echo hi" } },
          ],
        },
        { text: answer("alpha is a package", "alpha.txt:1") },
      ],
      "BETA-TASK": [
        { toolCalls: [{ id: "b1", name: "read_file", args: { path: "beta.txt" } }] },
        { text: answer("beta is a package", "beta.txt:1") },
      ],
    });
    rt = await make(client);
    const outcome = await runAgent(
      {
        prompt: "PARENT-GO",
        projectRoot: rt.workspaceRoot,
        session: rt.session,
        model: rt.model,
        modelInfo: rt.modelInfo,
        mode: "ask",
        systemPrompt: rt.systemPrompt,
      },
      {
        modelClient: client,
        toolRegistry: rt.toolRegistry,
        sessionStore: rt.session,
        orchestrator: rt.orchestrator,
      },
    );
    expect(outcome.status).toBe("done");
    const delegateResult = JSON.stringify(
      rt.session
        .getState()
        .messages.flatMap((m) => m.content)
        .find((b) => b.type === "tool_result" && b.toolCallId === "del1"),
    );
    expect(delegateResult).toContain("alpha is a package");
    expect(delegateResult).toContain("beta is a package");

    const agents = rt.orchestrator?.listAgents() ?? [];
    expect(agents).toHaveLength(2);
    for (const a of agents) {
      await fs.access(path.join(rt.session.sessionDir, "agents", a.id, "events.jsonl"));
    }
    // The child that asked for shell was refused (plan mode, and the tool is not in its registry).
    const alphaEvents = await fs.readFile(
      path.join(
        rt.session.sessionDir,
        "agents",
        agents.find((a) => a.task.startsWith("ALPHA"))?.id ?? "",
        "events.jsonl",
      ),
      "utf8",
    );
    expect(alphaEvents).toContain("POLICY_DENIED");
    // Real file content reached the child through the real read_file tool.
    expect(alphaEvents).toContain("alpha package");
  });
});
