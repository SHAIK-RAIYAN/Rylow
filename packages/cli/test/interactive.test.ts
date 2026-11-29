import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { CheckpointManager, ToolRegistry } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";
import { defineToolContract } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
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
        io,
        plain: true,
      });

      await app.init();
      app.render();

      const out = getStdout();
      expect(out).toContain("Rylow Coding Agent");
      expect(out).toContain("model:");
      expect(out).toContain("mode:");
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
        expect(res.message).toContain("/sessions");
        expect(res.message).toContain("/new");
        expect(res.message).toContain("/quit");
        expect(res.message).toContain("Keybindings:");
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
        expect(res2.message).toContain("Active model switched to: anthropic/claude-3-7-sonnet");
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
        expect(listRes.message).toContain("Available: dark, light, tokyo-night, nord");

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
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const state = app.getState();
        expect(state.openSelector).toBeDefined();

        // Start /model selector in background
        const modelPromise = executeSlashCommand("/model", state);
        expect(state.selector).toBeDefined();
        expect(state.selector?.title).toBe("Select Model");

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
        expect(res.message).toContain("Active model switched to:");
        expect(state.selector).toBeNull();
      } finally {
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

    it("runs first-time onboarding wizard through provider, model, and effort selection", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
      const savedEnv = { ...process.env };
      delete process.env.GEMINI_API_KEY;
      delete process.env.GOOGLE_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.DEEPSEEK_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.MISTRAL_API_KEY;
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const { CredentialManager } = await import("@rylow/ai");
        const store = new Map<string, string>();
        const credManager = new CredentialManager({
          rylowHome: tmpDir,
          credentialsPath: path.join(tmpDir, "credentials.json"),
          keyring: {
            isAvailable: () => true,
            getPassword: async (_service, account) => store.get(account) ?? null,
            setPassword: async (_service, account, password) => {
              store.set(account, password);
            },
            deletePassword: async (_service, account) => {
              store.delete(account);
            },
          },
        });

        const { runOnboardingWizard } = await import("../src/interactive/onboarding.js");
        const wizardPromise = runOnboardingWizard(app, credManager);

        // Helper to wait for selector with expected title
        const waitForSelector = async (expected: string) => {
          for (let i = 0; i < 150; i++) {
            if (app.getState().selector?.title.includes(expected)) return;
            await new Promise((r) => setTimeout(r, 10));
          }
        };

        // Step 1: Provider selection
        await waitForSelector("Step 1/4");
        expect(app.getState().selector?.title).toContain("Step 1/4: Choose AI Provider");
        // Press Enter to pick first provider (Google Gemini)
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 2: Model selection
        await waitForSelector("Step 2/4");
        expect(app.getState().selector?.title).toContain("Step 2/4: Choose Model");
        // Press Enter to pick first model (gemini-2.5-flash)
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 3: Effort selection
        await waitForSelector("Step 3/4");
        expect(app.getState().selector?.title).toContain("Step 3/4: Reasoning Effort");
        // Press Enter to pick medium effort
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 4: Auth configuration
        await waitForSelector("Step 4/4");
        expect(app.getState().selector?.title).toContain(
          "Step 4/4: Configure Google Gemini Authentication",
        );
        // Navigate down to "I'll set GEMINI_API_KEY in environment" and press enter
        app.handleInput({
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const result = await wizardPromise;
        expect(result.completed).toBe(true);
        expect(result.model).toBe("google/gemini-2.5-flash");
        expect(result.effort).toBe("medium");
        expect(app.getState().model).toBe("google/gemini-2.5-flash");
        expect(app.getState().status.effort).toBe("medium");
      } finally {
        process.env = savedEnv;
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
        expect(res2.message).toContain("Approval mode updated to: plan");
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
        expect(res.message).toContain("Configured providers:");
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
        expect(res.message).toContain("Started new session:");
        expect(app.getState().sessionId).not.toBe(prevSessionId);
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
        expect(resEmpty.message).toContain("No tasks or objective in session ledger yet.");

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
        expect(resPopulated.message).toContain("Task Ledger");
        expect(resPopulated.message).toContain("Migrate database schema");
        expect(resPopulated.message).toContain("[✓] t1: Create migration scripts");
        expect(resPopulated.message).toContain("[◐] t2: Run integration checks");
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
        expect(res.message).toContain("Context Budget & Manifest:");
        expect(res.message).toContain("Effective Budget:");
        expect(res.message).toContain("Utilization:");
        expect(res.message).toContain("Sections");
        expect(res.message).toContain("system");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/compact informs user that real model summarizer is pending (P01-T06)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-compact-test-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/compact", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Compaction requires a model summarizer");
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
        expect(resHit.message).toContain("Recall search results");
        expect(resHit.message).toContain("evt_rec_02");
        expect(resHit.message).toContain("ERR_POSTGRES_DEADLOCK");

        // 4. Search with --around mode
        const resAround = await executeSlashCommand("/recall --around evt_rec_01", app.getState());
        expect(resAround.handled).toBe(true);
        expect(resAround.message).toContain("evt_rec_01");
        expect(resAround.message).toContain("neighboring context events");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/undo restores workspace to previous checkpoint", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-undo-test-"));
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
        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          checkpointManager: cm,
          io,
          plain: true,
        });
        await app.init();

        const res = await executeSlashCommand("/undo", app.getState(), cm);
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Restored workspace to checkpoint");

        // Verify file reverted to version 1
        const restoredContent = await fs.readFile(testFile, "utf8");
        expect(restoredContent).toBe("version 1");
      } finally {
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
          io,
          plain: true,
        });

        await app.init();
        await app.runTurn("Hi");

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

    it("P04-T05: queues concurrent submissions, blocks mutating slash commands mid-turn, and runs prompts sequentially", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-concurrent-turn-"));
      try {
        const { io } = createMockIo();

        let activeAgentRuns = 0;
        let maxActiveAgentRuns = 0;

        // Scripted client that delays 100ms per turn
        const delayingClient: ModelClient = {
          stream: (_req: NormalizedRequest): AsyncIterable<StreamEvent> => {
            return (async function* () {
              activeAgentRuns += 1;
              maxActiveAgentRuns = Math.max(maxActiveAgentRuns, activeAgentRuns);
              try {
                yield { type: "start", model: "mock-model" };
                await new Promise((r) => setTimeout(r, 100));
                yield { type: "text.delta", text: "Answer after delay" };
                yield {
                  type: "end",
                  stopReason: "end_turn",
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: "Answer after delay" }],
                  },
                };
              } finally {
                activeAgentRuns -= 1;
              }
            })();
          },
        };

        const app = new InteractiveApp({
          workspaceRoot: tmpDir,
          modelClient: delayingClient,
          io,
          plain: true,
        });

        await app.init();

        // Send first prompt via composer submission
        app.handleInput({
          type: "paste",
          text: "First prompt",
        });
        app.handleInput({
          type: "key",
          key: "enter",
          kind: "press",
        });

        expect(app.getState().isRunning).toBe(true);

        // Try submitting a blocked slash command mid-turn
        app.handleInput({
          type: "paste",
          text: "/model openai/gpt-4o",
        });
        app.handleInput({
          type: "key",
          key: "enter",
          kind: "press",
        });

        const blockedNotice = app
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n");
        expect(blockedNotice).toContain("Finish or interrupt (Esc) the current turn first.");

        // Send second prompt while first is running
        app.handleInput({
          type: "paste",
          text: "Second prompt",
        });
        app.handleInput({
          type: "key",
          key: "enter",
          kind: "press",
        });

        // Verify it was queued
        const queuedNotice = app
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n");
        expect(queuedNotice).toContain("queued: Second prompt");

        // Wait until both complete
        let retries = 0;
        while (
          (app.getState().isRunning || app.getState().queuedPrompts.length > 0) &&
          retries < 50
        ) {
          await new Promise((r) => setTimeout(r, 20));
          retries++;
        }

        expect(app.getState().isRunning).toBe(false);
        expect(app.getState().queuedPrompts).toHaveLength(0);
        // CRITICAL: runAgent was never active twice simultaneously!
        expect(maxActiveAgentRuns).toBe(1);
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
