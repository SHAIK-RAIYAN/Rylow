import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  defaultRegistry,
  ModelCatalog,
  type ModelClient,
  type ModelInfo,
  type NormalizedRequest,
  type StreamEvent,
} from "@rylow/ai";
import { createModelReviewer } from "@rylow/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

const MODEL: ModelInfo = {
  id: "mock/model",
  ref: "mock/model",
  name: "mock",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 100000,
  maxOutput: 8000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

/** Scripted reviewer model: one fixed answer, records every request. */
class ReviewClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  constructor(private readonly answer: string) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    yield { type: "start", model: req.model.id };
    yield { type: "text.delta", text: this.answer };
    yield { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text: this.answer }] },
    };
  }
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] });

function makeState(workspaceRoot: string, client: ModelClient, model = "mock/model") {
  const state = {
    workspaceRoot,
    sessionId: "ses_review",
    session: null as unknown as InteractiveState["session"],
    model,
    mode: "ask",
    isRunning: false,
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: { text: "", cursor: 0 },
    approvalPrompt: null,
    status: { model, mode: "ask", contextPercent: 0 },
    costUsd: 0,
    totalTokens: 0,
    review: {
      reviewerFn: createModelReviewer({
        modelClient: client,
        modelInfoFor: (ref) => ({ ...MODEL, id: ref, ref }),
      }),
      catalog: new ModelCatalog({ registry: defaultRegistry }),
    },
  } as unknown as InteractiveState;
  return state;
}

describe("/review slash command runs real model reviews (P11-T06)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-cmd-"));
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "core.autocrlf", "false");
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init", "--no-gpg-sign");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("reviews tracked and untracked changes with the current model and reports path:line", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 2;\n");
    await fs.writeFile(path.join(dir, "b.ts"), "export const b = eval(input);\n");
    const client = new ReviewClient(
      JSON.stringify({
        summary: "eval on input",
        findings: [
          {
            severity: "critical",
            file: "b.ts",
            line: 1,
            claim: "eval of untrusted input allows code execution",
            evidence: "eval(input)",
          },
        ],
      }),
    );
    const res = await executeSlashCommand("/review", makeState(dir, client));
    expect(res.handled).toBe(true);
    expect(res.message).toContain("b.ts:1");
    expect(res.message).toContain("eval of untrusted input allows code execution");
    expect(res.message).toContain("Parallel Code Review (mock/model)");
    // One call, with the current model, covering both the edited and the new file.
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]?.model.id).toBe("mock/model");
    const prompt = JSON.stringify(client.requests[0]?.messages);
    expect(prompt).toContain("export const a = 2;");
    expect(prompt).toContain("eval(input)");
  });

  it("says there is nothing to review when the tree is clean, without calling a model", async () => {
    const client = new ReviewClient("{}");
    const res = await executeSlashCommand("/review", makeState(dir, client));
    expect(res.message).toContain("No changes to review");
    expect(client.requests).toHaveLength(0);
  });

  it("never reports a clean review when the model's answer is unusable", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 3;\n");
    const res = await executeSlashCommand("/review", makeState(dir, new ReviewClient("LGTM")));
    expect(res.message).toContain("Review failed");
    expect(res.message).not.toContain("No issues");
  });

  it("without a configured reviewer it says nothing was reviewed instead of passing", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 3;\n");
    const state = makeState(dir, new ReviewClient("{}"));
    state.review = undefined;
    const res = await executeSlashCommand("/review", state);
    expect(res.message).toContain("NO_REVIEWER");
  });

  it("--models runs each named model (no stale built-in defaults) and the main model is the default", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 4;\n");
    const client = new ReviewClient(JSON.stringify({ summary: "fine", findings: [] }));
    const state = makeState(dir, client);
    await executeSlashCommand("/review --models mock/one,mock/two", state);
    expect(client.requests).toHaveLength(2);
    const defaults = new ReviewClient(JSON.stringify({ summary: "fine", findings: [] }));
    await executeSlashCommand("/review", makeState(dir, defaults, "mock/main"));
    expect(defaults.requests.map((r) => r.model.id)).toEqual(["mock/main"]);
    expect(client.requests.map((r) => r.model.id).sort()).toEqual(["mock/one", "mock/two"]);
  });
});
