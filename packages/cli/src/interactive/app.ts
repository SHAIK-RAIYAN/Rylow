import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import type { ModelClient } from "@rylow/ai";
import {
  ApprovalRuleManager,
  type CheckpointManager,
  type PolicyRule,
  redactSecrets,
  runAgent,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
  type ToolRegistry,
} from "@rylow/core";
import type { ApprovalMode, RylowEvent } from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import {
  type AutocompleteItem,
  approvalCardComponent,
  autocompleteComponent,
  composerComponent,
  createComposerState,
  createInputModalState,
  createRenderer,
  createSelectorState,
  DEFAULT_SLASH_COMMANDS,
  detectCaps,
  getFilteredSuggestions,
  type InputEvent,
  inputModalComponent,
  type RenderCtx,
  type Renderer,
  renderBanner,
  rylowDarkTheme,
  type SelectorItem,
  type SelectorState,
  selectorComponent,
} from "@rylow/tui";
import { createRuntime, type Runtime, synthesizeFallbackModelInfo } from "../runtime/bootstrap.js";
import { executeSlashCommand } from "./commands.js";
import { formatActionableError } from "./errors.js";
import { runOnboardingWizard, shouldRunOnboarding } from "./onboarding.js";
import { buildFrame, reduceEvent } from "./reducer.js";
import type { InteractiveAppOptions, InteractiveState } from "./types.js";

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
  private runtime!: Runtime;
  private checkpointManager!: CheckpointManager;
  private toolRegistry!: ToolRegistry;
  private modelClient!: ModelClient;
  private renderCtx!: RenderCtx;
  private loadedProjectLocalRules: PolicyRule[] = [];
  private activeAbortController: AbortController | null = null;
  private lastSigintTime = 0;
  private isExiting = false;
  private exitPromiseResolve?: (code: number) => void;
  private selectorResolve?: ((item: SelectorItem<unknown> | null) => void) | undefined;
  private inputModalResolve?: ((val: string | null) => void) | undefined;
  private exitHandlers: Array<{
    event: string;
    // biome-ignore lint/suspicious/noExplicitAny: standard process event listener signature
    listener: (...args: any[]) => void;
  }> = [];

  constructor(options: InteractiveAppOptions = {}) {
    this.options = options;
    this.workspaceRoot = canonicalWorkspaceRoot(options.workspaceRoot ?? process.cwd());
    this.ruleManager = new ApprovalRuleManager();
  }

  async init(): Promise<void> {
    const env = this.options.io?.env ?? process.env;
    const stdout = (this.options.io?.stdout ?? process.stdout) as NodeJS.WritableStream;
    const stdin = (this.options.io?.stdin ?? process.stdin) as NodeJS.ReadableStream;
    const isTTY = Boolean(
      env.RYLOW_TEST_TTY === "1" ||
        process.env.RYLOW_TEST_TTY === "1" ||
        (stdout as unknown as { isTTY?: boolean }).isTTY,
    );

    this.runtime = await createRuntime({
      cwd: this.workspaceRoot,
      env,
      flags: {
        model: this.options.model,
        mode: this.options.mode,
        theme: this.options.theme,
        effort: this.options.effort,
        apiKey: this.options.apiKey,
      },
      session: this.options.session,
      modelClient: this.options.modelClient,
      toolRegistry: this.options.toolRegistry,
      checkpoints: this.options.checkpointManager,
      isTrusted: this.options.isTrusted,
    });

    this.checkpointManager = this.runtime.checkpoints;
    this.toolRegistry = this.runtime.toolRegistry;
    this.modelClient = this.runtime.modelClient;
    await this.loadProjectLocalRules();

    const caps = detectCaps(env, {
      isTTY,
      overrideColorDepth: this.options.noColor ? 0 : undefined,
    });

    const rendererKind = this.options.plain ? "plain" : isTTY ? "pi-tui" : "plain";
    const initialTheme = this.options.theme ?? this.runtime.theme ?? "dark";

    this.renderer = createRenderer(caps, {
      kind: rendererKind,
      stdout,
      stdin,
      theme: initialTheme,
    });

    const session = this.runtime.session;
    const sessionState = session.getState();
    const explicitSessionModel =
      sessionState.model.main && sessionState.model.main !== "unconfigured"
        ? sessionState.model.main
        : undefined;
    const initialModel = this.options.model ?? explicitSessionModel ?? this.runtime.model;
    const initialMode: ApprovalMode = this.options.mode ?? this.runtime.mode ?? "ask";

    this.state = {
      workspaceRoot: this.workspaceRoot,
      sessionId: session.getState().meta.id,
      session,
      model: initialModel,
      mode: initialMode,
      isRunning: false,
      queuedPrompts: [],
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: createComposerState("Ask Rylow or type /help..."),
      approvalPrompt: null,
      status: {
        model: initialModel || "unconfigured",
        mode: initialMode,
        contextPercent: undefined,
        costUsd: undefined,
        isFree: initialModel.startsWith("ollama/"),
        effort: this.runtime.effort,
        gitBranch: undefined,
      },
      costUsd: 0,
      totalTokens: 0,
      theme: initialTheme,
      rylowHome: env.RYLOW_HOME?.trim() ? env.RYLOW_HOME.trim() : undefined,
      orchestrator: this.options.orchestrator,
      refreshSystemPrompt: (overrides) => this.runtime.refreshSystemPrompt(overrides),
      setTheme: (themeName: string) => {
        this.state.theme = themeName;
        if (this.renderer.setTheme) {
          this.renderer.setTheme(themeName);
        }
        const resolverObj = (
          this.renderer as unknown as { getResolver?: () => { getTheme: () => unknown } }
        ).getResolver?.();
        if (resolverObj) {
          this.renderCtx.theme = resolverObj.getTheme() as RenderCtx["theme"];
          this.render();
          return true;
        }
        return false;
      },
      openSelector: this.options.plain
        ? undefined
        : async <T = string>(
            title: string,
            items: SelectorItem<T>[],
          ): Promise<SelectorItem<T> | null> => {
            return this.openSelector(title, items);
          },
      openTextInput: this.options.plain
        ? undefined
        : async (
            title: string,
            opts?: { placeholder?: string; masked?: boolean },
          ): Promise<string | null> => {
            return this.openTextInput(title, opts);
          },
      inputModal: null,
      app: this,
    };

    const resolverObj = (
      this.renderer as unknown as { getResolver?: () => { getTheme: () => unknown } }
    ).getResolver?.();
    const resolvedTheme = (resolverObj?.getTheme() ?? rylowDarkTheme) as RenderCtx["theme"];

    this.renderCtx = {
      width: this.renderer.size.cols,
      rows: this.renderer.size.rows,
      caps: this.renderer.caps,
      theme: resolvedTheme,
    };

    // Listen to resize
    this.renderer.onResize((size) => {
      this.renderCtx.width = size.cols;
      this.renderCtx.rows = size.rows;
      this.render();
    });

    // Wire input
    this.renderer.onInput((ev) => {
      this.handleInput(ev);
    });

    // Welcome banner with RYLOW ASCII logo, version, tagline, and safety disclaimer
    const bannerLines = renderBanner(
      {
        model: this.state.model || "unconfigured",
        mode: this.state.mode,
        compact: Boolean(this.options.plain),
      },
      this.renderCtx,
    );
    this.state.committedLines.push(...bannerLines);

    for (const warning of this.runtime.settingsWarnings) {
      this.state.committedLines.push([{ text: `⚠ ${warning}`, style: "status.segment.ctx.warn" }]);
    }

    await this.renderer.start();
  }

  getRenderer(): Renderer {
    return this.renderer;
  }

  getState(): InteractiveState {
    return this.state;
  }

  private renderScheduled = false;

  scheduleRender(): void {
    if (this.isExiting) return;
    if (!this.renderScheduled) {
      this.renderScheduled = true;
      setImmediate(() => {
        this.renderScheduled = false;
        this.render();
      });
    }
  }

  render(): void {
    if (this.isExiting) return;
    const frame = buildFrame(this.state, this.renderCtx);
    this.renderer.render(frame);
  }

  async openSelector<T = string>(
    title: string,
    items: SelectorItem<T>[],
  ): Promise<SelectorItem<T> | null> {
    return new Promise<SelectorItem<T> | null>((resolve) => {
      this.state.selector = createSelectorState(
        title,
        items as SelectorItem<unknown>[],
      ) as SelectorState<unknown>;
      this.selectorResolve = resolve as (item: SelectorItem<unknown> | null) => void;
      this.render();
    });
  }

  async openTextInput(
    title: string,
    options?: { placeholder?: string; masked?: boolean },
  ): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      this.state.inputModal = createInputModalState(title, options);
      this.inputModalResolve = resolve;
      this.render();
    });
  }

  /**
   * Dispatches input events (keys, paste) to approval dialog, selector, autocomplete, or composer.
   */
  handleInput(ev: InputEvent): void {
    if (this.isExiting) return;

    // Handle Ctrl+C
    if (ev.type === "key" && ev.key === "char" && ev.ctrl && ev.text === "c") {
      this.handleCtrlC();
      return;
    }

    // Handle Esc
    if (ev.type === "key" && ev.key === "escape") {
      this.handleEscape();
      return;
    }

    // 0. Input Modal mode (e.g. API key entry)
    if (this.state.inputModal) {
      const choice = inputModalComponent.handleInput?.(ev, this.state.inputModal);
      if (choice === "cancel") {
        const resolve = this.inputModalResolve;
        this.inputModalResolve = undefined;
        this.state.inputModal = null;
        resolve?.(null);
        this.render();
        return;
      }
      if (typeof choice === "string") {
        const resolve = this.inputModalResolve;
        this.inputModalResolve = undefined;
        this.state.inputModal = null;
        resolve?.(choice);
        this.render();
        return;
      }
      this.render();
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

    // 2. Interactive Selector mode (e.g. /model, /theme, /effort)
    if (this.state.selector) {
      const choice = selectorComponent.handleInput?.(ev, this.state.selector);
      if (choice === "cancel") {
        const resolve = this.selectorResolve;
        this.selectorResolve = undefined;
        this.state.selector = null;
        resolve?.(null);
        this.render();
        return;
      }
      if (choice && typeof choice === "object") {
        const resolve = this.selectorResolve;
        this.selectorResolve = undefined;
        this.state.selector = null;
        resolve?.(choice as SelectorItem<unknown>);
        this.render();
        return;
      }
      this.render();
      return;
    }

    // 3. Autocomplete popup interaction
    if (this.state.autocomplete && this.state.autocomplete.items.length > 0) {
      if (ev.type === "key" && (ev.key === "up" || ev.key === "down")) {
        autocompleteComponent.handleInput?.(ev, this.state.autocomplete);
        this.render();
        return;
      }
      if (ev.type === "key" && ev.key === "escape") {
        this.state.autocomplete = null;
        this.render();
        return;
      }
      if (ev.type === "key" && (ev.key === "tab" || ev.key === "enter")) {
        if (ev.key === "enter") {
          const trimmedBuf = this.state.composer.buffer.trim();
          const cmdPart = trimmedBuf.split(/\s+/)[0] ?? "";
          const isKnown =
            this.state.autocomplete.items.some(
              (item) => item.command.toLowerCase() === cmdPart.toLowerCase(),
            ) ||
            DEFAULT_SLASH_COMMANDS.some(
              (item) => item.command.toLowerCase() === cmdPart.toLowerCase(),
            );

          if (isKnown) {
            // If trimmed buffer exactly equals a known command (or a command plus arguments),
            // submit the buffer as typed and ignore the highlighted suggestion.
            this.state.autocomplete = null;
            this.state.composer.buffer = "";
            this.state.composer.cursor = 0;
            void this.handleSubmission(trimmedBuf).catch((err) => this.showError(err));
            return;
          }
        }

        const chosen = autocompleteComponent.handleInput?.(ev, this.state.autocomplete) as
          | AutocompleteItem
          | "dismiss"
          | null
          | undefined;
        if (chosen && typeof chosen === "object") {
          this.state.autocomplete = null;
          if (ev.key === "enter" && !chosen.args?.includes("<")) {
            // Self-contained command: submit immediately
            const cmd = chosen.command;
            this.state.composer.buffer = "";
            this.state.composer.cursor = 0;
            void this.handleSubmission(cmd).catch((err) => this.showError(err));
            return;
          }
          // Tab or command needing args: complete into buffer
          this.state.composer.buffer = `${chosen.command} `;
          this.state.composer.cursor = this.state.composer.buffer.length;
          this.scheduleRender();
          return;
        }
      }
    }

    // Handle Ctrl+D on empty buffer (EOF exit)
    if (
      ev.type === "key" &&
      ev.key === "char" &&
      ev.ctrl &&
      ev.text === "d" &&
      this.state.composer.buffer === ""
    ) {
      this.exit(0);
      return;
    }

    // 4. Normal composer mode
    const submitted = composerComponent.handleInput?.(ev, this.state.composer) as
      | string
      | null
      | undefined;
    if (typeof submitted === "string") {
      this.state.autocomplete = null;
      void this.handleSubmission(submitted).catch((err) => this.showError(err));
      return;
    }

    // 5. Update autocomplete state based on buffer prefix
    const buf = this.state.composer.buffer.trimStart();
    if (buf.startsWith("/")) {
      const suggestions = getFilteredSuggestions(buf);
      this.state.autocomplete = {
        prefix: buf,
        items: suggestions,
        selectedIndex: 0,
      };
    } else {
      this.state.autocomplete = null;
    }

    // Re-render composer cursor/typing changes
    this.scheduleRender();
  }

  private showError(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    this.state.committedLines.push([{ text: `Error: ${msg}`, style: "status.segment.ctx.warn" }]);
    this.render();
  }

  private handleCtrlC(): void {
    let handledModalOrPrompt = false;

    // 1. If an approval prompt is open, resolve it with {decision:"deny", reason:"Interrupted"} and clear it
    if (this.state.approvalPrompt) {
      const prompt = this.state.approvalPrompt;
      this.state.approvalPrompt = null;
      prompt.resolve({ decision: "deny", reason: "Interrupted" });
      handledModalOrPrompt = true;
    }

    // 2. If a selector or input modal is open, resolve it with null and close it
    if (this.state.selector) {
      const resolve = this.selectorResolve;
      this.selectorResolve = undefined;
      this.state.selector = null;
      resolve?.(null);
      handledModalOrPrompt = true;
    }
    if (this.state.inputModal) {
      const resolve = this.inputModalResolve;
      this.inputModalResolve = undefined;
      this.state.inputModal = null;
      resolve?.(null);
      handledModalOrPrompt = true;
    }

    // 3. If a turn is running and not yet aborted, abort it, show Interrupting…, and record timestamp
    if (
      this.state.isRunning &&
      this.activeAbortController &&
      !this.activeAbortController.signal.aborted
    ) {
      this.activeAbortController.abort();
      this.state.lifecycleStatus = undefined;
      this.state.committedLines.push([{ text: "Interrupting…", style: "status.segment.ctx.warn" }]);
      this.lastSigintTime = Date.now();
      this.render();
      return;
    }

    if (handledModalOrPrompt) {
      this.render();
      return;
    }

    // 4. If the composer has text, clear it
    if (this.state.composer.buffer.length > 0) {
      this.state.composer.buffer = "";
      this.state.composer.cursor = 0;
      this.state.autocomplete = null;
      this.render();
      return;
    }

    // 5. Else if Ctrl+C was pressed within the last 2 s, exit with code 130
    const now = Date.now();
    if (now - this.lastSigintTime < 2000) {
      this.exit(130);
      return;
    }

    // 6. Else show a dim hint Press Ctrl+C again to exit
    this.lastSigintTime = now;
    this.state.committedLines.push([{ text: "Press Ctrl+C again to exit", style: "text.subtle" }]);
    this.render();
  }

  private handleEscape(): void {
    let changed = false;

    // 1. If an approval prompt is open, resolve it with {decision:"deny", reason:"Interrupted"} and clear it
    if (this.state.approvalPrompt) {
      const prompt = this.state.approvalPrompt;
      this.state.approvalPrompt = null;
      prompt.resolve({ decision: "deny", reason: "Interrupted" });
      changed = true;
    }

    // 2. If a selector or input modal is open, resolve it with null and close it
    if (this.state.selector) {
      const resolve = this.selectorResolve;
      this.selectorResolve = undefined;
      this.state.selector = null;
      resolve?.(null);
      changed = true;
    }
    if (this.state.inputModal) {
      const resolve = this.inputModalResolve;
      this.inputModalResolve = undefined;
      this.state.inputModal = null;
      resolve?.(null);
      changed = true;
    }
    if (this.state.autocomplete) {
      this.state.autocomplete = null;
      changed = true;
    }

    // 3. If a turn is running and not yet aborted, abort it, show Interrupting…
    if (
      this.state.isRunning &&
      this.activeAbortController &&
      !this.activeAbortController.signal.aborted
    ) {
      this.activeAbortController.abort();
      this.state.lifecycleStatus = undefined;
      this.state.committedLines.push([{ text: "Interrupting…", style: "status.segment.ctx.warn" }]);
      changed = true;
    }

    if (changed) {
      this.render();
    }
  }

  private async loadProjectLocalRules(): Promise<void> {
    const localSettingsPath = path.join(this.workspaceRoot, ".rylow", "settings.local.json");
    if (existsSync(localSettingsPath)) {
      try {
        const raw = await fs.readFile(localSettingsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.permissions?.rules)) {
          this.loadedProjectLocalRules = parsed.permissions.rules;
          return;
        }
      } catch {
        // ignore
      }
    }
    this.loadedProjectLocalRules = [];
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
      if (choice === "always") {
        await this.loadProjectLocalRules();
      }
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
      if (this.state.isRunning) {
        const cmdName = text.slice(1).split(/\s+/)[0]?.toLowerCase();
        const blockedCommands = new Set([
          "new",
          "resume",
          "model",
          "platform",
          "setup",
          "compact",
          "undo",
        ]);
        if (cmdName && blockedCommands.has(cmdName)) {
          this.state.committedLines.push([
            {
              text: "Finish or interrupt (Esc) the current turn first.",
              style: "status.segment.ctx.warn",
            },
          ]);
          this.render();
          return;
        }
      }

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

    if (this.state.isRunning) {
      this.state.queuedPrompts.push(text);
      const preview = text.length > 60 ? `${text.slice(0, 60)}...` : text;
      this.state.committedLines.push([{ text: `queued: ${preview}`, style: "text.subtle" }]);
      this.render();
      return;
    }

    // Run agent turn
    await this.runTurn(text);
  }

  async runTurn(prompt: string): Promise<void> {
    this.state.isRunning = true;
    this.state.lifecycleStatus = "Thinking...";
    this.activeAbortController = new AbortController();
    this.render();

    try {
      const currentModelInfo =
        this.state.model && this.state.model === this.runtime.model
          ? this.runtime.modelInfo
          : this.state.model
            ? (this.runtime.catalog.getModel(this.state.model) ??
              synthesizeFallbackModelInfo(this.state.model, this.runtime.registry))
            : this.runtime.modelInfo;

      const outcome = await runAgent(
        {
          prompt,
          projectRoot: this.workspaceRoot,
          session: this.state.session,
          model: this.state.model,
          modelInfo: currentModelInfo,
          effort: this.state.status.effort ?? this.runtime.effort,
          systemPrompt: this.runtime.systemPrompt,
          mode: this.state.mode,
          getMode: () => this.state.mode,
          isTrusted: this.runtime.isTrusted,
          getRules: () => [
            ...this.ruleManager.getSessionRules(),
            ...(this.runtime.settings.permissions.rules ?? []),
            ...this.loadedProjectLocalRules,
          ],
          checks: this.options.checks,
          signal: this.activeAbortController.signal,
          onEvent: (event: RylowEvent) => {
            reduceEvent(this.state, event, this.renderCtx);
            this.scheduleRender();
          },
          onApprovalRequest:
            this.options.onApprovalRequest ??
            ((promptData: ToolApprovalPrompt): Promise<ToolApprovalResponse> => {
              return new Promise((resolve) => {
                this.state.approvalPrompt = {
                  ...promptData,
                  resolve,
                };
                this.render();
              });
            }),
        },
        {
          modelClient: this.modelClient,
          toolRegistry: this.toolRegistry,
          sessionStore: this.state.session,
          checkpointManager: this.checkpointManager,
        },
      );

      if (outcome?.status === "cancelled") {
        this.state.committedLines.push([
          { text: "⊘ Interrupted by user (turn cancelled)", style: "tool.cancelled" },
        ]);
      } else if (outcome?.status === "blocked_checks") {
        const errorLines = formatActionableError(
          new Error(outcome.finalAnswer || "Verification checks failed"),
          {
            model: this.state.model,
            workspaceRoot: this.workspaceRoot,
            mode: this.state.mode,
          },
        );
        this.state.committedLines.push(...errorLines);
      }
    } catch (err) {
      if (this.activeAbortController?.signal.aborted) {
        this.state.committedLines.push([
          { text: "⊘ Interrupted by user (turn cancelled)", style: "tool.cancelled" },
        ]);
      } else {
        const errorLines = formatActionableError(err, {
          model: this.state.model,
          workspaceRoot: this.workspaceRoot,
          mode: this.state.mode,
        });
        this.state.committedLines.push(...errorLines);
      }
      if (process.env.DEBUG || process.env.RYLOW_DEBUG) {
        console.error("[Rylow Fatal Error]:", err);
      }
    } finally {
      this.state.isRunning = false;
      this.state.lifecycleStatus = undefined;
      this.activeAbortController = null;
      this.render();

      if (this.state.queuedPrompts.length > 0) {
        const nextPrompt = this.state.queuedPrompts.shift();
        if (nextPrompt) {
          await this.runTurn(nextPrompt);
        }
      }
    }
  }

  /**
   * Starts the interactive application session.
   */
  async start(): Promise<number> {
    if (!this.state) {
      await this.init();
    }

    const restore = () => {
      (this.renderer as unknown as { restoreTerminalSync?: () => void }).restoreTerminalSync?.();
    };

    const onExit = () => {
      restore();
    };

    const onSigint = () => {
      restore();
      process.exit(130);
    };

    const onSigterm = () => {
      restore();
      process.exit(143);
    };

    const onSighup = () => {
      restore();
      process.exit(129);
    };

    const onUncaughtException = (err: Error) => {
      restore();
      const msg = err?.stack || err?.message || String(err);
      process.stderr.write(`\nUncaught error: ${redactSecrets(msg)}\n`);
      process.exitCode = 1;
    };

    const onUnhandledRejection = (reason: unknown) => {
      restore();
      const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
      process.stderr.write(`\nUnhandled rejection: ${redactSecrets(msg)}\n`);
      process.exitCode = 1;
    };

    this.exitHandlers = [
      { event: "exit", listener: onExit },
      { event: "SIGINT", listener: onSigint },
      { event: "SIGTERM", listener: onSigterm },
      { event: "SIGHUP", listener: onSighup },
      { event: "uncaughtException", listener: onUncaughtException },
      { event: "unhandledRejection", listener: onUnhandledRejection },
    ];

    for (const { event, listener } of this.exitHandlers) {
      process.once(event, listener);
    }

    this.render();

    // Check if first-run onboarding wizard should run
    if (
      shouldRunOnboarding(Boolean(this.options.plain), {
        hasExplicitModel: Boolean(this.options.model),
      })
    ) {
      await runOnboardingWizard(this);
      this.render();
    }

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

    for (const { event, listener } of this.exitHandlers) {
      process.removeListener(event, listener);
    }
    this.exitHandlers = [];

    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort();
    }

    if (this.state.approvalPrompt) {
      const prompt = this.state.approvalPrompt;
      this.state.approvalPrompt = null;
      prompt.resolve({ decision: "deny", reason: "Exiting" });
    }
    if (this.selectorResolve) {
      const resolve = this.selectorResolve;
      this.selectorResolve = undefined;
      this.state.selector = null;
      resolve(null);
    }
    if (this.inputModalResolve) {
      const resolve = this.inputModalResolve;
      this.inputModalResolve = undefined;
      this.state.inputModal = null;
      resolve(null);
    }

    Promise.allSettled([this.renderer.stop(), this.runtime?.dispose()]).finally(() => {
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
