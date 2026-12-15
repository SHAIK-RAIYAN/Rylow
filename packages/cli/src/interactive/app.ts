import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import type { ModelClient } from "@rylow/ai";
import {
  ApprovalRuleManager,
  type CheckpointManager,
  classifyPromptIntent,
  createModelReviewer,
  currentGitBranch,
  type Orchestrator,
  redactSecrets,
  runAgent,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
  type ToolRegistry,
} from "@rylow/core";
import {
  type ApprovalMode,
  isPerfDebugEnabled,
  PerfTrace,
  RYLOW_VERSION,
  type RylowEvent,
} from "@rylow/protocol";
import { DIFF_PREVIEW_TOOLS, previewChange, previewWriteDiff } from "@rylow/tools";
import {
  APPROVAL_DIFF_ROWS,
  type AutocompleteItem,
  approvalCardComponent,
  autocompleteComponent,
  type BackgroundColor,
  backgroundFromEnv,
  buildTheme,
  composerComponent,
  createComposerState,
  createInputModalState,
  createRenderer,
  createSelectorState,
  detectCaps,
  diffRowCount,
  getFilteredItems,
  getFilteredSuggestions,
  type InputEvent,
  inputModalComponent,
  isKnownCommand,
  probeTerminal,
  type RenderCtx,
  type Renderer,
  renderBanner,
  renderHeader,
  rylowDarkTheme,
  type SelectorItem,
  type SelectorState,
  SPINNER_INTERVAL_MS,
  selectorComponent,
  shortenHome,
  themeNeedsBackground,
} from "@rylow/tui";
import { createRuntime, NO_MODEL_MESSAGE, type Runtime } from "../runtime/bootstrap.js";
import { confirmSkillViaSelector } from "./commands/skills.js";
import { executeSlashCommand, isBlockedWhileRunning } from "./commands.js";
import { formatActionableError } from "./errors.js";
import { appendHistory, type HistoryFile, historyFile, loadHistory } from "./history.js";
import { runOnboardingWizard, shouldRunOnboarding } from "./onboarding.js";
import { buildFrame, reduceEvent, replayTranscript } from "./reducer.js";
import type { InteractiveAppOptions, InteractiveState, SelectorOptions } from "./types.js";

/** Slash commands after which the system prompt must be rebuilt. */
const PROMPT_AFFECTING_COMMANDS = new Set([
  "/mode",
  "/model",
  "/init",
  "/memory",
  "/setup",
  "/skills",
]);

const BLOCKED_WHILE_RUNNING_MESSAGE = "Finish or interrupt (Esc) the current turn first.";

/**
 * InteractiveApp coordinates the terminal TUI, session store, agent runner,
 * approval dialogs, and slash commands.
 */
export class InteractiveApp {
  readonly options: InteractiveAppOptions;
  workspaceRoot: string;
  private runtime!: Runtime;
  private renderer!: Renderer;
  private state!: InteractiveState;
  private ruleManager: ApprovalRuleManager;
  private checkpointManager!: CheckpointManager;
  private toolRegistry!: ToolRegistry;
  private modelClient!: ModelClient;
  private renderCtx!: RenderCtx;
  private activeAbortController: AbortController | null = null;
  private lastSigintTime = Number.NEGATIVE_INFINITY;
  private isExiting = false;
  private renderScheduled = false;
  private exitPromiseResolve?: (code: number) => void;
  private selectorResolve?: ((item: SelectorItem<unknown> | null) => void) | undefined;
  /** Called with the highlighted item as the person moves through the open selector. */
  private selectorHighlight?: ((item: SelectorItem<unknown>) => void) | undefined;
  /** True while the first-run wizard is open: Ctrl+C then ends the program (exit 130). */
  private setupActive = false;
  private inputModalResolve?: ((val: string | null) => void) | undefined;
  private removeProcessHandlers?: (() => void) | undefined;
  private agentsTimer?: ReturnType<typeof setInterval> | undefined;
  /** Animation ticker: runs only while a turn is in progress and the UI animates. */
  private ticker?: ReturnType<typeof setInterval> | undefined;
  private noticeTimer?: ReturnType<typeof setTimeout> | undefined;
  /** Prompt history on disk (~/.rylow/history.jsonl, per workspace). */
  private history?: HistoryFile | undefined;
  private historyErrorShown = false;
  /** Set when a shell command ran this turn, so the git branch is re-read when it ends. */
  private branchMayHaveChanged = false;
  /** True on a live TUI (not plain, not a screen reader), where spinners and timers redraw. */
  private animate = false;
  /** Terminal background, probed once at startup when the theme depends on it. */
  private terminalBackground: BackgroundColor | undefined;
  /** Opt-in startup and per-turn latency diagnostics (RYLOW_DEBUG_PERF=1). */
  private startupPerf: PerfTrace | undefined;
  private activeTurnPerf: PerfTrace | undefined;
  private awaitingFirstDeltaRender = false;

  constructor(options: InteractiveAppOptions = {}) {
    this.options = options;
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.ruleManager = new ApprovalRuleManager();
  }

  async init(): Promise<void> {
    const env = this.options.io?.env ?? process.env;
    const perf = new PerfTrace(isPerfDebugEnabled(env));
    this.startupPerf = perf;

    // Settings, model, mode, effort, theme, model client, tools, session and
    // checkpoints all come from the shared runtime bootstrap.
    this.runtime = await createRuntime({
      cwd: this.workspaceRoot,
      flags: {
        model: this.options.model,
        mode: this.options.mode,
        theme: this.options.theme,
        effort: this.options.effort,
      },
      modelClient: this.options.modelClient,
      toolRegistry: this.options.toolRegistry,
      session: this.options.session,
      checkpoints: this.options.checkpointManager,
      trusted: this.options.trusted,
      confirmSkill: (skill) => confirmSkillViaSelector(this.state, skill),
      perf,
      deferMcpStart: true,
    });
    this.workspaceRoot = this.runtime.workspaceRoot;
    this.checkpointManager = this.runtime.checkpoints;
    this.toolRegistry = this.runtime.toolRegistry;
    this.modelClient = this.runtime.modelClient;

    // Reuse branch resolved during bootstrap (falls back only when a custom runtime omits it).
    const gitBranch = this.runtime.gitBranch;
    const stdout = (this.options.io?.stdout ?? process.stdout) as NodeJS.WritableStream;
    const stdin = (this.options.io?.stdin ?? process.stdin) as NodeJS.ReadableStream;
    const isTTY = Boolean(
      (env.RYLOW_TEST_TTY ?? process.env.RYLOW_TEST_TTY) === "1" ||
        (stdout as unknown as { isTTY?: boolean }).isTTY,
    );

    const ui = this.runtime.settings.ui;
    const caps = detectCaps(env, {
      isTTY,
      overrideColorDepth: this.options.noColor ? 0 : undefined,
      forceAscii: Boolean(this.options.ascii) || ui.ascii,
    });

    const rendererKind = this.options.plain ? "plain" : isTTY ? "pi-tui" : "plain";

    // A theme that follows the terminal ("auto") needs its background: ask the
    // terminal once, quickly, and only on a real TTY; fall back to COLORFGBG, then dark.
    if (themeNeedsBackground(this.runtime.theme, this.runtime.customThemes)) {
      this.terminalBackground = backgroundFromEnv(env);
      if (isTTY && rendererKind === "pi-tui" && caps.colorDepth > 0) {
        const stopProbe = perf.startTimer("terminal_probe");
        this.terminalBackground =
          (await this.probeBackground(stdin, stdout, env)) ?? this.terminalBackground;
        stopProbe();
      }
    }
    const stopThemeBuild = perf.startTimer("theme_build");
    const built = buildTheme(this.runtime.theme, {
      custom: this.runtime.customThemes,
      colors: ui.colors,
      background: this.terminalBackground,
    });
    stopThemeBuild();
    if (built.warning) this.runtime.settingsWarnings.push(built.warning);

    // Screen readers get linear output with no animation (RYLOW_SCREEN_READER=1 is
    // also honored by createRenderer).
    const screenReader = ui.screenReader === "on" || env.RYLOW_SCREEN_READER === "1";
    const stopRendererCreate = perf.startTimer("renderer_create");
    this.renderer = createRenderer(caps, {
      kind: rendererKind,
      stdout,
      stdin,
      theme: built.theme,
      cols: (stdout as { columns?: number }).columns,
      rows: (stdout as { rows?: number }).rows,
      screenReader,
      reducedMotion: ui.reducedMotion,
    });
    stopRendererCreate();
    this.animate = rendererKind === "pi-tui" && !screenReader;

    const session = this.runtime.session;
    const initialModel = this.runtime.model;
    const initialMode: ApprovalMode = this.runtime.mode;

    this.state = {
      workspaceRoot: this.workspaceRoot,
      sessionId: session.getState().meta.id,
      session,
      model: initialModel,
      mode: initialMode,
      allowYolo: this.runtime.settings.permissions.allowYolo,
      isRunning: false,
      now: this.options.clock,
      columns: () => this.renderCtx.width,
      replay: (events) => replayTranscript(this.state, events, this.renderCtx),
      showReasoning: ui.showReasoning,
      queuedPrompts: [],
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: createComposerState(),
      approvalPrompt: null,
      status: {
        model: initialModel,
        mode: initialMode,
        contextPercent: undefined,
        costUsd: undefined,
        isFree: initialModel.startsWith("ollama/"),
        effort: this.runtime.effort,
        gitBranch,
      },
      contextWindowOf: (model) => this.runtime.modelInfoFor(model)?.contextWindow ?? undefined,
      costUsd: 0,
      totalTokens: 0,
      theme: this.runtime.theme,
      orchestrator: this.orchestrator(),
      customThemeNames: this.runtime.customThemes.map((t) => t.name),
      setTheme: (themeName: string) => {
        const next = buildTheme(themeName, {
          custom: this.runtime.customThemes,
          colors: this.runtime.settings.ui.colors,
          background: this.terminalBackground,
        });
        this.state.theme = themeName;
        if (!this.renderer.setTheme) return false;
        this.renderer.setTheme(next.theme);
        this.renderCtx.theme = next.theme as RenderCtx["theme"];
        this.render();
        return true;
      },
      openSelector: this.options.plain
        ? undefined
        : async <T = string>(
            title: string,
            items: SelectorItem<T>[],
            options?: SelectorOptions<T>,
          ): Promise<SelectorItem<T> | null> => {
            return this.openSelector(title, items, options);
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
      mcp: this.runtime.mcp,
      compact: (focus) => this.runtime.compactNow({ model: this.state.model, focus }),
      review: {
        reviewerFn: createModelReviewer({
          modelClient: this.runtime.modelClient,
          modelInfoFor: (ref) => this.runtime.modelInfoFor(ref),
          sessionId: session.getState().meta.id,
        }),
        catalog: this.runtime.catalog,
      },
      sessionIndex: this.runtime.sessionIndex,
    };
    // Subagents follow the model, mode and approvals the person has set right now.
    this.runtime.setAgentSource({
      model: () => this.state.model,
      mode: () => this.state.mode,
      rules: () => [
        ...this.ruleManager.getSessionRules(),
        ...(this.runtime.settings.permissions.rules ?? []),
      ],
    });

    const resolverObj = (
      this.renderer as unknown as { getResolver?: () => { getTheme: () => unknown } }
    ).getResolver?.();
    const resolvedTheme = (resolverObj?.getTheme() ?? rylowDarkTheme) as RenderCtx["theme"];

    // Prompt history: the last 500 prompts typed in this workspace.
    const stopHistLoad = perf.startTimer("history_load");
    this.history = historyFile(this.runtime.rylowHome, this.workspaceRoot);
    this.state.composer.history = loadHistory(this.history);
    stopHistLoad();

    this.renderCtx = {
      width: this.renderer.size.cols,
      rows: this.renderer.size.rows,
      caps: this.renderer.caps,
      theme: resolvedTheme,
      // Spinners hold still when motion is off, and wherever nothing redraws live.
      reducedMotion: ui.reducedMotion || !this.animate,
      tick: 0,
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

    if (!this.options.plain) {
      this.state.committedLines.push(
        ...renderBanner(
          {
            model: this.state.model,
            mode: this.state.mode,
            version: RYLOW_VERSION,
          },
          this.renderCtx,
        ),
      );
    }
    this.state.committedLines.push(
      renderHeader(
        {
          version: RYLOW_VERSION,
          cwd: shortenHome(this.workspaceRoot, os.homedir()),
          branch: gitBranch,
        },
        this.renderCtx,
      ),
    );
    // Settings problems are shown once, right under the banner.
    for (const warning of this.runtime.settingsWarnings) {
      this.state.committedLines.push([{ text: `⚠ ${warning}`, style: "status.segment.ctx.warn" }]);
    }

    const stopRendererStart = perf.startTimer("renderer_start");
    await this.renderer.start({ mode: this.options.plain ? "inline" : "fullscreen" });
    stopRendererStart();

    // Subagent progress does not pass through the main loop's events: poll the orchestrator
    // so the status line follows the number of running agents.
    const orchestrator = this.orchestrator();
    if (orchestrator) {
      this.agentsTimer = setInterval(() => {
        if (orchestrator.getRunningCount() !== (this.state.status.subagents ?? 0)) {
          this.scheduleRender();
        }
      }, 500);
      this.agentsTimer.unref();
    }
  }

  /**
   * Asks the terminal for its background color (OSC 11) once, with a 100 ms
   * limit. Raw mode is on only while asking, so the reply is not line-buffered.
   */
  private async probeBackground(
    stdin: NodeJS.ReadableStream,
    stdout: NodeJS.WritableStream,
    env: NodeJS.ProcessEnv,
  ): Promise<BackgroundColor | undefined> {
    const tty = stdin as unknown as { setRawMode?: (mode: boolean) => void };
    try {
      tty.setRawMode?.(true);
      const caps = await probeTerminal(stdin, stdout, env, { isTTY: true, timeoutMs: 100 });
      return caps.background;
    } catch {
      return undefined;
    } finally {
      try {
        tty.setRawMode?.(false);
      } catch {
        // not a TTY
      }
    }
  }

  private now(): number {
    return this.options.clock ? this.options.clock() : Date.now();
  }

  /**
   * Starts the animation ticker: it bumps the spinner frame and redraws, and
   * runs only while a turn is in progress. With reduced motion the spinner is
   * still, so it ticks once a second, just enough to keep the timers moving.
   * No ticker at all where nothing redraws live (plain output, screen readers).
   */
  private startTicker(): void {
    if (this.ticker || this.isExiting || !this.animate) return;
    const ms = this.renderCtx.reducedMotion ? 1000 : SPINNER_INTERVAL_MS;
    this.ticker = setInterval(() => {
      this.state.tick = (this.state.tick ?? 0) + 1;
      this.renderCtx.tick = this.state.tick;
      this.scheduleRender();
    }, ms);
    this.ticker.unref();
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  /** Shows a short message above the status line for `ms`; it never enters scrollback. */
  private showNotice(text: string, ms: number): void {
    this.state.notice = { text, until: this.now() + ms };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = undefined;
      this.state.notice = undefined;
      this.scheduleRender();
    }, ms);
    this.noticeTimer.unref();
    this.scheduleRender();
  }

  /** The orchestrator in use: one injected through options, else the runtime's own. */
  private orchestrator(): Orchestrator | undefined {
    return this.options.orchestrator ?? this.runtime.orchestrator;
  }

  getRenderer(): Renderer {
    return this.renderer;
  }

  getState(): InteractiveState {
    return this.state;
  }

  render(): void {
    if (this.isExiting) return;
    // Live count for the status line ("agents: 2 running").
    this.state.status.subagents = this.orchestrator()?.getRunningCount() ?? 0;
    const frame = buildFrame(this.state, this.renderCtx);
    this.renderer.render(frame);
    if (this.awaitingFirstDeltaRender && this.activeTurnPerf?.enabled) {
      this.awaitingFirstDeltaRender = false;
      const offset = this.activeTurnPerf.mark("first_render");
      this.activeTurnPerf.setCounter("firstRenderMs", offset);
    }
  }

  /**
   * Coalesces renders: keypresses and streaming deltas mark the frame dirty
   * and one render runs on the next turn of the event loop. Direct render()
   * is kept for start, exit and resize.
   */
  scheduleRender(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    setImmediate(() => {
      this.renderScheduled = false;
      this.render();
    });
  }

  async openSelector<T = string>(
    title: string,
    items: SelectorItem<T>[],
    options?: SelectorOptions<T>,
  ): Promise<SelectorItem<T> | null> {
    return new Promise<SelectorItem<T> | null>((resolve) => {
      this.state.selector = createSelectorState(
        title,
        items as SelectorItem<unknown>[],
      ) as SelectorState<unknown>;
      this.selectorHighlight = options?.onHighlight as
        | ((item: SelectorItem<unknown>) => void)
        | undefined;
      this.selectorResolve = resolve as (item: SelectorItem<unknown> | null) => void;
      this.scheduleRender();
    });
  }

  async openTextInput(
    title: string,
    options?: { placeholder?: string; masked?: boolean },
  ): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      this.state.inputModal = createInputModalState(title, options);
      this.inputModalResolve = resolve;
      this.scheduleRender();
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

    // Any other key dismisses a transient notice.
    if (this.state.notice && ev.type === "key") this.state.notice = undefined;

    // Esc answers an open approval with "deny" and interrupts a running turn;
    // it never exits. (Selectors and input modals handle Esc themselves.)
    if (
      ev.type === "key" &&
      ev.key === "escape" &&
      !this.state.selector &&
      !this.state.inputModal &&
      (this.state.approvalPrompt || this.state.isRunning)
    ) {
      this.interrupt();
      this.scheduleRender();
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
        this.scheduleRender();
        return;
      }
      if (typeof choice === "string") {
        const resolve = this.inputModalResolve;
        this.inputModalResolve = undefined;
        this.state.inputModal = null;
        resolve?.(choice);
        this.scheduleRender();
        return;
      }
      this.scheduleRender();
      return;
    }

    // 1. Approval mode
    if (this.state.approvalPrompt) {
      const prompt = this.state.approvalPrompt;
      // Up/Down scroll a long diff preview.
      if (prompt.diff && ev.type === "key" && ev.kind !== "release") {
        const total = diffRowCount(prompt.diff);
        const step = ev.key === "pagedown" ? APPROVAL_DIFF_ROWS : ev.key === "down" ? 1 : 0;
        const back = ev.key === "pageup" ? APPROVAL_DIFF_ROWS : ev.key === "up" ? 1 : 0;
        if (step || back) {
          const max = Math.max(0, total - APPROVAL_DIFF_ROWS);
          prompt.diffOffset = Math.min(max, Math.max(0, (prompt.diffOffset ?? 0) + step - back));
          this.scheduleRender();
          return;
        }
      }
      const decisionChoice = approvalCardComponent.handleInput?.(ev, {
        tool: prompt.name,
        args: prompt.args,
        risk: prompt.risk,
      }) as "once" | "session" | "always" | "deny" | "edit" | null | undefined;

      if (decisionChoice) {
        void this.resolveApproval(decisionChoice).catch((err) => this.showError(err));
      }
      return;
    }

    // 2. Interactive Selector mode (e.g. /model, /theme, /effort)
    if (this.state.selector) {
      const choice = selectorComponent.handleInput?.(ev, this.state.selector);
      if (choice === "cancel") {
        const resolve = this.selectorResolve;
        this.selectorResolve = undefined;
        this.selectorHighlight = undefined;
        this.state.selector = null;
        resolve?.(null);
        this.scheduleRender();
        return;
      }
      if (choice && typeof choice === "object") {
        this.selectorHighlight = undefined;
        const resolve = this.selectorResolve;
        this.selectorResolve = undefined;
        this.state.selector = null;
        resolve?.(choice as SelectorItem<unknown>);
        this.scheduleRender();
        return;
      }
      if (this.selectorHighlight) {
        const shown = getFilteredItems(this.state.selector);
        const current = shown[Math.min(this.state.selector.selectedIndex, shown.length - 1)];
        if (current) this.selectorHighlight(current);
      }
      this.scheduleRender();
      return;
    }

    // 3. Autocomplete popup interaction
    if (this.state.autocomplete && this.state.autocomplete.items.length > 0) {
      if (ev.type === "key" && (ev.key === "up" || ev.key === "down")) {
        autocompleteComponent.handleInput?.(ev, this.state.autocomplete);
        this.scheduleRender();
        return;
      }
      if (ev.type === "key" && ev.key === "escape") {
        this.state.autocomplete = null;
        this.scheduleRender();
        return;
      }
      const plainEnter = ev.type === "key" && ev.key === "enter" && !ev.shift && !ev.alt;
      if (plainEnter && isKnownCommand(this.state.composer.buffer)) {
        // A complete command (with or without arguments) runs as typed: the
        // composer below submits it, whatever suggestion is highlighted.
        this.state.autocomplete = null;
      } else if (ev.type === "key" && (ev.key === "tab" || plainEnter)) {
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
            this.submit(cmd);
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

    // Handle chat viewport scrolling in fullscreen mode (PageUp / PageDown / End on empty buffer / mouse wheel)
    if (!this.options.plain) {
      if (ev.type === "key" && ev.kind !== "release") {
        const pageStep = Math.max(3, Math.floor((this.renderer.size.rows - 6) / 2));
        if (ev.key === "pageup") {
          this.state.chatScrollOffset = (this.state.chatScrollOffset ?? 0) + pageStep;
          this.scheduleRender();
          return;
        }
        if (ev.key === "pagedown") {
          this.state.chatScrollOffset = Math.max(0, (this.state.chatScrollOffset ?? 0) - pageStep);
          this.scheduleRender();
          return;
        }
        if (ev.key === "end" && this.state.composer.buffer === "") {
          if ((this.state.chatScrollOffset ?? 0) !== 0) {
            this.state.chatScrollOffset = 0;
            this.scheduleRender();
            return;
          }
        }
      } else if (ev.type === "mouse") {
        if (ev.action === "wheel") {
          // SGR wheel: bit 0 === 0 is wheel up (64), bit 0 === 1 is wheel down (65)
          const delta = (ev.button & 1) === 0 ? 3 : -3;
          this.state.chatScrollOffset = Math.max(0, (this.state.chatScrollOffset ?? 0) + delta);
          this.scheduleRender();
        }
        return;
      }
    }

    // 4. Normal composer mode
    const submitted = composerComponent.handleInput?.(ev, this.state.composer, this.renderCtx) as
      | string
      | null
      | undefined;
    if (typeof submitted === "string") {
      this.state.autocomplete = null;
      this.submit(submitted);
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

  /**
   * Ctrl+C: first undo whatever is in progress (approval, selector or modal,
   * running turn); otherwise clear the composer; otherwise a second press
   * within 2 s exits with code 130.
   */
  private handleCtrlC(): void {
    const now = this.now();
    const pressedRecently = now - this.lastSigintTime < 2000;
    this.lastSigintTime = now;

    // Ctrl+C in the setup wizard: close the open modal, then leave (130).
    if (this.setupActive) {
      this.interrupt();
      this.exit(130);
      return;
    }

    if (this.interrupt()) {
      this.scheduleRender();
      return;
    }
    if (this.state.composer.buffer.length > 0) {
      this.state.composer.buffer = "";
      this.state.composer.cursor = 0;
      this.state.autocomplete = null;
      this.scheduleRender();
      return;
    }
    if (pressedRecently) {
      this.exit(130);
      return;
    }
    this.showNotice("Press Ctrl+C again to exit", 2000);
  }

  /**
   * Shared by Ctrl+C and Esc: denies an open approval, cancels an open
   * selector or input modal, and aborts a running turn that is not already
   * aborting. Returns true when it did any of these.
   */
  private interrupt(): boolean {
    let handled = false;
    const approval = this.state.approvalPrompt;
    if (approval) {
      this.state.approvalPrompt = null;
      approval.resolve({ decision: "deny", reason: "Interrupted" });
      handled = true;
    }
    if (this.state.selector) {
      const resolve = this.selectorResolve;
      this.selectorResolve = undefined;
      this.selectorHighlight = undefined;
      this.state.selector = null;
      resolve?.(null);
      handled = true;
    }
    if (this.state.inputModal) {
      const resolve = this.inputModalResolve;
      this.inputModalResolve = undefined;
      this.state.inputModal = null;
      resolve?.(null);
      handled = true;
    }
    const controller = this.activeAbortController;
    if (this.state.isRunning && controller && !controller.signal.aborted) {
      controller.abort();
      this.state.interrupting = true;
      handled = true;
    }
    return handled;
  }

  /** Runs a submission without letting a failure become an unhandled rejection. */
  private submit(text: string): void {
    const env = this.options.io?.env ?? process.env;
    const turnPerf = new PerfTrace(isPerfDebugEnabled(env));
    this.activeTurnPerf = turnPerf;
    turnPerf.mark("enter_received");
    this.state.chatScrollOffset = 0;
    const stopHistory = turnPerf.startTimer("history_persist");
    this.recordHistory(text);
    stopHistory();
    void this.handleSubmission(text).catch((err) => this.showError(err));
  }

  /** Saves a submitted prompt to the history file; a save problem is shown once as a notice. */
  private recordHistory(text: string): void {
    if (!this.history) return;
    const problem = appendHistory(this.history, text, this.now());
    if (problem && !this.historyErrorShown) {
      this.historyErrorShown = true;
      this.showNotice(problem, 5000);
    }
  }

  private showError(err: unknown): void {
    this.state.committedLines.push(
      ...formatActionableError(err, {
        model: this.state.model,
        workspaceRoot: this.workspaceRoot,
        mode: this.state.mode,
      }),
    );
    this.scheduleRender();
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

    // Record session/always rules before answering, so the loop's next
    // policy check already sees them.
    if (choice === "once" || choice === "session" || choice === "always" || choice === "deny") {
      try {
        await this.ruleManager.resolveDecision({
          decision: choice,
          tool: prompt.name,
          args: prompt.args,
          risk: prompt.risk,
          workspaceRoot: this.workspaceRoot,
        });
      } catch (err) {
        // e.g. "always" is refused for R3 actions: the user still approved
        // this one call, but no rule is stored.
        decision = "approve_once";
        this.state.committedLines.push([
          {
            text: `⚠ ${err instanceof Error ? err.message : String(err)}. Approved once instead.`,
            style: "status.segment.ctx.warn",
          },
        ]);
      }
    }

    prompt.resolve({ decision, reason });
    this.scheduleRender();
  }

  private async handleSubmission(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) {
      this.scheduleRender();
      return;
    }

    // Slash command branch
    if (text.startsWith("/")) {
      const name = text.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (this.state.isRunning && isBlockedWhileRunning(text)) {
        this.state.committedLines.push([
          { text: BLOCKED_WHILE_RUNNING_MESSAGE, style: "status.segment.ctx.warn" },
        ]);
        this.scheduleRender();
        return;
      }
      const res = await executeSlashCommand(text, this.state, this.checkpointManager);
      if (PROMPT_AFFECTING_COMMANDS.has(name)) {
        await this.runtime.refreshSystemPrompt({ mode: this.state.mode, model: this.state.model });
      }
      if (res.message) {
        for (const line of res.message.split("\n")) {
          this.state.committedLines.push([{ text: line, style: "text" }]);
        }
      }
      if (res.quit) {
        this.exit(0);
        return;
      }
      this.scheduleRender();
      return;
    }

    // Run agent turn
    await this.runTurn(text);
  }

  async runTurn(prompt: string): Promise<void> {
    if (!this.state.model) {
      this.state.committedLines.push([
        { text: NO_MODEL_MESSAGE, style: "status.segment.ctx.warn" },
      ]);
      this.scheduleRender();
      return;
    }
    // One runAgent per session at a time: a prompt sent mid-turn waits its turn.
    if (this.state.isRunning) {
      this.state.queuedPrompts.push(prompt);
      this.state.committedLines.push([
        { text: `queued: ${prompt.slice(0, 60)}`, style: "text.subtle" },
      ]);
      this.scheduleRender();
      return;
    }
    const env = this.options.io?.env ?? process.env;
    const turnPerf =
      this.activeTurnPerf && !this.activeTurnPerf.summary().marks.turn_started
        ? this.activeTurnPerf
        : new PerfTrace(isPerfDebugEnabled(env));
    this.activeTurnPerf = turnPerf;
    this.awaitingFirstDeltaRender = false;
    turnPerf.mark("turn_started");

    this.state.isRunning = true;
    this.state.lifecycleStatus = undefined;
    this.state.interrupting = false;
    this.state.reasoning = undefined;
    this.state.turnStartedAt = this.now();
    this.activeAbortController = new AbortController();
    this.startTicker();
    this.scheduleRender();

    try {
      const intentRes = classifyPromptIntent(prompt);
      if (intentRes.intent !== "greeting") {
        const stopMcpWait = turnPerf.startTimer("mcp_wait");
        await this.runtime.waitForMcp();
        stopMcpWait();
      }
      const outcome = await runAgent(
        {
          prompt,
          projectRoot: this.workspaceRoot,
          session: this.state.session,
          model: this.state.model,
          modelInfo: this.runtime.modelInfoFor(this.state.model),
          effort: this.state.status.effort,
          mode: this.state.mode,
          // Read per tool call: /mode and approvals given mid-turn apply at once.
          getMode: () => this.state.mode,
          getRules: () => [
            ...this.ruleManager.getSessionRules(),
            ...(this.runtime.settings.permissions.rules ?? []),
          ],
          isTrusted: this.runtime.trusted,
          sandbox: this.runtime.sandboxContext,
          allowYolo: this.runtime.settings.permissions.allowYolo,
          maxTurns: this.runtime.settings.budget.maxTurns,
          maxCostUsd: this.runtime.settings.budget.maxCostUsd,
          checks: {
            verifyOnFinish: this.runtime.settings.checks.verifyAfterEdit,
            kinds: this.runtime.settings.checks.verifyKinds,
            maxFixAttempts: this.runtime.settings.checks.maxFixAttempts,
          },
          systemPrompt: this.runtime.systemPrompt,
          signal: this.activeAbortController.signal,
          perf: turnPerf,
          greetingFastPath: true,
          onEvent: (event: RylowEvent) => {
            if (event.type === "assistant.delta" && event.data.textDelta) {
              this.awaitingFirstDeltaRender = true;
            }
            reduceEvent(this.state, event, this.renderCtx);
            if (event.type === "tool.started" && event.data.name === "shell") {
              this.branchMayHaveChanged = true;
            }
            // A write's diff is computed from the file before the tool writes it
            // (synchronously, so it cannot race the write).
            if (event.type === "tool.proposed" && event.data.name === "write_file") {
              const card = this.state.activeToolCards.get(event.data.callId);
              const diff = previewWriteDiff(event.data.args, this.workspaceRoot);
              if (card && diff) card.diff = redactSecrets(diff);
            }
            this.scheduleRender();
          },
          onApprovalRequest: async (
            promptData: ToolApprovalPrompt,
          ): Promise<ToolApprovalResponse> => {
            const card = this.state.activeToolCards.get(promptData.callId);
            if (card) card.status = "awaiting-approval";
            // Edit tools show what will change before the user answers.
            let diff: string | undefined;
            if (DIFF_PREVIEW_TOOLS.has(promptData.name)) {
              const preview = await previewChange(
                promptData.name,
                promptData.args,
                this.workspaceRoot,
              );
              if (preview) diff = redactSecrets(preview);
            }
            return new Promise((resolve) => {
              this.state.approvalPrompt = {
                ...promptData,
                diff,
                diffOffset: 0,
                resolve,
              };
              this.scheduleRender();
            });
          },
        },
        {
          modelClient: this.modelClient,
          toolRegistry: this.toolRegistry,
          sessionStore: this.state.session,
          checkpointManager: this.checkpointManager,
          orchestrator: this.orchestrator(),
          ...this.runtime.contextDeps(),
        },
      );

      if (outcome?.status === "cancelled") {
        this.state.committedLines.push([
          { text: "⊘ Interrupted by user", style: "tool.cancelled" },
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
          { text: "⊘ Interrupted by user", style: "tool.cancelled" },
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
      this.state.interrupting = false;
      this.state.lifecycleStatus = undefined;
      this.stopTicker();
      // A shell command may have switched branches: look again (git runs inside the
      // turn's lifetime, bounded to 1 s, so nothing outlives it).
      if (this.branchMayHaveChanged) {
        this.branchMayHaveChanged = false;
        this.state.status.gitBranch = await currentGitBranch(this.workspaceRoot);
      }
      // An interrupted run may leave its approval card open; it no longer applies.
      this.state.approvalPrompt = null;
      this.activeAbortController = null;
      this.scheduleRender();
      if (turnPerf.enabled) {
        const stderr = (this.options.io?.stderr ?? process.stderr) as {
          write: (s: string) => unknown;
        };
        stderr.write(turnPerf.formatReport("turn"));
      }
      this.activeTurnPerf = undefined;
    }

    const next = this.state.queuedPrompts.shift();
    if (next !== undefined && !this.isExiting) {
      await this.runTurn(next);
    }
  }

  /**
   * Starts the interactive application session.
   */
  async start(): Promise<number> {
    // Created first, so an exit requested at any point (even during the trust
    // prompt or the initial prompt) resolves start().
    const exited = new Promise<number>((resolve) => {
      this.exitPromiseResolve = resolve;
    });
    await this.init();
    this.installProcessHandlers();
    const stopFirstFrame = this.startupPerf?.startTimer("first_frame");
    this.render();
    stopFirstFrame?.();
    if (this.startupPerf?.enabled) {
      const stderr = (this.options.io?.stderr ?? process.stderr) as {
        write: (s: string) => unknown;
      };
      stderr.write(this.startupPerf.formatReport("startup"));
    }
    await this.confirmWorkspaceTrust();

    // First-run wizard: only when the runtime found no model to use (no flag, no
    // RYLOW_MODEL, no saved model, no provider with a key, no local Ollama model)
    // and the person has not skipped it before.
    if (
      !this.isExiting &&
      shouldRunOnboarding(Boolean(this.options.plain), {
        hasExplicitModel: Boolean(this.options.model),
        modelResolved: Boolean(this.state.model),
        skipped: this.runtime.settings.onboarding?.skipped === true,
      })
    ) {
      if (this.options.plain) {
        this.state.committedLines.push(
          ...renderBanner(
            { model: this.state.model, mode: this.state.mode, compact: true },
            this.renderCtx,
          ),
        );
        this.render();
      }
      this.setupActive = true;
      try {
        await runOnboardingWizard(this);
      } finally {
        this.setupActive = false;
      }
      if (!this.isExiting) {
        await this.runtime.refreshSystemPrompt({ mode: this.state.mode, model: this.state.model });
        this.render();
      }
    }

    if (!this.state.model) {
      this.state.committedLines.push([
        { text: NO_MODEL_MESSAGE, style: "status.segment.ctx.warn" },
      ]);
      this.render();
    }

    this.showUpdateNotice();

    // If initial prompt provided, execute it immediately
    if (this.options.prompt && !this.isExiting) {
      await this.runTurn(this.options.prompt);
    }

    return exited;
  }

  /**
   * Looks for a newer release without blocking start-up (settings.update.checkOnStartup,
   * 24 h cache) and shows one dim line above the status line when there is one.
   * Never runs under tests or CI unless a check function is injected.
   */
  private showUpdateNotice(): void {
    if (!this.runtime.settings.update.checkOnStartup || this.isExiting) return;
    const quiet = process.env.VITEST || process.env.CI || process.env.RYLOW_NO_UPDATE_CHECK;
    const check =
      this.options.updateCheck ??
      (quiet ? undefined : () => import("../update/checker.js").then((m) => m.checkForUpdate()));
    if (!check) return;
    void check()
      .then((r) => {
        if (!r.updateAvailable || this.isExiting) return;
        const now = this.options.clock ? this.options.clock() : Date.now();
        this.state.notice = {
          text: `Update available ${r.currentVersion} → ${r.latestVersion} · run "rylow update"`,
          until: now + 20_000,
        };
        this.scheduleRender();
      })
      .catch(() => undefined);
  }

  /**
   * Restores the terminal on every way out of the process: normal exit,
   * signals, and crashes. Without this a crash leaves the shell in raw mode
   * with the cursor hidden. Removed again in exit().
   */
  private installProcessHandlers(): void {
    const proc = this.options.processEvents ?? process;
    const stderr = (this.options.io?.stderr ?? process.stderr) as { write: (s: string) => unknown };
    const restore = () => this.renderer.restoreTerminalSync?.();
    const onSignal = (code: number) => () => {
      restore();
      this.exit(code);
    };
    const onCrash = (kind: string) => (err: unknown) => {
      restore();
      const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
      stderr.write(`\nRylow crashed (${kind}): ${redactSecrets(detail)}\n`);
      process.exitCode = 1;
      this.exit(1);
    };
    const handlers: Array<[string, (...args: unknown[]) => void]> = [
      ["exit", restore],
      // SIGINT only arrives when the terminal is not in raw mode (raw mode
      // delivers Ctrl+C as a key) or when sent by another process.
      ["SIGINT", onSignal(130)],
      ["SIGTERM", onSignal(143)],
      ["SIGHUP", onSignal(129)],
      ["uncaughtException", onCrash("uncaught exception")],
      ["unhandledRejection", onCrash("unhandled rejection")],
    ];
    for (const [event, handler] of handlers) proc.once(event, handler);
    this.removeProcessHandlers = () => {
      for (const [event, handler] of handlers) proc.off(event, handler);
    };
  }

  /**
   * Asks once per folder whether the user trusts it, and persists the answer.
   * Untrusted folders run every edit and command through an approval prompt.
   */
  private async confirmWorkspaceTrust(): Promise<void> {
    if (!this.runtime.trustDecided && this.state.openSelector) {
      const choice = await this.state.openSelector(`Trust this folder? ${this.workspaceRoot}`, [
        { id: "no", label: "No", description: "Ask before every edit and command" },
        { id: "yes", label: "Yes", description: "Allow your approval mode and project settings" },
      ]);
      try {
        await this.runtime.setTrusted(choice?.id === "yes");
      } catch (err) {
        this.state.committedLines.push([
          {
            text: `⚠ ${err instanceof Error ? err.message : String(err)}`,
            style: "status.segment.ctx.warn",
          },
        ]);
      }
    }
    if (!this.runtime.trusted) {
      this.state.committedLines.push([
        {
          text: "This folder is not trusted: edits and commands ask for approval first.",
          style: "text.subtle",
        },
      ]);
    }
    this.render();
  }

  /** Releases runtime resources (session store, recall index) without running the UI loop. */
  async dispose(): Promise<void> {
    await this.runtime?.dispose();
  }

  exit(code = 0): void {
    if (this.isExiting) return;
    this.isExiting = true;
    this.removeProcessHandlers?.();
    this.removeProcessHandlers = undefined;
    if (this.agentsTimer) clearInterval(this.agentsTimer);
    this.agentsTimer = undefined;
    this.stopTicker();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    // Abort a running turn and answer anything still waiting on the user.
    this.interrupt();
    this.renderer
      .stop()
      .then(() => this.runtime?.dispose())
      .catch((err) => {
        const stderr = (this.options.io?.stderr ?? process.stderr) as {
          write: (s: string) => unknown;
        };
        stderr.write(`Rylow shutdown error: ${err instanceof Error ? err.message : String(err)}\n`);
      })
      .finally(() => {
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
