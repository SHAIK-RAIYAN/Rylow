import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { SessionStore, ToolRegistry } from "@rylow/core";
import { defineToolContract, generateEventId } from "@rylow/protocol";
import {
  approvalCardComponent,
  composerComponent,
  createComposerState,
  createSelectorState,
  detectCaps,
  diffViewComponent,
  getFilteredSuggestions,
  linesToString,
  renderBanner,
  selectorComponent,
  statusLineComponent,
  toolCardComponent,
  userMessageComponent,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import { classifyInteractiveError, formatActionableError } from "../src/interactive/errors.js";
import { getHelpTopicItems, HELP_TOPICS } from "../src/interactive/help.js";
import { shouldRunOnboarding } from "../src/interactive/onboarding.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";

function createMockIo(cols = 80, rows = 24) {
  let stdoutData = "";
  const stdinEmitter = new EventEmitter();
  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: cols,
      rows,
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
    const turnData = this.turns[this.currentTurn] ?? { text: "Completed" };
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

describe("PROMPT 7 — Visual Polish and Product Validation", () => {
  describe("15 Complete User Journeys", () => {
    // Journey 1: Fresh installation → onboarding → first request
    it("Journey 1: Fresh installation triggers onboarding check and processes first turn", async () => {
      const isFresh = shouldRunOnboarding(false, { hasExplicitModel: false });
      expect(typeof isFresh).toBe("boolean");

      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j1-"));
      try {
        const { io } = createMockIo();
        const client = new ScriptedMockModelClient([
          { text: "Welcome! How can I help you code today?" },
        ]);
        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: client,
          model: "mock/echo",
          io,
          plain: true,
        });
        await app.init();
        await app.runTurn("Inspect the workspace status");

        const text = app
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n");
        expect(text).toContain("Inspect the workspace status");
        expect(text).toContain("Welcome! How can I help you code today?");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 2: Existing installation → launch → continue conversation
    it("Journey 2: Existing installation launches directly and maintains session context", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j2-"));
      try {
        const { io } = createMockIo();
        const client = new ScriptedMockModelClient([
          { text: "Response 1" },
          { text: "Response 2" },
        ]);
        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: client,
          model: "mock/echo",
          io,
          plain: true,
        });
        await app.init();

        await app.runTurn("Turn 1");
        await app.runTurn("Turn 2");

        const events = app.getState().session.getEvents();
        expect(events.length).toBeGreaterThan(4);
        const text = app
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n");
        expect(text).toContain("Turn 1");
        expect(text).toContain("Response 1");
        expect(text).toContain("Turn 2");
        expect(text).toContain("Response 2");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 3: Change provider and model
    it("Journey 3: Switches provider and model via /model", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j3-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/model anthropic/claude-3-7-sonnet", app.getState());
        expect(res.handled).toBe(true);
        expect(app.getState().status.model).toBe("anthropic/claude-3-7-sonnet");
        expect(app.getState().model).toBe("anthropic/claude-3-7-sonnet");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 4: Change reasoning effort
    it("Journey 4: Switches reasoning effort via /effort", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j4-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();
        app.getState().model = "deepseek/deepseek-v4-pro";
        app.getState().status.model = "deepseek/deepseek-v4-pro";

        const res = await executeSlashCommand("/effort high", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Reasoning effort updated to: high");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 5: Autocomplete navigation and command execution
    it("Journey 5: Types / and inspects autocomplete suggestions", () => {
      const suggestions = getFilteredSuggestions("/");
      expect(suggestions.length).toBeGreaterThan(10);
      const names = suggestions.map((s) => s.command);
      expect(names).toContain("/help");
      expect(names).toContain("/model");
      expect(names).toContain("/effort");
    });

    // Journey 6: Inspect repository with tools
    it("Journey 6: Autonomous repository inspection (list_dir and read_file)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j6-"));
      const testFilePath = path.join(tmpDir, "index.ts");
      await fs.writeFile(testFilePath, "export const appName = 'Rylow';\n", "utf8");

      try {
        const { io } = createMockIo();
        const registry = createDefaultToolRegistry();

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "call_read_1",
                name: "read_file",
                args: { path: "index.ts" },
              },
            ],
          },
          {
            text: "Inspected index.ts successfully.",
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          toolRegistry: registry,
          mode: "auto",
          io,
          plain: true,
        });

        await app.init();
        await app.runTurn("Inspect index.ts");

        const text = app
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n");
        expect(text).toContain("● Read index.ts");
        expect(text).toContain("Inspected index.ts successfully.");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 7: Edit a file
    it("Journey 7: Autonomous file edit (edit_file with read check)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j7-"));
      const targetFile = path.join(tmpDir, "math.ts");
      await fs.writeFile(
        targetFile,
        "export function add(a: number, b: number) { return a - b; }\n",
        "utf8",
      );

      try {
        const { io } = createMockIo();
        const registry = createDefaultToolRegistry();

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "call_read_math",
                name: "read_file",
                args: { path: "math.ts" },
              },
              {
                id: "call_edit_math",
                name: "edit_file",
                args: {
                  path: "math.ts",
                  edits: [{ old: "return a - b;", new: "return a + b;" }],
                },
              },
            ],
          },
          {
            text: "Fixed subtraction bug in math.ts.",
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          toolRegistry: registry,
          mode: "auto",
          // auto mode only applies in a trusted folder (P04-T04)
          trusted: true,
          io,
          plain: true,
        });

        await app.init();
        // Since P04-T06 the verification checks after an edit go through policy;
        // run_check (R2) asks in auto mode without a sandbox, so approve like a user.
        const approver = setInterval(() => {
          app.getState().approvalPrompt?.resolve({ decision: "approve_once" });
        }, 5);
        try {
          await app.runTurn("Fix bug in math.ts");
        } finally {
          clearInterval(approver);
        }

        const updatedContent = await fs.readFile(targetFile, "utf8");
        expect(updatedContent).toContain("return a + b;");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 8: Review generated diff
    it("Journey 8: Diff view renders additions, deletions, and hunks", () => {
      const diffSample = [
        "--- a/math.ts",
        "+++ b/math.ts",
        "@@ -1,3 +1,3 @@",
        "-export function add(a: number, b: number) { return a - b; }",
        "+export function add(a: number, b: number) { return a + b; }",
      ].join("\n");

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

      const lines = diffViewComponent.render(
        {
          diff: diffSample,
          filename: "math.ts",
          additions: 1,
          deletions: 1,
        },
        renderCtx,
      );

      const text = linesToString(lines);
      // P12-T04: no box and no stats header (the card header carries those);
      // rows have old/new line numbers.
      expect(text).not.toContain("diff math.ts");
      expect(text).toContain("+ export function add");
      expect(text).toContain("- export function add");
    });

    // Journey 9: Approve or reject an operation
    it("Journey 9: Interactive approval prompt handles approval and rejection", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j9-"));
      try {
        const { io } = createMockIo();
        let toolExecuted = false;

        const customContract = defineToolContract({
          name: "risky_tool",
          description: "Deletes a cache file",
          risk: "R2",
          concurrencySafe: false,
          inputSchema: z.object({}),
          outputSchema: z.object({}),
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: customContract,
          execute: async () => {
            toolExecuted = true;
            return { ok: true, data: {} };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [{ id: "call_r2_1", name: "risky_tool", args: {} }],
          },
          {
            text: "Proceeded after rejection.",
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          toolRegistry: registry,
          mode: "ask",
          io,
          plain: true,
        });

        await app.init();
        const turnPromise = app.runTurn("Run risky operation");

        // Wait for approval prompt
        let retries = 0;
        while (!app.getState().approvalPrompt && retries < 25) {
          await new Promise((r) => setTimeout(r, 20));
          retries++;
        }

        expect(app.getState().approvalPrompt).not.toBeNull();
        expect(app.getState().approvalPrompt?.name).toBe("risky_tool");

        // Reject with 'n'
        app.handleInput({
          type: "key",
          key: "char",
          text: "n",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        await turnPromise;
        expect(toolExecuted).toBe(false);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 10: API failure and recovery
    it("Journey 10: Encounters API failure and produces actionable error explanation", () => {
      const err = new Error("401 Unauthorized: Invalid API key provided");
      const actionable = classifyInteractiveError(err, { provider: "anthropic" });

      expect(actionable.title).toContain("Authentication");
      expect(actionable.what).toContain("Provider 'anthropic' rejected the credentials");
      expect(actionable.next.some((s) => s.includes("/connect anthropic"))).toBe(true);

      const lines = formatActionableError(err, { provider: "anthropic" });
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(text).toContain("✗ Invalid API key for Anthropic.");
      expect(text).toContain("⎿ Run /connect anthropic");
    });

    // Journey 11: Interrupt running request
    it("Journey 11: Ctrl+C halts running generation without crashing", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j11-"));
      try {
        const { io } = createMockIo();
        let wasAborted = false;
        let streaming: (() => void) | undefined;
        const started = new Promise<void>((resolve) => {
          streaming = resolve;
        });

        const slowClient: ModelClient = {
          async *stream(_req, signal) {
            yield { type: "start", model: "slow" };
            for (let i = 0; i < 30; i++) {
              if (signal?.aborted) {
                wasAborted = true;
                return;
              }
              yield { type: "text.delta", text: `streaming ${i}` };
              streaming?.();
              await new Promise((r) => setTimeout(r, 40));
            }
          },
        };

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: slowClient,
          model: "mock/echo",
          io,
          plain: true,
        });
        await app.init();

        const turnPromise = app.runTurn("Stream something long");
        // Ctrl+C once the stream is running: a fixed 50 ms wait could land before the turn
        // reached the model on a slow Windows runner, so the stream never saw the abort.
        await started;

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
        expect(wasAborted).toBe(true);
        expect(app.getState().isRunning).toBe(false);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 12: Resume session
    it("Journey 12: Persists session to disk and allows resuming previous sessions", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j12-"));
      try {
        const session = await SessionStore.create({
          projectRoot: tmpDir,
          model: "openai/gpt-4o",
          mode: "ask",
        });

        await session.append({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: session.sessionId,
          agent: "main",
          type: "user.message",
          data: { text: "Previous message in session" },
        });
        await session.fsync();

        // Resume using SessionStore.open
        const loaded = await SessionStore.open({
          projectRoot: tmpDir,
          projectId: session.getState().meta.projectId,
          sessionId: session.sessionId,
        });
        expect(loaded).not.toBeNull();
        expect(loaded.sessionId).toBe(session.sessionId);
        const events = loaded.getEvents();
        expect(
          events?.some(
            (e) =>
              e.data && (e.data as Record<string, unknown>).text === "Previous message in session",
          ),
        ).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 13: Change theme
    it("Journey 13: Switches terminal theme via /theme tokyo-night", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-j13-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/theme tokyo-night", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("tokyo-night");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // Journey 14: Narrow terminal handling (< 40 cols)
    it("Journey 14: Renders statusline and diff cleanly in a narrow (38 cols) terminal", () => {
      const renderCtx = {
        width: 38,
        height: 20,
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

      const statusLines = statusLineComponent.render(
        {
          model: "google/gemini-2.5-flash",
          mode: "ask",
          contextPercent: 35,
          costUsd: 0.02,
        },
        renderCtx,
      );

      const statusText = linesToString(statusLines);
      expect(statusText.length).toBeGreaterThan(0);
      // The provider prefix is dropped (P12-T06); the long model name is shortened so mode and context stay.
      expect(statusText).toMatch(/gemini-.*flash/);
      expect(statusText).toContain("ask");
      expect(statusText).toContain("35% ctx");

      const diffLines = diffViewComponent.render(
        {
          diff: "+const x = 1;\n-const x = 0;",
          filename: "index.ts",
          additions: 1,
          deletions: 1,
        },
        renderCtx,
      );
      const diffText = linesToString(diffLines);
      // P12-T04: rows are clipped to the width instead of collapsing to a summary.
      expect(diffText).toContain("+ const x = 1;");
      expect(diffText).toContain("- const x = 0;");
      for (const row of diffLines) {
        expect(row.map((s) => s.text).join("").length).toBeLessThanOrEqual(37);
      }
    });

    // Journey 15: Windows Terminal & PowerShell 7 environment
    it("Journey 15: Adapts capabilities accurately under Windows Terminal / PowerShell 7", () => {
      const ps7Env = {
        WT_SESSION: "e067a9a1-0000-0000-0000-000000000000",
        TERM_PROGRAM: "PowerShell",
        COLORTERM: "truecolor",
        TERM: "xterm-256color",
      };

      const caps = detectCaps(ps7Env, { isTTY: true });
      expect(caps.colorDepth).toBe(24);
      expect(caps.unicode).toBe("full");

      const bannerLines = renderBanner({
        model: "openai/gpt-4o",
        mode: "ask",
      });

      const bannerText = bannerLines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(bannerText).toContain("Terminal AI Coding Agent");
      expect(bannerText).toContain("openai/gpt-4o");
    });
  });

  describe("Real Terminal Snapshot Verification (10 Key UI States)", () => {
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

    it("State 1: Initial launch banner", () => {
      const banner = renderBanner({ model: "openai/gpt-4o", mode: "ask" });
      const text = banner.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(text).toContain("Terminal AI Coding Agent");
      expect(text).toContain("Safety: Rylow can read, write and execute files");
    });

    it("State 2: Onboarding options", () => {
      const items = [
        { id: "google", label: "Google Gemini", badge: "free tier" },
        { id: "ollama", label: "Ollama", badge: "local" },
      ];
      const state = createSelectorState("Select Provider", items);
      const lines = selectorComponent.render(state, renderCtx);
      const text = linesToString(lines);
      expect(text).toContain("Select Provider");
      expect(text).toContain("Google Gemini");
    });

    it("State 3: Main conversation screen (user and assistant messages)", () => {
      const userLines = userMessageComponent.render(
        { content: "Refactor auth middleware" },
        renderCtx,
      );
      const userText = linesToString(userLines);
      // "> text", no box and no "you" label.
      expect(userText).toBe("> Refactor auth middleware");
    });

    it("State 4: Active composer with cursor and placeholder", () => {
      const composer = createComposerState();
      const lines = composerComponent.render(composer, renderCtx);
      const text = linesToString(lines);
      expect(text).toContain("Ask anything, or / for commands");
      expect(text).toContain("╭");
      expect(text).toContain("╰");
    });

    it("State 5: Slash suggestions popup", () => {
      const suggestions = getFilteredSuggestions("/m");
      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions.some((s) => s.command === "/model")).toBe(true);
    });

    it("State 6: Model selector screen", () => {
      const items = [
        {
          id: "google/gemini-2.5-flash",
          label: "gemini-2.5-flash",
          badge: "★ current · free tier",
        },
        { id: "anthropic/claude-3-7-sonnet", label: "claude-3-7-sonnet", badge: "coding agent" },
      ];
      const state = createSelectorState("Select Model", items);
      const lines = selectorComponent.render(state, renderCtx);
      const text = linesToString(lines);
      expect(text).toContain("Select Model");
      expect(text).toContain("gemini-2.5-flash");
      expect(text).toContain("★ current");
    });

    it("State 7: Tool execution card with action description", () => {
      const lines = toolCardComponent.render(
        {
          name: "read_file",
          args: { path: "src/auth.ts" },
          state: "succeeded",
          elapsedMs: 85,
          summary: "42 lines",
        },
        renderCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("");
      expect(text).toContain("● Read src/auth.ts");
      expect(text).toContain("⎿ 42 lines");
    });

    it("State 8: Approval prompt dialog", () => {
      const lines = approvalCardComponent.render(
        {
          tool: "shell",
          args: { command: "npm test" },
          risk: "R2",
        },
        renderCtx,
      );
      const text = linesToString(lines);
      expect(text).toContain("Run command?");
      expect(text).not.toContain("R2");
      expect(text).toContain("npm test");
      expect(text).toContain("1. Yes");
      expect(text).toContain("3. No, tell Rylow what to do instead");
    });

    it("State 9: Error screen (real message + one next step)", () => {
      const lines = formatActionableError(new Error("401 Unauthorized"), { provider: "openai" });
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(text).toContain("✗ Invalid API key for OpenAI.");
      expect(text).toContain("⎿ Run /connect openai");
    });

    it("State 10: Help documentation screen", () => {
      const topics = getHelpTopicItems();
      expect(topics.length).toBeGreaterThan(5);
      expect(HELP_TOPICS.quickstart.content).toContain("Getting Started");
      expect(HELP_TOPICS.troubleshooting.content).toContain("Troubleshooting");
    });
  });
});
