import * as path from "node:path";
import process from "node:process";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import {
  ApprovalRuleManager,
  CheckpointManager,
  computeProjectId,
  runAgent,
  SessionStore,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
  type ToolRegistry,
} from "@rylow/core";
import type { ApprovalMode, RylowEvent } from "@rylow/protocol";
import {
  approvalCardComponent,
  composerComponent,
  createComposerState,
  createRenderer,
  detectCaps,
  type InputEvent,
  type RenderCtx,
  type Renderer,
  rylowDarkTheme,
} from "@rylow/tui";
import { executeSlashCommand } from "./commands.js";
import { buildFrame, reduceEvent } from "./reducer.js";
import { createDefaultToolRegistry } from "./tools.js";
import type { InteractiveAppOptions, InteractiveState } from "./types.js";

class DefaultFallbackModelClient implements ModelClient {
  async *stream(req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    yield { type: "start", model: req.model.id };
    const text =
      "Rylow interactive mode is ready. Connect an AI provider with /login or set an API key in your environment.";
    yield {
      type: "text.delta",
      text,
    };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: {
        role: "assistant",
        content: [{ type: "text", text }],
      },
    };
  }
}

/**
 * InteractiveApp coordinates the terminal TUI, session store, agent runner,
 * approval dialogs, and slash commands.
 */
export class InteractiveApp {
  readonly options: InteractiveAppOptions;
  readonly workspaceRoot: string;
  private renderer!: Renderer;
  private state!: InteractiveState;
  private ruleManager: ApprovalRuleManager;
  private checkpointManager: CheckpointManager;
  private toolRegistry: ToolRegistry;
  private modelClient: ModelClient;
  private renderCtx!: RenderCtx;
  private activeAbortController: AbortController | null = null;
  private lastSigintTime = 0;
  private isExiting = false;
  private exitPromiseResolve?: (code: number) => void;

  constructor(options: InteractiveAppOptions = {}) {
    this.options = options;
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.ruleManager = new ApprovalRuleManager();
    this.checkpointManager =
      options.checkpointManager ??
      new CheckpointManager({
        workspaceRoot: this.workspaceRoot,
        projectId: computeProjectId(this.workspaceRoot),
      });
    this.toolRegistry = options.toolRegistry ?? createDefaultToolRegistry();

    // Default model client (or scripted mock in tests)
    this.modelClient = options.modelClient ?? new DefaultFallbackModelClient();
  }

  async init(): Promise<void> {
    const env = this.options.io?.env ?? process.env;
    const stdout = (this.options.io?.stdout ?? process.stdout) as NodeJS.WritableStream;
    const stdin = (this.options.io?.stdin ?? process.stdin) as NodeJS.ReadableStream;
    const isTTY = Boolean(
      process.env.RYLOW_TEST_TTY === "1" || (stdout as unknown as { isTTY?: boolean }).isTTY,
    );

    const caps = detectCaps(env, {
      isTTY,
      overrideColorDepth: this.options.noColor ? 0 : undefined,
    });

    const rendererKind = this.options.plain ? "plain" : isTTY ? "pi-tui" : "plain";

    this.renderer = createRenderer(caps, {
      kind: rendererKind,
      stdout,
      stdin,
      theme: this.options.theme,
    });

    const session =
      this.options.session ??
      (await SessionStore.create({
        projectRoot: this.workspaceRoot,
        model: this.options.model ?? "openai/gpt-4o",
        mode: this.options.mode ?? "ask",
      }));

    const sessionState = session.getState();
    const initialModel = this.options.model ?? sessionState.model.main ?? "openai/gpt-4o";
    const initialMode: ApprovalMode = this.options.mode ?? sessionState.mode ?? "ask";

    this.state = {
      workspaceRoot: this.workspaceRoot,
      sessionId: session.getState().meta.id,
      session,
      model: initialModel,
      mode: initialMode,
      isRunning: false,
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: createComposerState("Ask Rylow or type /help..."),
      approvalPrompt: null,
      status: {
        model: initialModel,
        mode: initialMode,
        contextPercent: 0,
        costUsd: 0,
        gitBranch: undefined,
      },
      costUsd: 0,
      totalTokens: 0,
      orchestrator: this.options.orchestrator,
    };

    const resolverObj = (
      this.renderer as unknown as { getResolver?: () => { getTheme: () => unknown } }
    ).getResolver?.();
    const resolvedTheme = (resolverObj?.getTheme() ?? rylowDarkTheme) as RenderCtx["theme"];

    this.renderCtx = {
      width: this.renderer.size.cols,
      caps: this.renderer.caps,
      theme: resolvedTheme,
    };

    // Listen to resize
    this.renderer.onResize((size) => {
      this.renderCtx.width = size.cols;
      this.render();
    });

    // Wire input
    this.renderer.onInput((ev) => {
      this.handleInput(ev);
    });

    // Welcome banner
    this.state.committedLines.push([
      { text: "╭─ Rylow Coding Agent · ", style: "border" },
      { text: `model: ${this.state.model}`, style: "accent" },
      { text: ` · mode: ${this.state.mode}`, style: "status.segment.mode" },
      { text: " ─╮", style: "border" },
    ]);
    this.state.committedLines.push([
      {
        text: "│ Type your prompt or /help to see slash commands.",
        style: "text.subtle",
      },
    ]);
    this.state.committedLines.push([
      { text: "╰──────────────────────────────────────────────────╯", style: "border" },
    ]);

    await this.renderer.start();
  }

  getRenderer(): Renderer {
    return this.renderer;
  }

  getState(): InteractiveState {
    return this.state;
  }

  render(): void {
    if (this.isExiting) return;
    const frame = buildFrame(this.state, this.renderCtx);
    this.renderer.render(frame);
  }

  /**
   * Dispatches input events (keys, paste) to either the approval dialog or the composer.
   */
  handleInput(ev: InputEvent): void {
    if (this.isExiting) return;

    // Handle Ctrl+C
    if (ev.type === "key" && ev.key === "char" && ev.ctrl && ev.text === "c") {
      this.handleCtrlC();
      return;
    }

    // 1. Approval mode
    if (this.state.approvalPrompt) {
      const decisionChoice = approvalCardComponent.handleInput?.(ev, {
        tool: this.state.approvalPrompt.name,
        args: this.state.approvalPrompt.args,
        risk: this.state.approvalPrompt.risk,
      }) as "once" | "session" | "always" | "deny" | "edit" | null | undefined;

      if (decisionChoice) {
        this.resolveApproval(decisionChoice);
      }
      return;
    }

    // 2. Normal composer mode
    const submitted = composerComponent.handleInput?.(ev, this.state.composer) as
      | string
      | null
      | undefined;
    if (typeof submitted === "string") {
      this.handleSubmission(submitted);
      return;
    }

    // Re-render composer cursor/typing changes
    this.render();
  }

  private handleCtrlC(): void {
    const now = Date.now();
    if (this.state.isRunning && this.activeAbortController) {
      // First Ctrl+C during turn: abort current turn
      this.activeAbortController.abort();
      this.state.committedLines.push([
        { text: "[Interrupted by user]", style: "status.segment.ctx.warn" },
      ]);
      this.render();
      return;
    }

    if (now - this.lastSigintTime < 2000) {
      // Second Ctrl+C within 2 seconds: exit
      this.exit(130);
      return;
    }

    this.lastSigintTime = now;
    if (this.state.composer.buffer.length > 0) {
      this.state.composer.buffer = "";
      this.state.composer.cursor = 0;
      this.render();
    } else {
      this.state.committedLines.push([
        { text: "Press Ctrl+C again to exit Rylow", style: "text.subtle" },
      ]);
      this.render();
    }
  }

  private async resolveApproval(
    choice: "once" | "session" | "always" | "deny" | "edit",
  ): Promise<void> {
    const prompt = this.state.approvalPrompt;
    if (!prompt) return;

    this.state.approvalPrompt = null;

    let decision: "approve_once" | "approve_session" | "approve_always" | "deny" | "edit" =
      "approve_once";
    let reason: string | undefined;

    switch (choice) {
      case "once":
        decision = "approve_once";
        break;
      case "session":
        decision = "approve_session";
        break;
      case "always":
        decision = "approve_always";
        break;
      case "deny":
        decision = "deny";
        reason = "Denied by user";
        break;
      case "edit":
        decision = "edit";
        reason = "User requested command edit";
        break;
    }

    // Apply rule resolution
    if (choice === "once" || choice === "session" || choice === "always" || choice === "deny") {
      await this.ruleManager.resolveDecision({
        decision: choice,
        tool: prompt.name,
        args: prompt.args,
        risk: prompt.risk,
        workspaceRoot: this.workspaceRoot,
      });
    }

    prompt.resolve({ decision, reason });
    this.render();
  }

  private async handleSubmission(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) {
      this.render();
      return;
    }

    // Slash command branch
    if (text.startsWith("/")) {
      const res = await executeSlashCommand(text, this.state, this.checkpointManager);
      if (res.message) {
        for (const line of res.message.split("\n")) {
          this.state.committedLines.push([{ text: line, style: "text" }]);
        }
      }
      if (res.quit) {
        this.exit(0);
        return;
      }
      this.render();
      return;
    }

    // Run agent turn
    await this.runTurn(text);
  }

  async runTurn(prompt: string): Promise<void> {
    this.state.isRunning = true;
    this.activeAbortController = new AbortController();
    this.render();

    try {
      await runAgent(
        {
          prompt,
          projectRoot: this.workspaceRoot,
          session: this.state.session,
          model: this.state.model,
          mode: this.state.mode,
          signal: this.activeAbortController.signal,
          onEvent: (event: RylowEvent) => {
            reduceEvent(this.state, event, this.renderCtx);
            this.render();
          },
          onApprovalRequest: (promptData: ToolApprovalPrompt): Promise<ToolApprovalResponse> => {
            return new Promise((resolve) => {
              this.state.approvalPrompt = {
                ...promptData,
                resolve,
              };
              this.render();
            });
          },
        },
        {
          modelClient: this.modelClient,
          toolRegistry: this.toolRegistry,
          sessionStore: this.state.session,
          checkpointManager: this.checkpointManager,
        },
      );
    } catch (err) {
      this.state.committedLines.push([
        { text: `[fatal] ${(err as Error).message}`, style: "error" },
      ]);
    } finally {
      this.state.isRunning = false;
      this.activeAbortController = null;
      this.render();
    }
  }

  /**
   * Starts the interactive application session.
   */
  async start(): Promise<number> {
    await this.init();
    this.render();

    // If initial prompt provided, execute it immediately
    if (this.options.prompt) {
      await this.runTurn(this.options.prompt);
    }

    return new Promise<number>((resolve) => {
      this.exitPromiseResolve = resolve;
    });
  }

  exit(code = 0): void {
    if (this.isExiting) return;
    this.isExiting = true;
    this.renderer.stop().finally(() => {
      this.exitPromiseResolve?.(code);
    });
  }
}

/**
 * Entry point helper to launch an interactive session.
 */
export async function runInteractiveApp(options: InteractiveAppOptions = {}): Promise<number> {
  const app = new InteractiveApp(options);
  return app.start();
}
