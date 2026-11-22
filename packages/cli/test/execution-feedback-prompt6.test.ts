import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ToolRegistry } from "@rylow/core";
import { defineToolContract } from "@rylow/protocol";
import { statusLineComponent, toolCardComponent } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { InteractiveApp } from "../src/interactive/app.js";
import { classifyInteractiveError, formatActionableError } from "../src/interactive/errors.js";
import {
  getToolActionDescription,
  getToolResultSummary,
} from "../src/interactive/tool-feedback.js";

function createMockIo() {
  let stdoutData = "";
  const stdinEmitter = new EventEmitter();
  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: 80,
      rows: 24,
    },
    env: {
      RYLOW_TEST_TTY: "1",
      NO_COLOR: "1",
    },
  };

  return {
    io,
    getOutput: () => stdoutData,
    clearOutput: () => {
      stdoutData = "";
    },
  };
}

class ScriptedMockModelClient implements ModelClient {
  private readonly turns: Array<{
    text?: string;
    deltas?: string[];
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    error?: Error;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      deltas?: string[];
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
      error?: Error;
    }>,
  ) {
    this.turns = turns;
  }

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const turnData = this.turns[this.currentTurn] ?? { text: "Mock response" };
    this.currentTurn += 1;

    if (turnData.error) {
      throw turnData.error;
    }

    yield { type: "start", model: "mock-model" };

    if (turnData.deltas) {
      for (const d of turnData.deltas) {
        yield { type: "text.delta", text: d };
      }
    } else if (turnData.text) {
      yield { type: "text.delta", text: turnData.text };
    }

    const content: Array<
      | { type: "text"; text: string }
      | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
    > = [];
    if (turnData.text) {
      content.push({ type: "text", text: turnData.text });
    }
    if (turnData.toolCalls) {
      for (const tc of turnData.toolCalls) {
        content.push({ type: "tool_call", id: tc.id, name: tc.name, args: tc.args });
      }
    }

    yield {
      type: "end",
      stopReason: turnData.toolCalls && turnData.toolCalls.length > 0 ? "tool_use" : "end_turn",
      message: {
        role: "assistant",
        content,
      },
    };
  }
}

describe("Prompt 6 — Agent Execution Feedback & Error Handling", () => {
  describe("1. Actionable Error Taxonomy (What / Why / Next)", () => {
    it("handles missing or invalid API key with actionable remediation", () => {
      const err = new Error("401 Unauthorized: Invalid API key");
      const classified = classifyInteractiveError(err, { provider: "google" });

      expect(classified.title).toContain("Authentication");
      expect(classified.what).toContain("Provider 'google' rejected credentials");
      expect(classified.why).toContain("missing, expired, revoked");
      expect(classified.next.some((s) => s.includes("/login google"))).toBe(true);
      expect(classified.next.some((s) => s.includes("GEMINI_API_KEY"))).toBe(true);
    });

    it("handles rate limit (429) with wait and switch guidance", () => {
      const err = new Error("429 Too Many Requests");
      const classified = classifyInteractiveError(err, { provider: "openai" });

      expect(classified.title).toContain("Rate Limit");
      expect(classified.what).toContain("HTTP 429");
      expect(classified.why).toContain("requests-per-minute");
      expect(classified.next.some((s) => s.includes("Wait 30–60 seconds"))).toBe(true);
      expect(classified.next.some((s) => s.includes("/model"))).toBe(true);
    });

    it("handles network failure and endpoint timeouts", () => {
      const err = new Error("connect ECONNREFUSED 127.0.0.1:11434");
      const classified = classifyInteractiveError(err, { provider: "ollama" });

      expect(classified.title).toContain("Network Connection or Timeout");
      expect(classified.what).toContain("endpoint 'ollama'");
      expect(classified.next.some((s) => s.includes("internet connectivity"))).toBe(true);
    });

    it("handles model not found (404)", () => {
      const err = new Error("404 Model 'google/unknown-model' not found");
      const classified = classifyInteractiveError(err, {
        model: "google/unknown-model",
        provider: "google",
      });

      expect(classified.title).toContain("Model Not Found");
      expect(classified.what).toContain("google/unknown-model");
      expect(classified.next.some((s) => s.includes("/model"))).toBe(true);
    });

    it("handles context window limit", () => {
      const err = new Error("Prompt tokens 130000 exceed maximum context length 128000");
      const classified = classifyInteractiveError(err, { model: "openai/gpt-4o" });

      expect(classified.title).toContain("Context Window Limit");
      expect(classified.next.some((s) => s.includes("/compact"))).toBe(true);
      expect(classified.next.some((s) => s.includes("/new"))).toBe(true);
    });

    it("handles policy denial with mode guidance", () => {
      const err = new Error("POLICY_DENIED: User rejected execution");
      const classified = classifyInteractiveError(err, { tool: "shell", mode: "ask" });

      expect(classified.title).toContain("Security Policy");
      expect(classified.what).toContain("shell");
      expect(classified.next.some((s) => s.includes("/mode auto"))).toBe(true);
    });

    it("formats actionable error as clean bordered terminal lines", () => {
      const err = new Error("401 Unauthorized");
      const lines = formatActionableError(err, { provider: "anthropic" });
      const fullText = lines.map((l) => l.map((s) => s.text).join("")).join("\n");

      expect(fullText).toContain("╭─ [Authentication");
      expect(fullText).toContain("What happened:");
      expect(fullText).toContain("Why it happened:");
      expect(fullText).toContain("What to do next:");
      expect(fullText).toContain("/login anthropic");
      expect(fullText).toContain("╰─");
    });
  });

  describe("2. Tool Execution Action Descriptions & Summaries", () => {
    it("generates human-readable action descriptions instead of raw JSON arguments", () => {
      expect(getToolActionDescription("read_file", { path: "src/auth.ts" })).toBe(
        "Reading src/auth.ts",
      );
      expect(getToolActionDescription("edit_file", { path: "packages/cli/src/main.ts" })).toBe(
        "Editing packages/cli/src/main.ts",
      );
      expect(getToolActionDescription("write_file", { path: "README.md" })).toBe(
        "Writing README.md",
      );
      expect(getToolActionDescription("shell", { command: "npm test" })).toBe("Running 'npm test'");
      expect(getToolActionDescription("run_check", { kind: "typecheck" })).toBe(
        "Running verification: typecheck",
      );
      expect(getToolActionDescription("git_diff", {})).toBe("Checking git diff");
      expect(getToolActionDescription("list_dir", { path: "src" })).toBe("Listing directory src");
    });

    it("generates human-readable tool result summaries", () => {
      expect(getToolResultSummary("read_file", { content: "line 1\nline 2\nline 3" })).toContain(
        "3 lines",
      );
      expect(getToolResultSummary("write_file", { lines: 42 })).toBe("(42 lines written)");
      expect(getToolResultSummary("edit_file", { replacements: 2 })).toBe("(2 replacements)");
      expect(getToolResultSummary("shell", { exitCode: 0 })).toBe("(exit code 0)");
      expect(getToolResultSummary("run_check", { status: "passed" })).toBe("(passed)");
    });

    it("renders tool card with action description and duration", () => {
      const renderCtx = {
        width: 80,
        height: 24,
        caps: {
          unicode: "full" as const,
          colorDepth: 24 as const,
          synchronizedOutput: false,
          kittyKeyboard: false,
          bracketedPaste: false,
          hyperlinks: false,
        },
        theme: {
          getStyle: () => ({
            fg: 7,
            bg: 0,
            bold: false,
            dim: false,
            italic: false,
            underline: false,
          }),
        },
      };

      const lines = toolCardComponent.render(
        {
          name: "read_file",
          actionDescription: "Reading src/interactive/app.ts",
          state: "succeeded",
          durationMs: 140,
          summary: "(592 lines, 18.2 KB)",
        },
        renderCtx,
      );

      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).toContain("Reading src/interactive/app.ts");
      expect(text).toContain("(592 lines, 18.2 KB)");
      expect(text).toContain("0.14s");
    });
  });

  describe("3. Status Line Polish & False-Zero Prevention", () => {
    const renderCtx = {
      width: 80,
      height: 24,
      caps: {
        unicode: "full" as const,
        colorDepth: 24 as const,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      theme: {
        getStyle: () => ({
          fg: 7,
          bg: 0,
          bold: false,
          dim: false,
          italic: false,
          underline: false,
        }),
      },
    };

    it("does NOT display misleading $0.00 when cost is zero or unknown", () => {
      const lines = statusLineComponent.render(
        {
          model: "openai/gpt-4o",
          mode: "ask",
          costUsd: 0, // Should not render $0.00
          contextPercent: 0,
        },
        renderCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).not.toContain("$0.00");
    });

    it("displays 'free' for local or free-tier models", () => {
      const lines = statusLineComponent.render(
        {
          model: "ollama/qwen2.5-coder:7b",
          mode: "ask",
          isFree: true,
        },
        renderCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).toContain("free");
    });

    it("displays cost when cost is positive", () => {
      const lines = statusLineComponent.render(
        {
          model: "anthropic/claude-3-7-sonnet",
          mode: "ask",
          costUsd: 0.042,
        },
        renderCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).toContain("$0.04");
    });

    it("displays reasoning effort when configured", () => {
      const lines = statusLineComponent.render(
        {
          model: "deepseek/deepseek-reasoner",
          mode: "ask",
          effort: "high",
        },
        renderCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).toContain("effort: high");
    });
  });

  describe("4. End-to-End Execution Feedback & Cancellation", () => {
    it("communicates request lifecycle, tool execution, and successful completion", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-turn-test-"));
      try {
        const { io } = createMockIo();

        const customContract = defineToolContract({
          name: "calculate_sum",
          description: "Adds two numbers",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: z.object({ a: z.number(), b: z.number() }),
          outputSchema: z.object({ result: z.number() }),
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: customContract,
          execute: async (args) => {
            return { ok: true, data: { result: args.a + args.b } };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "call_calc_1",
                name: "calculate_sum",
                args: { a: 10, b: 25 },
              },
            ],
          },
          {
            text: "The sum is 35.",
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          mode: "auto",
          io,
          plain: true,
        });

        await app.init();
        await app.runTurn("Calculate 10 + 25");

        const state = app.getState();
        expect(state.committedLines.length).toBeGreaterThan(0);
        const committedText = state.committedLines
          .map((line) => line.map((span) => span.text).join(""))
          .join("\n");

        expect(committedText).toContain("Calculate 10 + 25");
        expect(committedText).toContain("The sum is 35");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("renders actionable error box when request encounters provider error", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-error-test-"));
      try {
        const { io } = createMockIo();

        const failingClient = new ScriptedMockModelClient([
          {
            error: new Error("401 Unauthorized: Invalid API key"),
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: failingClient,
          mode: "ask",
          model: "google/gemini-2.5-flash",
          io,
          plain: true,
        });

        await app.init();
        await app.runTurn("Hello");

        const committedText = app
          .getState()
          .committedLines.map((line) => line.map((span) => span.text).join(""))
          .join("\n");

        expect(committedText).toContain("Authentication / API Key Error");
        expect(committedText).toContain("What happened:");
        expect(committedText).toContain("Why it happened:");
        expect(committedText).toContain("What to do next:");
        expect(committedText).toContain("/login google");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("gracefully cancels turn and preserves state when interrupted via Ctrl+C", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cancel-test-"));
      try {
        const { io } = createMockIo();

        let interrupted = false;
        const slowClient: ModelClient = {
          async *stream(_req, signal) {
            yield { type: "start", model: "slow-model" };
            for (let i = 0; i < 50; i++) {
              if (signal?.aborted) {
                interrupted = true;
                return;
              }
              yield { type: "text.delta", text: `step ${i}... ` };
              await new Promise((r) => setTimeout(r, 50));
            }
          },
        };

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: slowClient,
          mode: "ask",
          io,
          plain: true,
        });

        await app.init();

        const turnPromise = app.runTurn("Do slow work");

        // Give it 60ms to start turn
        await new Promise((r) => setTimeout(r, 60));

        // Send Ctrl+C
        app.handleInput({
          type: "key",
          key: "char",
          text: "c",
          ctrl: true,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        await turnPromise;

        expect(interrupted).toBe(true);
        expect(app.getState().isRunning).toBe(false);

        const committedText = app
          .getState()
          .committedLines.map((line) => line.map((span) => span.text).join(""))
          .join("\n");

        expect(committedText).toContain("Interrupted by user");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
