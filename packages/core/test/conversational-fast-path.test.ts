import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { PerfTrace } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RepoMapIndex } from "../src/context/repo-map.js";
import { runAgent } from "../src/loop/agent-runner.js";
import { classifyPromptIntent } from "../src/loop/conversational.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

describe("classifyPromptIntent & conversational fast path", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-conv-fp-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("classifies pure unambiguous greetings while keeping coding/task prompts on full agent path", () => {
    for (const g of ["HI", "hi", "Hello.", "Hey!", "Good morning.", "Thanks."]) {
      const res = classifyPromptIntent(g);
      expect(res.intent, g).toBe("greeting");
      expect(res.reply).toBeTruthy();
    }

    for (const coding of [
      "How are you?",
      "what's up",
      "hi how are you",
      "Hi, fix the authentication bug.",
      "Hello, inspect src/auth.ts.",
      "Hey, explain this repository's architecture.",
      "Hi, why is my build failing?",
      "Thanks, now implement the next feature.",
      "Find the authentication middleware and explain its error handling.",
      "Explain TypeScript mapped types.",
    ]) {
      expect(classifyPromptIntent(coding).intent, coding).toBe("coding");
    }

    expect(classifyPromptIntent("What is Rylow?").intent).toBe("conversational");
  });

  it("executes greeting fast path without calling repoMap or modelClient, preserves session history, and supports follow-up coding turns", async () => {
    let modelCalls = 0;
    let repoMapCalls = 0;
    const capturedRequests: NormalizedRequest[] = [];
    const client: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        modelCalls++;
        capturedRequests.push(req);
        yield { type: "start", model: "mock/model" };
        yield { type: "text.delta", text: "Fixed auth." };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text: "Fixed auth." }] },
        };
      },
    };

    const session = await SessionStore.create({
      projectRoot: tmpDir,
      baseDir: tmpDir,
      model: "mock/model",
      mode: "ask",
    });
    const perf = new PerfTrace(true);

    try {
      // Turn 1: pure greeting
      const greetingOutcome = await runAgent(
        {
          prompt: "HI",
          projectRoot: tmpDir,
          session,
          model: "mock/model",
          greetingFastPath: true,
          perf,
        },
        {
          modelClient: client,
          toolRegistry: new ToolRegistry(),
          repoMap: async () => {
            repoMapCalls++;
            return "src/auth.ts";
          },
        },
      );

      expect(greetingOutcome.status).toBe("done");
      expect(greetingOutcome.exitCode).toBe(0);
      expect(greetingOutcome.finalAnswer).toBe("Hello! What would you like to work on?");
      expect(modelCalls).toBe(0);
      expect(repoMapCalls).toBe(0);
      expect(greetingOutcome.events.some((e) => e.type === "usage.recorded")).toBe(false);
      expect(greetingOutcome.events.some((e) => e.type === "user.message")).toBe(true);
      expect(greetingOutcome.events.some((e) => e.type === "assistant.message")).toBe(true);
      expect(perf.summary().meta.fastPath).toBe("greeting");

      // Turn 2: real coding prompt preserves conversation history and uses repoMap + modelClient
      const codingOutcome = await runAgent(
        {
          prompt: "Hi, inspect src/auth.ts and fix the authentication bug.",
          projectRoot: tmpDir,
          session,
          model: "mock/model",
          greetingFastPath: true,
        },
        {
          modelClient: client,
          toolRegistry: new ToolRegistry(),
          repoMap: async () => {
            repoMapCalls++;
            return "src/auth.ts\n  function authenticate()";
          },
        },
      );

      expect(codingOutcome.status).toBe("done");
      expect(modelCalls).toBe(1);
      expect(repoMapCalls).toBe(1);
      // Session history includes both the fast-path greeting exchange and the new prompt
      const texts = (capturedRequests[0]?.messages ?? []).flatMap((m) =>
        m.content.filter((c) => c.type === "text").map((c) => c.text),
      );
      expect(texts).toContain("HI");
      expect(texts).toContain("Hello! What would you like to work on?");
      expect(texts).toContain("Hi, inspect src/auth.ts and fix the authentication bug.");
    } finally {
      await session.close();
    }
  });

  it("skips repoMap for non-workspace conversational questions while still calling modelClient", async () => {
    let modelCalls = 0;
    let repoMapCalls = 0;
    const client: ModelClient = {
      async *stream(): AsyncIterable<StreamEvent> {
        modelCalls++;
        yield { type: "start", model: "mock/model" };
        yield { type: "text.delta", text: "Rylow is a terminal AI coding agent." };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Rylow is a terminal AI coding agent." }],
          },
        };
      },
    };
    const session = await SessionStore.create({
      projectRoot: tmpDir,
      baseDir: tmpDir,
      model: "mock/model",
    });
    const perf = new PerfTrace(true);
    try {
      const outcome = await runAgent(
        {
          prompt: "What is Rylow?",
          projectRoot: tmpDir,
          session,
          model: "mock/model",
          greetingFastPath: true,
          perf,
        },
        {
          modelClient: client,
          toolRegistry: new ToolRegistry(),
          repoMap: async () => {
            repoMapCalls++;
            return "src/index.ts";
          },
        },
      );
      expect(outcome.status).toBe("done");
      expect(modelCalls).toBe(1);
      expect(repoMapCalls).toBe(0);
      expect(perf.summary().meta.repoMapSkipped).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("never answers locally when the setting is off or the model just asked a question", async () => {
    let modelCalls = 0;
    const client: ModelClient = {
      async *stream(): AsyncIterable<StreamEvent> {
        modelCalls++;
        const text = modelCalls === 1 ? "Which file do you mean?" : "Hi there.";
        yield { type: "start", model: "mock/model" };
        yield { type: "text.delta", text };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text }] },
        };
      },
    };
    const session = await SessionStore.create({
      projectRoot: tmpDir,
      baseDir: tmpDir,
      model: "mock/model",
    });
    const run = (prompt: string, greetingFastPath: boolean) =>
      runAgent(
        { prompt, projectRoot: tmpDir, session, model: "mock/model", greetingFastPath },
        { modelClient: client, toolRegistry: new ToolRegistry() },
      );
    try {
      await run("update the readme please", true);
      expect(modelCalls).toBe(1);
      // The model asked a question: "hi" goes to the model.
      await run("hi", true);
      expect(modelCalls).toBe(2);
      // Fast path off: a plain hello still goes to the model.
      await run("hello", false);
      expect(modelCalls).toBe(3);
      // Plain answer, setting on: local reply.
      const local = await run("hey", true);
      expect(modelCalls).toBe(3);
      expect(local.finalAnswer).toBe("Hello! What would you like to work on?");
    } finally {
      await session.close();
    }
  });

  it("cancels RepoMapIndex cleanly when AbortSignal fires", async () => {
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    for (let i = 0; i < 40; i++) {
      await fs.writeFile(
        path.join(tmpDir, "src", `f${i}.ts`),
        `export function fn${i}() { return ${i}; }\n`,
      );
    }
    const ac = new AbortController();
    ac.abort();
    const index = new RepoMapIndex();
    const res = await index.buildRepoMap(tmpDir, { signal: ac.signal });
    expect(res.stale).toBe(true);
    expect(res.files).toBe(0);
  });
});
