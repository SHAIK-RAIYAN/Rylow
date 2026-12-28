import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { CheckpointManager, ToolRegistry } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";
import { defineToolContract, RYLOW_VERSION } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";

/**
 * Scripted Mock Client for offline deterministic testing of interactive sessions.
 */
class ScriptedMockModelClient implements ModelClient {
  private readonly turns: Array<{
    text?: string;
    deltas?: string[];
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      deltas?: string[];
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }>,
  ) {
    this.turns = turns;
  }

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const turnData = this.turns[this.currentTurn] ?? {
      text: "Mock final answer",
    };
    this.currentTurn += 1;

    yield { type: "start", model: "mock-model" };

    if (turnData.deltas) {
      for (const d of turnData.deltas) {
        yield { type: "text.delta", text: d };
      }
    } else if (turnData.text) {
      yield { type: "text.delta", text: turnData.text };
    }

    const content: ContentBlock[] = [];
    if (turnData.text) {
      content.push({ type: "text", text: turnData.text });
    }

    if (turnData.toolCalls) {
      for (const tc of turnData.toolCalls) {
        content.push({
          type: "tool_call",
          id: tc.id,
          name: tc.name,
          args: tc.args,
        });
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
    stdinEmitter,
    getStdout: () => stdoutData,
    clearStdout: () => {
      stdoutData = "";
    },
  };
}

describe("Interactive App Wiring & Slash Commands (M1-T19)", () => {
  it("initializes interactive app with banner and statusline", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-interactive-test-"));
    try {
      const { io, getStdout } = createMockIo();
      const mockClient = new ScriptedMockModelClient([{ text: "Ready." }]);

      const app = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: mockClient,
        model: "mock/echo",
        io,
        plain: true,
      });

      await app.init();
      app.render();

      const out = getStdout();
      // One welcome line (no box in plain mode); the version lives in /status and --version.
      expect(out).toContain("Welcome to Rylow");
      expect(out).not.toContain(`v${RYLOW_VERSION}`);
      expect(out).not.toContain("Rylow Coding Agent");
      // The status line (live area, not printed in plain mode) carries the model and mode.
      expect(app.getState().status.model).toBe("mock/echo");
      expect(app.getState().status.mode).toBeDefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  describe("Slash commands", () => {
    it("/help prints full interactive command list and keybindings", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/help", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("/help");
        expect(res.message).toContain("/model");
        expect(res.message).toContain("/mode");
        expect(res.message).toContain("/undo");
        expect(res.message).toContain("/new");
        expect(res.message).toContain("Shift+Tab");
        expect(res.message).not.toMatch(/\bR[0-3]\b/);
        const all = await executeSlashCommand("/help all", app.getState());
        expect(all.message).toContain("/sessions");
        expect(all.message).toContain("/quit");
        expect(all.message).toContain("Keys");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/mode yolo is refused unless permissions.allowYolo is true (P08-T03)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-yolo-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: new ScriptedMockModelClient([{ text: "x" }]),
          model: "mock/echo",
          io,
          plain: true,
        });
        await app.init();
        const state = app.getState();
        state.allowYolo = false;
        const denied = await executeSlashCommand("/mode yolo", state);
        expect(denied.message).toMatch(/allowYolo/);
        expect(state.mode).not.toBe("yolo");
        state.allowYolo = true;
        await executeSlashCommand("/mode yolo", state);
        expect(state.mode).toBe("yolo");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/model displays current model and switches model with argument", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        // 1. Query current
        const res1 = await executeSlashCommand("/model", app.getState());
        expect(res1.message).toContain("Current model:");

        // 2. Switch
        const res2 = await executeSlashCommand(
          "/model anthropic/claude-3-7-sonnet",
          app.getState(),
        );
        expect(res2.message).toContain("Using claude-3-7-sonnet (saved as default)");
        expect(app.getState().model).toBe("anthropic/claude-3-7-sonnet");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/theme lists available themes and switches theme live", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        // 1. List themes
        const listRes = await executeSlashCommand("/theme", app.getState());
        expect(listRes.handled).toBe(true);
        expect(listRes.message).toContain("Available: dark, light, oled, tokyo-night, nord");

        // 2. Switch theme
        const switchRes = await executeSlashCommand("/theme tokyo-night", app.getState());
        expect(switchRes.handled).toBe(true);
        expect(switchRes.message).toContain("Active theme switched to: tokyo-night");

        // 3. Switch to nord
        const switchNord = await executeSlashCommand("/theme nord", app.getState());
        expect(switchNord.handled).toBe(true);
        expect(switchNord.message).toContain("Active theme switched to: nord");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("opens interactive selector for /model, navigates with arrow keys, and selects item", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      // Connected providers, so choosing a row switches at once instead of opening /connect.
      vi.stubEnv("GEMINI_API_KEY", "AIza-test-key-abcdefghijklmnopqrstuvwxyz");
      vi.stubEnv("GROQ_API_KEY", "gsk_test-key-abcdefghijklmnopqrstuvwxyz");
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const state = app.getState();
        expect(state.openSelector).toBeDefined();

        // Start /model selector in background
        const modelPromise = executeSlashCommand("/model", state);
        // The picker opens after the async credential lookup that drives its ready badges.
        await vi.waitFor(() => expect(state.selector).toBeDefined());
        expect(state.selector).toBeDefined();
        expect(state.selector?.title).toBe("Model");

        // Navigate down
        app.handleInput({
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        expect(state.selector?.selectedIndex).toBe(1);

        // Press Enter to confirm selection
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const res = await modelPromise;
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Using ");
        expect(res.message).toContain("(saved as default)");
        expect(state.selector).toBeNull();
      } finally {
        vi.unstubAllEnvs();
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("displays autocomplete suggestions when typing / and completes on Tab", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const state = app.getState();

        // Type "/"
        app.handleInput({
          type: "key",
          key: "char",
          text: "/",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        expect(state.autocomplete).toBeDefined();
        expect(state.autocomplete?.items.length).toBeGreaterThan(0);

        // Type "m" and "o" -> "/mo"
        app.handleInput({
          type: "key",
          key: "char",
          text: "m",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        app.handleInput({
          type: "key",
          key: "char",
          text: "o",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        expect(state.autocomplete?.items.some((i) => i.command === "/model")).toBe(true);

        // Press Tab to complete
        app.handleInput({
          type: "key",
          key: "tab",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        expect(state.composer.buffer).toBe("/model ");
        expect(state.autocomplete).toBeNull();
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/mcp presets lists tested recipes in interactive mode", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/mcp presets", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Tested MCP Recipes & Presets:");
        expect(res.message).toContain("docker");
        expect(res.message).toContain("postgres");
        expect(res.message).toContain("redis");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/mode displays current mode and validates mode changes", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        // Query current
        const res1 = await executeSlashCommand("/mode", app.getState());
        expect(res1.message).toContain("Current approval mode: ask");

        // Valid mode change
        const res2 = await executeSlashCommand("/mode plan", app.getState());
        expect(res2.message).toContain("✓ Mode: plan");
        expect(app.getState().mode).toBe("plan");

        // Invalid mode rejection
        const res3 = await executeSlashCommand("/mode invalid-mode", app.getState());
        expect(res3.message).toContain("Invalid mode 'invalid-mode'");
        expect(app.getState().mode).toBe("plan");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/platform lists configured providers", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/platform", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Providers (connect one with /connect");
        expect(res.message).toContain("openai");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/new resets session state and assigns a new session id", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const prevSessionId = app.getState().sessionId;
        const res = await executeSlashCommand("/new", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Started a new chat");
        expect(res.message).not.toContain(prevSessionId);
        expect(app.getState().sessionId).not.toBe(prevSessionId);
        // Scrollback is kept and marked, so the renderer keeps writing new lines (P05-T05).
        const committed = app.getState().committedLines;
        expect(committed.length).toBeGreaterThan(1);
        expect(committed[committed.length - 1]?.[0]?.text).toBe("── new session ──");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/quit returns quit signal", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/quit", app.getState());
        expect(res.handled).toBe(true);
        expect(res.quit).toBe(true);
        expect(app.getState().shouldQuit).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/git displays git status and commit log", async () => {
      const fixture = createFixture("slash-git", { git: true });
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: fixture.root, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/git", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Git Status:");
        expect(res.message).toContain("Branch:");
        expect(res.message).toContain("Recent commits:");
      } finally {
        fixture.cleanup();
      }
    });

    it("/tasks displays task ledger objective and plan items", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-tasks-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        // 1. Initial state without tasks
        const resEmpty = await executeSlashCommand("/tasks", app.getState());
        expect(resEmpty.handled).toBe(true);
        expect(resEmpty.message).toBe("No plan yet. Ask Rylow to make a plan.");

        // 2. Set plan items and objective via session
        const sessionState = app.getState().session.getState();
        sessionState.ledger.objective = "Migrate database schema";
        sessionState.ledger.plan = [
          {
            id: "t1",
            title: "Create migration scripts",
            status: "done",
            evidence: ["evt_01"],
          },
          {
            id: "t2",
            title: "Run integration checks",
            status: "in_progress",
          },
        ];

        const resPopulated = await executeSlashCommand("/tasks", app.getState());
        expect(resPopulated.handled).toBe(true);
        expect(resPopulated.message).toContain("Goal: Migrate database schema");
        expect(resPopulated.message).toContain("✓ Create migration scripts");
        expect(resPopulated.message).toContain("● Run integration checks");
        // No ledger version, task ids or evidence ids.
        expect(resPopulated.message).not.toContain("t1");
        expect(resPopulated.message).not.toContain("evt_01");
        expect(resPopulated.message).not.toContain("Ledger");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/context displays token budget, utilization bar, and sections list", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-context-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/context", app.getState());
        expect(res.handled).toBe(true);
        // Sized for the active model, a few plain lines, no cache-tier labels.
        expect(res.message).toMatch(/Context: \d+% full \(/);
        expect(res.message).toContain("Biggest parts:");
        expect(res.message).not.toMatch(/\[(prefix|semi|none)\]/);
        expect((res.message ?? "").split("\n").length).toBeLessThanOrEqual(8);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/compact on an empty session reports nothing to compact and records nothing (P01-T06, P10-T01)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-compact-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand(
          "/compact focus on database migrations",
          app.getState(),
        );
        expect(res.handled).toBe(true);
        // The stub text is gone (P10-T01): the command is real and says why it did nothing.
        expect(res.message).toContain("Nothing to compact");
        expect(res.message).not.toContain("coming in Phase 10");

        const events = app.getState().session.getEvents();
        expect(events.some((e) => e.type === "context.compacted")).toBe(false);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/recall searches historical events via SQLite FTS5 index", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-recall-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const session = app.getState().session;

        // 1. Initial empty recall query
        const resEmpty = await executeSlashCommand("/recall", app.getState());
        expect(resEmpty.handled).toBe(true);
        expect(resEmpty.message).toContain("Usage: /recall");

        // 2. Append events with planted facts
        await session.append({
          v: 1,
          id: "evt_rec_01",
          ts: new Date().toISOString(),
          session: session.sessionId,
          agent: "main",
          type: "user.message",
          data: { text: "Constraint: strictly prohibit lodash in packages/ai" },
        });

        await session.append({
          v: 1,
          id: "evt_rec_02",
          ts: new Date().toISOString(),
          session: session.sessionId,
          agent: "main",
          type: "tool.completed",
          data: {
            callId: "c_rec",
            name: "grep",
            content: "Fatal error ERR_POSTGRES_DEADLOCK detected in connection pool",
            ok: true,
          },
        });

        // 3. Search for planted fact via /recall
        const resHit = await executeSlashCommand("/recall ERR_POSTGRES_DEADLOCK", app.getState());
        expect(resHit.handled).toBe(true);
        expect(resHit.message).toContain("Found 1 match");
        expect(resHit.message).not.toContain("evt_rec_02");
        expect(resHit.message).not.toContain("score");
        expect(resHit.message).toContain("ERR_POSTGRES_DEADLOCK");

        // 4. Search with --around mode
        const resAround = await executeSlashCommand("/recall --around evt_rec_01", app.getState());
        expect(resAround.handled).toBe(true);
        expect(resAround.message).toContain("Around that result");
        expect(resAround.message).toContain("lodash");
        expect(resAround.message).not.toContain("evt_rec_01");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/undo restores workspace to previous checkpoint", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-undo-test-"));
      let app: InteractiveApp | undefined;
      try {
        const cm = new CheckpointManager({
          workspaceRoot: tmpDir,
          checkpointsDir: path.join(tmpDir, "checkpoints.git"),
        });
        await cm.init();

        // Create test file and checkpoint
        const testFile = path.join(tmpDir, "file.txt");
        await fs.writeFile(testFile, "version 1", "utf8");
        await cm.createCheckpoint({ description: "first version" });

        // Modify file
        await fs.writeFile(testFile, "version 2", "utf8");

        const { io } = createMockIo();
        app = new InteractiveApp({
          workspaceRoot: tmpDir,
          checkpointManager: cm,
          io,
          plain: true,
        });
        await app.init();

        const res = await executeSlashCommand("/undo", app.getState(), cm);
        expect(res.handled).toBe(true);
        // It shows what will change and waits for a yes.
        expect(res.message).toContain("This will restore");
        expect(res.message).toContain("/undo yes");
        expect(await fs.readFile(testFile, "utf8")).toBe("version 2");
        const done = await executeSlashCommand("/undo yes", app.getState(), cm);
        expect(done.message).toContain("Restored 1 file");
        expect(done.message).not.toContain("ckpt_");

        // Verify file reverted to version 1
        const restoredContent = await fs.readFile(testFile, "utf8");
        expect(restoredContent).toBe("version 1");
      } finally {
        // The runtime prunes old checkpoints (git gc) in the background; dispose waits for it,
        // so no git process is still writing into the folder while it is removed.
        await app?.dispose();
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("End-to-End interactive execution", () => {
    it("runs an agent turn and renders streaming response and completion", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-e2e-test-"));
      try {
        const { io, getStdout } = createMockIo();
        const mockClient = new ScriptedMockModelClient([
          {
            deltas: ["Hello ", "world!", " I am ", "Rylow."],
            text: "Hello world! I am Rylow.",
          },
        ]);

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          io,
          plain: true,
        });

        await app.init();
        await app.runTurn("Summarize what this project does.");

        const out = getStdout();
        expect(out).toContain("Hello world! I am Rylow.");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("handles interactive tool approval flow (approve_once with 'y')", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-approval-e2e-"));
      try {
        const { io, getStdout } = createMockIo();

        // Mock custom tool requiring approval (R2)
        const customToolContract = defineToolContract({
          name: "dangerous_op",
          description: "Dangerous operation",
          inputSchema: z.object({ target: z.string() }),
          outputSchema: z.object({ executed: z.boolean() }),
          risk: "R2",
          concurrencySafe: false,
        });

        const registry = new ToolRegistry();
        let executed = false;
        registry.register({
          contract: customToolContract,
          execute: async () => {
            executed = true;
            return { ok: true, output: { executed: true } };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          // Turn 1: model calls dangerous_op
          {
            toolCalls: [
              {
                id: "call_1",
                name: "dangerous_op",
                args: { target: "system" },
              },
            ],
          },
          // Turn 2: final answer after tool completion
          {
            text: "Operation completed successfully.",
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

        // Start turn in background
        const turnPromise = app.runTurn("Execute dangerous op");

        // Wait until approval prompt is displayed
        let retries = 0;
        while (!app.getState().approvalPrompt && retries < 20) {
          await new Promise((r) => setTimeout(r, 20));
          retries++;
        }

        expect(app.getState().approvalPrompt).not.toBeNull();
        expect(app.getState().approvalPrompt?.name).toBe("dangerous_op");
        expect(app.getState().approvalPrompt?.risk).toBe("R2");

        // User approves by pressing 'y'
        app.handleInput({
          type: "key",
          key: "char",
          text: "y",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        await turnPromise;

        expect(executed).toBe(true);
        const out = getStdout();
        expect(out).toContain("Operation completed successfully.");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("handles interactive tool rejection (deny with 'n')", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-deny-e2e-"));
      try {
        const { io } = createMockIo();

        const customToolContract = defineToolContract({
          name: "risky_op",
          description: "Risky operation",
          inputSchema: z.object({}),
          outputSchema: z.object({}),
          risk: "R2",
          concurrencySafe: false,
        });

        const registry = new ToolRegistry();
        let executed = false;
        registry.register({
          contract: customToolContract,
          execute: async () => {
            executed = true;
            return { ok: true, output: {} };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "call_2",
                name: "risky_op",
                args: {},
              },
            ],
          },
          {
            text: "Could not execute due to denial.",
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

        const turnPromise = app.runTurn("Do risky op");

        let retries = 0;
        while (!app.getState().approvalPrompt && retries < 20) {
          await new Promise((r) => setTimeout(r, 20));
          retries++;
        }

        expect(app.getState().approvalPrompt).not.toBeNull();

        // User rejects by pressing 'n'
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

        // Tool was NOT executed
        expect(executed).toBe(false);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("default tool registry has all canonical tools", () => {
      const reg = createDefaultToolRegistry();
      expect(reg.get("read_file")).toBeDefined();
      expect(reg.get("read_many")).toBeDefined();
      expect(reg.get("list_dir")).toBeDefined();
      expect(reg.get("glob")).toBeDefined();
      expect(reg.get("grep")).toBeDefined();
      expect(reg.get("write_file")).toBeDefined();
      expect(reg.get("edit_file")).toBeDefined();
      expect(reg.get("apply_patch")).toBeDefined();
      expect(reg.get("move_path")).toBeDefined();
      expect(reg.get("delete_path")).toBeDefined();
      expect(reg.get("shell")).toBeDefined();
      expect(reg.get("git_status")).toBeDefined();
      expect(reg.get("git_diff")).toBeDefined();
      expect(reg.get("git_log")).toBeDefined();
      expect(reg.get("batch")).toBeDefined();
    });
  });
});
