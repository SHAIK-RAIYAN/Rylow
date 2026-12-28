import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import type { ModelClient } from "@rylow/ai";
import {
  ApprovalRuleManager,
  type CheckpointManager,
  classifyPromptIntent,
  createModelReviewer,
  createToolHooks,
  currentGitBranch,
  type Orchestrator,
  redactSecrets,
  runAgent,
  type ToolApprovalPrompt,
  type ToolApprovalResponse,
  type ToolRegistry,
} from "@rylow/core";
import { type ApprovalMode, isPerfDebugEnabled, PerfTrace, type RylowEvent } from "@rylow/protocol";
import type { AskUserHandler } from "@rylow/tools";
import {
  DIFF_PREVIEW_TOOLS,
  defaultShellJobs,
  previewChange,
  previewWriteDiff,
} from "@rylow/tools";
import {
  APPROVAL_DIFF_ROWS,
  type AutocompleteItem,
  approvalCardComponent,
  autocompleteComponent,
  type BackgroundColor,
  backgroundFromEnv,
  buildTheme,
  bumpBlock,
  clearDraft,
  composerComponent,
  createBlock,
  createComposerState,
  createInputModalState,
  createQuestionState,
  createRenderer,
  createSelectorState,
  detectCaps,
  diffRowCount,
  expandPastes,
  getFilteredItems,
  getFilteredSuggestions,
  type HistoryBlock,
  handleQuestionInput,
  type InputEvent,
  inputModalComponent,
  isKnownCommand,
  type Line,
  lineWidth,
  loadComposerText,
  type MotionProfile,
  type RenderCtx,
  type Renderer,
  renderBlockLines,
  renderWordmark,
  resolveMotionProfile,
  resolveScreenMode,
  rylowDarkTheme,
  type SelectorItem,
  type SelectorState,
  selectorComponent,
  shortenHome,
  themeNeedsBackground,
  toolCardComponent,
} from "@rylow/tui";
import { shortSessionId } from "../commands/resume.js";
import { createRuntime, NO_MODEL_TUI_MESSAGE, type Runtime } from "../runtime/bootstrap.js";
import { QuotaTracker } from "../runtime/quota.js";
import { commitBlock, commitComponent, commitFixedBlock } from "./blocks.js";
import { copyWithOsc52, isFreeModel } from "./commands/shared.js";
import { confirmSkillViaSelector } from "./commands/skills.js";
import { executeSlashCommand, isBlockedWhileRunning } from "./commands.js";
import {
  formatActionableError,
  formatNotice,
  formatStopReason,
  isLocalServerDown,
} from "./errors.js";
import { editInExternalEditor } from "./external-editor.js";
import { FileIndex } from "./file-index.js";
import {
  appendHistory,
  type HistoryFile,
  historyFile,
  loadHistory,
  sanitizeHistoryText,
} from "./history.js";
import { insertMention, mentionAt, mentionPopup, withMentionNote } from "./mentions.js";
import { MotionDriver } from "./motion.js";
import { runOnboardingWizard, shouldRunOnboarding } from "./onboarding.js";
import {
  buildFrame,
  commitAssistantBlock,
  pauseTimer,
  reduceEvent,
  replayTranscript,
  resumeTimer,
  toggleToolOutput,
  toToolCardProps,
  workingMs,
} from "./reducer.js";
import {
  createSettingsService,
  createSettingsView,
  describeUpdate,
  executeUpdateSettings,
  type SettingsService,
  updateSettingsContract,
  updateSettingsInputSchema,
} from "./settings/index.js";
import { createShellOnceClient } from "./shell-turn.js";
import type { InteractiveAppOptions, InteractiveState, SelectorOptions } from "./types.js";
import { VoiceController } from "./voice/controller.js";
import { voiceCredentialProvider } from "./voice/credentials.js";
import { welcomeBox } from "./welcome.js";

/** Slash commands after which the system prompt must be rebuilt. */
const PROMPT_AFFECTING_COMMANDS = new Set([
  "/mode",
  "/model",
  "/init",
  "/memory",
  "/setup",
  "/skills",
]);

/** Rows from the bottom within which a downward scroll lands on the bottom and resumes auto-follow. */
const SCROLL_FOLLOW_THRESHOLD = 1;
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
  /** Everything that moves: one clock, the working row, text pacing, transitions (motion.ts). */
  private motion!: MotionDriver;
  private noticeTimer?: ReturnType<typeof setTimeout> | undefined;
  /** Reads, checks, saves and applies settings (the /settings screen and update_settings). */
  private settingsService?: SettingsService | undefined;
  /** Prompt history on disk (~/.rylow/history.jsonl, per workspace). */
  private history?: HistoryFile | undefined;
  private historyErrorShown = false;
  /** Set when a shell command ran this turn, so the git branch is re-read when it ends. */
  private branchMayHaveChanged = false;
  /** The mode changed during a turn: the system prompt is rebuilt when the turn ends. */
  private promptStale = false;
  /** Turns started this run; the exit line offers "resume" only when there is something to resume. */
  private promptsSent = 0;
  /** True on a live TUI (not plain, not a screen reader), where spinners and timers redraw. */
  private animate = false;
  /** The big wordmark block at the top of the session (ui.banner), for live changes. */
  private wordmarkBlock: HistoryBlock | undefined;
  /** True when the chat runs on the alternate screen (not inline, not plain). */
  private fullscreenChat = false;
  /** Terminal background, probed once at startup when the theme depends on it. */
  private terminalBackground: BackgroundColor | undefined;
  /** Opt-in startup and per-turn latency diagnostics (RYLOW_DEBUG_PERF=1). */
  private startupPerf: PerfTrace | undefined;
  private activeTurnPerf: PerfTrace | undefined;
  private awaitingFirstDeltaRender = false;
  /** Workspace files for @mentions; built in the background the first time "@" is typed. */
  private fileIndex: FileIndex | undefined;
  /** The terminal is handed to an external editor (Ctrl+G): nothing is drawn meanwhile. */
  private editorOpen = false;
  /** Voice input: hold Space, Ctrl+Space, setup, the engine session. */
  private voice?: VoiceController | undefined;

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
      askUser: (question, signal) => this.askUser(question, signal),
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
    // Does this theme's background fill the screen? (fullscreen only; see wantsPaint)

    // COLORFGBG is read for every theme, so /theme auto later still knows the background.
    // The terminal itself is asked (OSC 11) by the renderer probe after the first paint;
    // when it answers, an auto theme switches over (see themeForBackground below).
    this.terminalBackground = backgroundFromEnv(env);
    const stopThemeBuild = perf.startTimer("theme_build");
    const built = buildTheme(this.runtime.theme, {
      custom: this.runtime.customThemes,
      colors: ui.colors,
      background: this.terminalBackground,
    });
    stopThemeBuild();
    if (built.warning) this.runtime.settingsWarnings.push(built.warning);

    const screenMode = resolveScreenMode({
      setting: ui.screen,
      noAltScreen: this.options.noAltScreen,
      screenReader: ui.screenReader === "on" || env.RYLOW_SCREEN_READER === "1",
      env,
    });
    this.fullscreenChat = rendererKind === "pi-tui" && screenMode === "fullscreen";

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
      // ui.mouse: false turns mouse capture off (so the terminal's own selection works).
      mouse: ui.mouse !== false,
      screen: screenMode,
      paintBackground: this.wantsPaint(this.runtime.theme),
      // ui.terminalBackground set|force: the terminal's own background follows the theme (OSC 11).
      terminalBackground: ui.terminalBackground !== "off",
      probe: rendererKind === "pi-tui",
      focusEvents: true,
      themeForBackground: (bg) => this.themeForProbedBackground(bg),
      // TERM=dumb (and other env-driven choices) are read from the app environment.
      env,
    });
    stopRendererCreate();
    // stdin closed (pipe ended, terminal gone): leave cleanly instead of hanging.
    this.renderer.onEof?.(() => this.exit(0));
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
        isFree: initialModel ? isFreeModel(initialModel) : false,
        effort: this.runtime.effort,
        gitBranch,
      },
      localDetector: this.runtime.localDetector,
      quota: new QuotaTracker({
        getModel: () => this.state.model,
        fetchFn: (input, init) => (this.state.fetchFn ?? globalThis.fetch)(input, init),
        onUpdate: (text) => {
          this.state.status.quota = text;
          this.scheduleRender();
        },
      }),
      contextWindowOf: (model) => this.runtime.modelInfoFor(model)?.contextWindow ?? undefined,
      costUsd: 0,
      totalTokens: 0,
      theme: this.runtime.theme,
      orchestrator: this.orchestrator(),
      customThemeNames: this.runtime.customThemes.map((t) => t.name),
      applyLook: () => this.applyLook(),
      setTheme: (themeName: string) => {
        const next = buildTheme(themeName, {
          custom: this.runtime.customThemes,
          colors: this.runtime.settings.ui.colors,
          background: this.terminalBackground,
        });
        this.state.theme = themeName;
        if (!this.renderer.setTheme) return false;
        this.renderer.setTheme(next.theme);
        this.renderer.setPaintBackground?.(this.wantsPaint(themeName));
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
      openTextInput: !this.canPromptSecret()
        ? undefined
        : async (
            title: string,
            opts?: { placeholder?: string; masked?: boolean },
          ): Promise<string | null> => {
            return this.openTextInput(title, opts);
          },
      inputModal: null,
      openSettings: this.options.plain ? undefined : (query) => this.openSettings(query),
      app: this,
      mcp: this.runtime.mcp,
      compact: (focus) => this.runtime.compactNow({ model: this.state.model, focus }),
      review: this.reviewDeps(session.getState().meta.id),
      replaceSession: async (next) => {
        await this.runtime.replaceSession(next);
        // Approvals given with "yes, for this session" belong to the chat that is ending.
        this.ruleManager.clearSessionRules();
        this.state.review = this.reviewDeps(next.getState().meta.id);
      },
      refreshPrompt: async () => {
        await this.runtime.refreshSystemPrompt({ mode: this.state.mode, model: this.state.model });
      },
      copyToClipboard: (text) => {
        return copyWithOsc52({
          text,
          plain: Boolean(this.options.plain),
          env,
          isTTY,
          write: (s) => (stdout as { write: (s: string) => unknown }).write(s),
        });
      },
      sessionIndex: this.runtime.sessionIndex,
    };
    // The model can change Rylow's own settings when asked (always with approval).
    this.toolRegistry.register({
      contract: updateSettingsContract,
      execute: (input) => executeUpdateSettings(input, this.settings()),
    });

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
    this.state.composer.clock = () => this.now();

    this.renderCtx = {
      width: this.renderer.size.cols,
      rows: this.renderer.size.rows,
      caps: this.renderer.caps,
      theme: resolvedTheme,
      // Spinners hold still when motion is off, and wherever nothing redraws live.
      reducedMotion: ui.reducedMotion || !this.animate,
      tick: 0,
    };

    this.motion = new MotionDriver(
      this.motionProfile(),
      {
        state: this.state,
        renderCtx: this.renderCtx,
        requestRender: () => this.scheduleRender(),
        isBackpressured: () => this.renderer.isBackpressured?.() ?? false,
        workingMs: () => workingMs(this.state, this.now()),
      },
      { maxFps: ui.maxFps, fullscreen: !this.options.plain && this.fullscreenChat },
    );
    this.state.onBlockCommitted = (block, kind) => this.motion.transitionIn(block, kind);
    this.initVoice(screenReader);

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
    // The probe may learn the terminal reports key releases after the first paint.
    this.renderer.onProbe?.(() => this.voice?.retryReports());

    // One welcome box, and nothing else: no second header, no safety wall.
    const welcomeOptions = {
      cwd: shortenHome(this.workspaceRoot, os.homedir()),
      branch: gitBranch,
      hasModel: Boolean(this.state.model),
    };
    const welcomePlain = Boolean(this.options.plain) || screenReader;
    const welcomeBase = { ...this.renderCtx };
    // The big RYLOW wordmark above the box (ui.banner "big"; one line when "compact" or narrow).
    // Plain and screen-reader output have no art: the welcome line says it.
    if (!welcomePlain) {
      const reveal = { fraction: 1 };
      const block = createBlock(
        "welcome",
        (at) =>
          renderWordmark({
            cols: at.width,
            unicode: at.caps?.unicode,
            colorDepth: at.caps?.colorDepth,
            compact: this.runtime.settings.ui.banner === "compact",
            reveal: reveal.fraction,
          }),
        "wordmark",
      );
      this.wordmarkBlock = block;
      // Full motion draws it left to right once (300 ms); otherwise it is simply there.
      this.motion.startReveal(block, (f) => {
        reveal.fraction = f;
      });
      this.state.committedLines.push(...renderBlockLines(block, this.renderCtx));
    }
    // A block: the box is laid out again at the width it is drawn at (resize, theme).
    commitBlock(
      this.state,
      "welcome",
      (at) =>
        welcomeBox(
          welcomeOptions,
          { ...welcomeBase, width: at.width, caps: at.caps },
          welcomePlain,
        ),
      this.renderCtx,
    );
    if (this.state.mode === "yolo") {
      this.state.committedLines.push([
        { text: "yolo mode: actions run without asking", style: "status.segment.ctx.warn" },
      ]);
    }
    // Settings problems are shown once, right under the banner.
    for (const warning of this.runtime.settingsWarnings) {
      this.state.committedLines.push([{ text: `⚠ ${warning}`, style: "status.segment.ctx.warn" }]);
    }

    const stopRendererStart = perf.startTimer("renderer_start");
    await this.renderer.start({ mode: this.options.plain ? "inline" : "fullscreen" });
    stopRendererStart();
    this.startVoice();
  }

  /** Builds the voice controller; the screen shows its state (not in plain output). */
  private initVoice(screenReader: boolean): void {
    const plain = Boolean(this.options.plain) || screenReader;
    const controller = new VoiceController({
      workspaceRoot: this.workspaceRoot,
      rylowHome: this.runtime.rylowHome,
      settings: () => this.runtime.settings.voice,
      composer: () => this.state.composer,
      render: () => this.scheduleRender(),
      now: () => this.now(),
      notice: (text, ms) => this.showNotice(text, ms),
      announce: (text) => {
        if (!plain) return;
        this.state.committedLines.push([{ text: `  ${text}`, style: "text.subtle" }]);
        this.scheduleRender();
      },
      plain,
      animated: () => this.animate && this.motion.getProfile().mode === "full",
      waveMode: () => (plain || !this.animate ? "off" : this.motion.getProfile().mode),
      clockNow: () => this.motion.clock.now(),
      focused: () => this.motion.isFocused,
      waveCtx: () => this.renderCtx,
      startTicker: (id, ms, tick) =>
        this.motion.clock.start({ id, intervalMs: ms, tick: (now) => tick(now) }),
      stopTicker: (id) => this.motion.clock.stop(id),
      confirm: plain
        ? undefined
        : async (title, yes, no) => {
            const pick = await this.openSelector(title, [
              { id: "yes", label: yes },
              { id: "no", label: no },
            ]);
            return pick?.id === "yes";
          },
      saveSetting: async (key, value) => {
        const res = await this.settings().apply([{ key, value }], "user", "user");
        if (!res.ok) throw new Error(res.message);
      },
      setKeyReports: (on) => this.renderer.setKeyReports?.(on) ?? false,
      credentials: voiceCredentialProvider(),
      vocabularyExtras: () => this.vocabularyExtras(),
      canArm: () => this.voiceCanArm(true),
      canStart: () => this.voiceCanArm(false),
    });
    this.voice = controller;
    this.state.voiceController = controller;
    if (!plain) this.state.voice = controller.ui;
  }

  /** Voice may start by key only when nothing else owns the keyboard. */
  private voiceCanArm(strict: boolean): boolean {
    const st = this.state;
    if (this.isExiting || this.editorOpen || st.settings) return false;
    if (st.selector || st.approvalPrompt || st.questionPrompt || st.inputModal) return false;
    const c = st.composer;
    if (c.search) return false;
    if (!strict) return true;
    // Holding Space inside a slash command, a shell line or an open popup is never talking.
    if (c.shellMode || c.buffer.trimStart().startsWith("/")) return false;
    return (st.autocomplete?.items.length ?? 0) === 0;
  }

  private vocabularyExtras(): {
    modelIds: string[];
    projectName?: string | undefined;
    branch?: string | undefined;
  } {
    const ids = new Set<string>();
    const bare = (id: string) => id.slice(id.lastIndexOf("/") + 1);
    if (this.state.model) ids.add(bare(this.state.model));
    try {
      for (const m of this.runtime.catalog.listModels()) if (m.id) ids.add(bare(m.id));
    } catch {
      // The word list works without model names.
    }
    return {
      modelIds: [...ids].slice(0, 300),
      projectName: path.basename(this.workspaceRoot),
      branch: this.state.status.gitBranch,
    };
  }

  /** After the first paint: key reports on, and the engine warmed in the background. */
  private startVoice(): void {
    const voice = this.voice;
    if (!voice || !this.runtime.settings.voice.enabled) return;
    voice.applySettings();
    const t = setTimeout(() => void voice.warm(), 1500);
    t.unref();
  }

  /**
   * Subagent progress does not pass through the main loop's events: poll the
   * orchestrator so the status line follows the number of running agents. The
   * poll runs only while a turn or an agent is running; an idle app has no timers.
   */
  private ensureAgentsPoll(): void {
    const orchestrator = this.orchestrator();
    if (!orchestrator || this.agentsTimer || this.isExiting) return;
    this.agentsTimer = setInterval(() => {
      const running = orchestrator.getRunningCount();
      if (running !== (this.state.status.subagents ?? 0)) this.scheduleRender();
      if (running === 0 && !this.state.isRunning) this.stopAgentsPoll();
    }, 500);
    this.agentsTimer.unref();
  }

  private stopAgentsPoll(): void {
    if (this.agentsTimer) clearInterval(this.agentsTimer);
    this.agentsTimer = undefined;
  }

  /**
   * The renderer probe reported the terminal background: an auto theme
   * switches to the matching light or dark twin (one repaint, no restart).
   */
  private themeForProbedBackground(bg: BackgroundColor): RenderCtx["theme"] | undefined {
    this.terminalBackground = bg;
    if (!themeNeedsBackground(this.state?.theme ?? this.runtime.theme, this.runtime.customThemes)) {
      return undefined;
    }
    const next = buildTheme(this.state?.theme ?? this.runtime.theme, {
      custom: this.runtime.customThemes,
      colors: this.runtime.settings.ui.colors,
      background: bg,
    });
    if (this.renderCtx) this.renderCtx.theme = next.theme as RenderCtx["theme"];
    return next.theme;
  }

  /**
   * Does the theme's background fill the screen? ui.paintBackground: "on" always, "off"
   * never, "auto" when a theme was chosen by name (not "auto", which follows the
   * terminal). Only the fullscreen chat paints; inline and plain keep the terminal's.
   */
  private wantsPaint(themeName: string | undefined): boolean {
    if (!this.fullscreenChat) return false;
    const mode = this.runtime.settings.ui.paintBackground;
    if (mode === "off") return false;
    if (mode === "on") return true;
    return !themeNeedsBackground(themeName, this.runtime.customThemes);
  }

  /** ui.paintBackground and ui.banner changed: apply them to the running screen. */
  private applyLook(): void {
    this.renderer.setPaintBackground?.(this.wantsPaint(this.state.theme ?? this.runtime.theme));
    if (this.wordmarkBlock) bumpBlock(this.wordmarkBlock);
    this.scheduleRender();
  }

  private now(): number {
    return this.options.clock ? this.options.clock() : Date.now();
  }

  /** The motion profile for this terminal: ui.motion, env flags, SSH, screen reader, colors. */
  private motionProfile(): MotionProfile {
    const ui = this.runtime.settings.ui;
    const env = this.options.io?.env ?? process.env;
    const caps = this.renderer.caps;
    const detected = detectCaps(env, { isTTY: true });
    return resolveMotionProfile({
      setting: ui.motion,
      legacyReduced: ui.reducedMotion,
      env,
      caps,
      linear: !this.animate,
      conhost: detected.windowsConsole === "conhost",
    });
  }

  /**
   * Starts the working animations (spinner, shimmer, 1 Hz timer) on the one
   * animation clock. They run only while a turn is in progress and the UI
   * animates; plain output and screen readers have none.
   */
  private startTicker(): void {
    if (this.isExiting || !this.animate) return;
    this.motion.setProfile(this.motionProfile());
    this.motion.startWorking();
  }

  private stopTicker(): void {
    this.motion?.stopWorking();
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

  /** The render context (width, theme, capabilities) the app draws with. */
  renderContext(): RenderCtx {
    return this.renderCtx;
  }

  getRenderer(): Renderer {
    return this.renderer;
  }

  getState(): InteractiveState {
    return this.state;
  }

  /** A view that owns the screen and the keyboard (nothing may draw a wave over it). */
  private modalOpen(): boolean {
    const s = this.state;
    return Boolean(
      s.approvalPrompt || s.questionPrompt || s.inputModal || s.selector || s.settings,
    );
  }

  render(): void {
    if (this.isExiting || this.editorOpen) return;
    // Live count for the status line ("agents: 2 running").
    this.state.status.subagents = this.orchestrator()?.getRunningCount() ?? 0;
    // While a turn runs the ticker redraws (and so recounts) anyway; background agents
    // that outlive it get the slow poll, which stops with them.
    if (this.state.status.subagents > 0 && !this.motion?.isWorking) {
      this.ensureAgentsPoll();
    }
    this.motion?.sync();
    if (this.voice && this.state.voice?.wave && this.modalOpen()) this.voice.dropForModal();
    const frame = buildFrame(this.state, this.renderCtx);
    this.renderer.render(frame);
    if (this.awaitingFirstDeltaRender && this.activeTurnPerf?.enabled) {
      this.awaitingFirstDeltaRender = false;
      const offset = this.activeTurnPerf.mark("first_render");
      this.activeTurnPerf.setCounter("firstRenderMs", offset);
    }
    // While scrolled up the renderer keeps the same content on screen as the history
    // grows or reflows; mirror the offset it used so the next frame asks for the same view.
    const used = this.renderer.getScrollOffset?.();
    if (used !== undefined && (this.state.chatScrollOffset ?? 0) !== used) {
      this.state.chatScrollOffset = used;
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
    if (this.isExiting) return null;
    // A second selector replaces the first: the first one's caller gets "cancelled".
    this.selectorResolve?.(null);
    return new Promise<SelectorItem<T> | null>((resolve) => {
      this.state.selector = createSelectorState(
        title,
        items as SelectorItem<unknown>[],
        options?.maxVisible,
      ) as SelectorState<unknown>;
      if (options?.initial !== undefined) {
        const at = items.findIndex((item) => item.id === options.initial);
        if (at > 0) this.state.selector.selectedIndex = at;
      }
      if (options?.fuzzy) this.state.selector.fuzzy = true;
      if (options?.footer) this.state.selector.footer = options.footer;
      if (options?.hotkeys) this.state.selector.hotkeys = options.hotkeys;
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
    if (this.isExiting) return null;
    this.inputModalResolve?.(null);
    // Plain output has no raw mode of its own: a secret must not echo while typed.
    const releaseRaw = options?.masked ? this.holdRawMode() : undefined;
    return new Promise<string | null>((resolve) => {
      this.state.inputModal = createInputModalState(title, options);
      this.inputModalResolve = (val) => {
        releaseRaw?.();
        resolve(val);
      };
      this.scheduleRender();
    });
  }

  /**
   * Dispatches input events (keys, paste) to approval dialog, selector, autocomplete, or composer.
   */
  handleInput(ev: InputEvent): void {
    if (this.isExiting) return;
    // A blurred terminal gets no decorative animation until it is focused again.
    if (ev.type === "focus") this.motion.setFocused(ev.focused);

    // Voice sees keys first: Space held to talk, Ctrl+Space, Esc while listening.
    if (ev.type === "key" && this.voice?.handleKey(ev)) {
      this.scheduleRender();
      return;
    }

    // Handle Ctrl+C
    if (ev.type === "key" && ev.key === "char" && ev.ctrl && ev.text === "c") {
      // Ctrl+C in a history search only ends the search.
      if (this.state.composer.search) {
        composerComponent.handleInput?.(ev, this.state.composer, this.renderCtx);
        this.scheduleRender();
        return;
      }
      this.handleCtrlC();
      return;
    }

    // Any other key dismisses a transient notice.
    if (this.state.notice && ev.type === "key") this.state.notice = undefined;

    // Esc, in order: deny the open approval (that action only; the turn goes on),
    // close an open autocomplete or shortcuts panel, interrupt a running turn. It
    // never exits. (Selectors and input modals handle Esc themselves.)
    if (
      ev.type === "key" &&
      ev.key === "escape" &&
      ev.kind !== "release" &&
      !this.state.selector &&
      !this.state.inputModal
    ) {
      // A question handles Esc itself (close the Other field, then skip).
      if (this.state.questionPrompt) {
        this.handleQuestionEvent(ev);
        return;
      }
      if (this.state.approvalPrompt) {
        void this.resolveApproval("deny").catch((err) => this.showError(err));
        return;
      }
      if (this.state.shortcutsOpen) {
        this.state.shortcutsOpen = false;
        this.scheduleRender();
        return;
      }
      const popupOpen = (this.state.autocomplete?.items.length ?? 0) > 0;
      // Esc always stops a running turn (queued prompts are edited with Up instead).
      if (!popupOpen && !this.state.composer.search && this.state.isRunning) {
        this.interrupt();
        this.scheduleRender();
        return;
      }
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

    // 0b. A question from the model (ask_user)
    if (this.state.questionPrompt) {
      this.handleQuestionEvent(ev);
      return;
    }

    // 1. Approval mode
    if (this.state.approvalPrompt) {
      const prompt = this.state.approvalPrompt;
      // PgUp/PgDn scroll a long diff preview; Up/Down move between the options.
      if (prompt.diff && ev.type === "key" && ev.kind !== "release") {
        const total = diffRowCount(prompt.diff);
        const step = ev.key === "pagedown" ? APPROVAL_DIFF_ROWS : 0;
        const back = ev.key === "pageup" ? APPROVAL_DIFF_ROWS : 0;
        if (step || back) {
          const max = Math.max(0, total - APPROVAL_DIFF_ROWS);
          prompt.diffOffset = Math.min(max, Math.max(0, (prompt.diffOffset ?? 0) + step - back));
          this.scheduleRender();
          return;
        }
      }
      // The card moves props.selected on Up/Down; keep it on the prompt so the
      // highlight survives to the next key press and the next frame.
      const cardProps = {
        tool: prompt.name,
        args: prompt.args,
        risk: prompt.risk,
        selected: prompt.selected,
      };
      const decisionChoice = approvalCardComponent.handleInput?.(ev, cardProps) as
        | "once"
        | "session"
        | "always"
        | "deny"
        | "edit"
        | null
        | undefined;

      if (decisionChoice) {
        void this.resolveApproval(decisionChoice).catch((err) => this.showError(err));
      } else if (cardProps.selected !== prompt.selected) {
        prompt.selected = cardProps.selected;
        this.scheduleRender();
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

    // 2a. The settings screen takes every key while it is open.
    if (this.state.settings) {
      this.state.settings.handleInput(ev);
      return;
    }

    // 2b. Keys that work whatever the composer holds.
    if (ev.type === "key" && ev.kind !== "release") {
      // Shift+Tab cycles the approval mode.
      if (ev.key === "tab" && ev.shift && !ev.ctrl && !ev.alt) {
        this.cycleMode();
        return;
      }
      // Ctrl+G edits the prompt in $VISUAL / $EDITOR.
      if (
        ev.key === "char" &&
        ev.text === "g" &&
        ev.ctrl &&
        !ev.alt &&
        !this.state.composer.search
      ) {
        void this.editInExternalEditor().catch((err) => this.showError(err));
        return;
      }
      // ctrl+o expands (or collapses) the latest tool output; alt+o does it for all.
      if (ev.key === "char" && ev.text === "o" && (ev.ctrl || ev.alt) && !this.options.plain) {
        if (!toggleToolOutput(this.state, this.renderCtx, ev.alt && !ev.ctrl)) {
          this.showNotice("No tool output to expand", 1500);
        }
        this.scheduleRender();
        return;
      }
      // "?" on an empty composer toggles the shortcuts panel.
      if (
        ev.key === "char" &&
        ev.text === "?" &&
        !ev.ctrl &&
        !ev.alt &&
        this.state.composer.buffer === "" &&
        !this.state.composer.shellMode &&
        !this.options.plain
      ) {
        this.state.shortcutsOpen = !this.state.shortcutsOpen;
        this.scheduleRender();
        return;
      }
    }

    // 3a. @file popup: Tab or Enter puts the path in the prompt.
    if (this.state.autocomplete?.kind === "file" && this.state.autocomplete.items.length > 0) {
      if (this.handleFilePopupKey(ev)) return;
    }

    // 3. Autocomplete popup interaction
    if (
      this.state.autocomplete &&
      this.state.autocomplete.kind !== "file" &&
      this.state.autocomplete.items.length > 0
    ) {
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

    // Chat viewport scrolling in fullscreen mode: PgUp/PgDn, mouse wheel, End on an
    // empty composer or Ctrl+End to jump to the latest, Ctrl+Home to the oldest.
    if (!this.options.plain) {
      if (ev.type === "key" && ev.kind !== "release") {
        // A page: the chat area (terminal height minus the composer and status rows), less two rows of overlap.
        const pageStep = Math.max(3, this.renderer.size.rows - 8);
        if (ev.key === "pageup") {
          this.scrollBy(pageStep);
          return;
        }
        if (ev.key === "pagedown") {
          this.scrollBy(-pageStep);
          return;
        }
        if (ev.key === "home" && ev.ctrl) {
          this.scrollBy(Number.MAX_SAFE_INTEGER);
          return;
        }
        if (ev.key === "end" && (ev.ctrl || this.state.composer.buffer === "")) {
          if ((this.state.chatScrollOffset ?? 0) !== 0 || ev.ctrl) {
            this.state.chatScrollOffset = 0;
            this.scheduleRender();
            return;
          }
        }
      } else if (ev.type === "mouse") {
        if (ev.action === "wheel") {
          // SGR wheel: bit 0 === 0 is wheel up (64), bit 0 === 1 is wheel down (65)
          this.scrollBy((ev.button & 1) === 0 ? 3 : -3);
        }
        return;
      }
    }

    // Up on an empty prompt with prompts waiting takes the last one back to edit.
    if (
      ev.type === "key" &&
      ev.key === "up" &&
      ev.kind !== "release" &&
      !ev.ctrl &&
      !ev.alt &&
      this.takeLastQueued()
    ) {
      this.scheduleRender();
      return;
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

    // 5. Update the popups (commands for "/", files for "@") from what is typed.
    this.updateAutocomplete();

    // Re-render composer cursor/typing changes
    this.scheduleRender();
  }

  /** Up on an empty prompt: the newest queued prompt comes back into the composer to edit. */
  private takeLastQueued(): boolean {
    const c = this.state.composer;
    if (this.state.queuedPrompts.length === 0 || c.buffer !== "" || c.search) return false;
    const last = this.state.queuedPrompts.pop() as string;
    loadComposerText(c, last);
    this.showNotice("Queued prompt back in the editor", 1500);
    return true;
  }

  /** Recomputes the "/" command popup and the "@" file popup for the text and cursor now. */
  private updateAutocomplete(): void {
    const c = this.state.composer;
    // Text recalled from the history is not a command being typed: Up/Down keep walking the history.
    if (c.buffer !== "") this.state.shortcutsOpen = false;
    const buf = c.buffer.trimStart();
    if (!c.shellMode && !c.search && buf.startsWith("/") && c.historyIndex === -1) {
      this.state.autocomplete = {
        prefix: buf,
        items: getFilteredSuggestions(buf),
        selectedIndex: 0,
      };
      return;
    }
    if (!c.shellMode && !this.options.plain && mentionAt(c.buffer, c.cursor)) {
      if (!this.fileIndex) {
        this.fileIndex = new FileIndex(this.workspaceRoot);
        void this.fileIndex.start().then(() => {
          if (!this.isExiting && this.state.autocomplete?.kind === "file") {
            this.updateAutocomplete();
            this.scheduleRender();
          }
        });
      }
      this.state.autocomplete = mentionPopup(c, this.fileIndex);
      return;
    }
    this.state.autocomplete = null;
  }

  /** Keys while the @file popup is open. True when the key was used. */
  private handleFilePopupKey(ev: InputEvent): boolean {
    const popup = this.state.autocomplete;
    if (!popup || ev.type !== "key" || ev.kind === "release") return false;
    if (ev.key === "up" || ev.key === "down") {
      autocompleteComponent.handleInput?.(ev, popup);
      this.scheduleRender();
      return true;
    }
    if (ev.key === "escape") {
      this.state.autocomplete = null;
      this.scheduleRender();
      return true;
    }
    const plainEnter = ev.key === "enter" && !ev.shift && !ev.alt;
    if (ev.key === "tab" || plainEnter) {
      const chosen = popup.items[popup.selectedIndex];
      // While the index is still being built there is nothing to insert yet: Enter sends as typed.
      if (!chosen || !this.fileIndex?.ready) return ev.key === "tab";
      insertMention(this.state.composer, chosen.command);
      this.state.autocomplete = null;
      this.scheduleRender();
      return true;
    }
    return false;
  }

  /** Ctrl+G: the prompt goes to $VISUAL/$EDITOR on a temp file; what is saved comes back. */
  private async editInExternalEditor(): Promise<void> {
    if (this.editorOpen) return;
    if (this.state.isRunning) {
      this.showNotice("Wait for the turn to finish, then press Ctrl+G", 2500);
      return;
    }
    const c = this.state.composer;
    const text = (c.shellMode ? "!" : "") + expandPastes(c);
    const env = this.options.io?.env ?? process.env;
    // A live terminal is handed over (alt screen left, raw mode off) and taken back afterwards.
    const suspend = !this.options.plain;
    this.editorOpen = true;
    try {
      if (suspend) await this.renderer.stop("suspend");
      const result = await editInExternalEditor(text, { env });
      if (suspend) await this.renderer.start({ mode: "fullscreen" });
      this.editorOpen = false;
      if (result.ok) {
        c.pastes = undefined;
        c.chipSeq = undefined;
        loadComposerText(c, result.text);
        c.historyIndex = -1;
        this.updateAutocomplete();
      } else {
        this.showNotice(result.error, 5000);
      }
    } finally {
      this.editorOpen = false;
      this.render();
    }
  }

  /** The ask_user tool: shows the question card and resolves with the answer (null: skipped). */
  private askUser(
    input: Parameters<AskUserHandler>[0],
    signal?: AbortSignal,
  ): Promise<{ answers: string[] } | null> {
    if (this.isExiting || signal?.aborted) return Promise.resolve(null);
    this.state.questionPrompt?.resolve(null);
    pauseTimer(this.state);
    return new Promise((resolve) => {
      const onAbort = () => entry.resolve(null);
      const entry: NonNullable<InteractiveState["questionPrompt"]> = {
        state: createQuestionState(input),
        plain: Boolean(this.options.plain),
        resolve: (answer) => {
          signal?.removeEventListener("abort", onAbort);
          if (this.state.questionPrompt === entry) {
            this.state.questionPrompt = null;
            resumeTimer(this.state);
          }
          resolve(answer);
          this.scheduleRender();
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.state.questionPrompt = entry;
      this.renderer.notify?.("Rylow needs your answer");
      this.scheduleRender();
    });
  }

  private handleQuestionEvent(ev: InputEvent): void {
    const q = this.state.questionPrompt;
    if (!q) return;
    const result = handleQuestionInput(ev, q.state, { plain: q.plain });
    if (result) q.resolve(result.type === "answer" ? { answers: result.answers } : null);
    else this.scheduleRender();
  }

  /** A turn that ends with a question still open (aborted, failed) must not leave the card up. */
  private dropQuestion(): void {
    const q = this.state.questionPrompt;
    if (!q) return;
    this.state.questionPrompt = null;
    q.resolve(null);
  }

  /**
   * Plain output has no raw mode of its own, so a secret typed there would echo.
   * Holds raw mode on for the prompt (returns the release function), or returns
   * undefined where it is not needed or not possible.
   */
  private holdRawMode(): (() => void) | undefined {
    if (!this.options.plain) return undefined;
    const stdin = (this.options.io?.stdin ?? process.stdin) as unknown as {
      isTTY?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    if (!stdin.isTTY || typeof stdin.setRawMode !== "function") return undefined;
    try {
      stdin.setRawMode(true);
    } catch {
      return undefined;
    }
    return () => {
      try {
        stdin.setRawMode?.(false);
      } catch {
        // not a TTY any more
      }
    };
  }

  /** True when a masked prompt can be shown without echoing the key (plain output on a real terminal). */
  private canPromptSecret(): boolean {
    if (!this.options.plain) return true;
    const stdin = (this.options.io?.stdin ?? process.stdin) as unknown as {
      isTTY?: boolean;
      setRawMode?: unknown;
    };
    return Boolean(stdin.isTTY) && typeof stdin.setRawMode === "function";
  }

  /** The settings service, created on first use. */
  private settings(): SettingsService {
    this.settingsService ??= createSettingsService(this.settingsDeps());
    return this.settingsService;
  }

  private settingsDeps() {
    const app = this;
    return {
      state: this.state,
      get settings() {
        return app.runtime.settings;
      },
      workspaceRoot: this.workspaceRoot,
      rylowHome: this.runtime.rylowHome,
      runCommand: async (input: string) => {
        const res = await executeSlashCommand(input, this.state, this.checkpointManager);
        const first = res.message
          ?.split("\n")[0]
          ?.replace(/^[✓✗⚠]\s*/u, "")
          .trim();
        return first || undefined;
      },
      openFile: (file: string) => this.openFileInEditor(file),
      readText: async (title: string, placeholder?: string) =>
        this.openTextInput(title, placeholder ? { placeholder } : undefined),
      readSecret: (title: string) => this.openTextInput(title, { masked: true }),
      invalidate: () => this.scheduleRender(),
    };
  }

  /** Opens the full-screen settings view (on the first option matching `query`, if given). */
  private openSettings(query?: string): void {
    if (this.state.settings || this.isExiting) return;
    const view = createSettingsView(this.settings(), this.settingsDeps(), () =>
      this.closeSettings(),
    );
    if (query) view.jumpTo(query);
    this.state.settings = view;
    this.scheduleRender();
  }

  /** Back to the chat, exactly as it was. */
  private closeSettings(): void {
    this.state.settings = null;
    this.scheduleRender();
  }

  /** Opens a file in $VISUAL / $EDITOR; the screen is handed over while the editor runs. */
  private async openFileInEditor(file: string): Promise<string | undefined> {
    if (this.options.openEditor) return this.options.openEditor(file);
    const env = this.options.io?.env ?? process.env;
    const editor = env.VISUAL || env.EDITOR || (process.platform === "win32" ? "notepad" : "");
    if (!editor) return `Set $EDITOR to open files. The path is ${file}`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) fs.writeFileSync(file, "{}\n", "utf8");
      await this.renderer.stop("suspend");
      try {
        const result = spawnSync(`${editor} "${file}"`, { stdio: "inherit", shell: true });
        return result.error ? `Could not start ${editor}: ${result.error.message}` : undefined;
      } finally {
        // The screen comes back even when the editor could not be run.
        await this.renderer.start({ mode: this.options.plain ? "inline" : "fullscreen" });
        this.render();
      }
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /** Most lines the chat can scroll up: the renderer's own figure when it reports one, else an estimate. */
  private maxScroll(): number {
    const r = this.renderer as unknown as { getMaxScroll?: () => number; maxScroll?: number };
    if (typeof r.getMaxScroll === "function") return Math.max(0, r.getMaxScroll());
    if (typeof r.maxScroll === "number") return Math.max(0, r.maxScroll);
    const cols = Math.max(1, this.renderCtx.width);
    let rows = 0;
    for (const line of this.state.committedLines) {
      rows += Math.max(1, Math.ceil(lineWidth(line) / cols));
    }
    // Leave the chat area (terminal height minus a rough live region) on screen.
    const termRows = this.renderer.size?.rows ?? 24;
    return Math.max(0, rows - Math.max(1, termRows - 6));
  }

  /** Scrolls the chat by `delta` lines (positive is up), never past the oldest line or below the latest. */
  private scrollBy(delta: number): void {
    const max = this.maxScroll();
    // The offset of the last frame (render() mirrors the renderer's figure into the state).
    const current = this.state.chatScrollOffset ?? 0;
    let next = Math.min(max, Math.max(0, current + delta));
    // Scrolling down to within one row of the bottom resumes auto-follow.
    if (delta < 0 && next <= SCROLL_FOLLOW_THRESHOLD) next = 0;
    this.state.chatScrollOffset = next;
    this.scheduleRender();
  }

  /** Shift+Tab: ask, auto-edit, auto, plan, and back to ask (yolo is only ever chosen with /mode). */
  private cycleMode(): void {
    const order: ApprovalMode[] = ["ask", "auto-edit", "auto", "plan"];
    const at = order.indexOf(this.state.mode);
    const next = order[(at + 1) % order.length] as ApprovalMode;
    this.state.mode = next;
    this.state.status.mode = next;
    this.showNotice(`Mode: ${next}`, 1500);
    if (this.state.isRunning) {
      this.promptStale = true;
    } else {
      void this.runtime
        .refreshSystemPrompt({ mode: this.state.mode, model: this.state.model })
        .catch((err) => this.showError(err));
    }
  }

  /**
   * Ctrl+C: first undo whatever is in progress (approval, selector or modal,
   * running turn); otherwise clear the composer; otherwise a second press
   * within 2 s exits with code 130.
   */
  private handleCtrlC(): void {
    const now = this.now();

    // Ctrl+C in the setup wizard: close the open modal, then leave (130).
    if (this.setupActive) {
      this.interrupt();
      this.exit(130);
      return;
    }

    // A press that interrupted or cleared something does nothing more: only a press
    // that had nothing else to do arms the exit, and the next one within 2 s exits.
    if (this.interrupt()) {
      this.lastSigintTime = Number.NEGATIVE_INFINITY;
      this.scheduleRender();
      return;
    }
    if (this.state.composer.buffer.length > 0) {
      this.lastSigintTime = Number.NEGATIVE_INFINITY;
      // Kept: Up or Ctrl+Z brings the cleared draft back.
      clearDraft(this.state.composer);
      this.state.autocomplete = null;
      this.scheduleRender();
      return;
    }
    if (now - this.lastSigintTime < 2000) {
      this.exit(130);
      return;
    }
    this.lastSigintTime = now;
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
      resumeTimer(this.state);
      approval.resolve({ decision: "deny", reason: "Interrupted" });
      handled = true;
    }
    const question = this.state.questionPrompt;
    if (question) {
      this.state.questionPrompt = null;
      resumeTimer(this.state);
      question.resolve(null);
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
    if (!handled && this.state.settings) {
      this.closeSettings();
      handled = true;
    }
    // A slash command that calls models (/review) stops on the same keys.
    const commandAbort = this.state.commandAbort;
    if (commandAbort && !commandAbort.signal.aborted) {
      commandAbort.abort();
      handled = true;
    }
    const controller = this.activeAbortController;
    if (this.state.isRunning && controller && !controller.signal.aborted) {
      controller.abort();
      this.state.interrupting = true;
      // Prompts queued behind the interrupted turn are dropped, not started.
      const dropped = this.state.queuedPrompts.length;
      this.state.queuedPrompts = [];
      if (dropped > 0) {
        commitFixedBlock(
          this.state,
          "notice",
          formatNotice(`Dropped ${dropped} queued ${dropped === 1 ? "prompt" : "prompts"}`, "info"),
          this.renderCtx,
        );
      }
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
    // The composer already put the raw line in the Up-arrow list: keep only what may be remembered.
    const kept = sanitizeHistoryText(text);
    const list = this.state.composer.history;
    if (kept !== text && list[list.length - 1] === text) {
      if (kept === undefined) list.pop();
      else list[list.length - 1] = kept;
    }
    const problem = appendHistory(this.history, text, this.now());
    if (problem && !this.historyErrorShown) {
      this.historyErrorShown = true;
      this.showNotice(problem, 5000);
    }
  }

  private showError(err: unknown): void {
    if (isLocalServerDown(err, { model: this.state.model })) {
      void this.state.localDetector?.noteRefused();
    }
    commitFixedBlock(
      this.state,
      "error",
      formatActionableError(err, {
        model: this.state.model,
        workspaceRoot: this.workspaceRoot,
        mode: this.state.mode,
      }),
      this.renderCtx,
    );
    this.scheduleRender();
  }

  private async resolveApproval(
    choice: "once" | "session" | "always" | "deny" | "edit",
  ): Promise<void> {
    const prompt = this.state.approvalPrompt;
    if (!prompt) return;

    this.state.approvalPrompt = null;
    resumeTimer(this.state);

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

    // "!command" runs a shell command through the normal tool path.
    if (text.startsWith("!") && text.length > 1 && !text.startsWith("!!")) {
      await this.runShellCommand(text.slice(1).trim());
      return;
    }

    // "//path ..." sends a prompt that starts with a slash (an absolute path).
    if (text.startsWith("//")) {
      await this.runTurn(text.slice(1));
      return;
    }

    // Slash command branch. A first word with a second "/" in it (an absolute
    // path such as /usr/bin/node) is a prompt, not a command.
    const firstWord = text.split(/\s+/)[0] ?? "";
    if (text.startsWith("/") && !firstWord.slice(1).includes("/")) {
      const name = firstWord.toLowerCase();
      if (this.state.isRunning && isBlockedWhileRunning(text)) {
        this.state.committedLines.push([
          { text: BLOCKED_WHILE_RUNNING_MESSAGE, style: "status.segment.ctx.warn" },
        ]);
        this.scheduleRender();
        return;
      }
      const res = await executeSlashCommand(text, this.state, this.checkpointManager);
      void this.state.quota?.refresh();
      if (PROMPT_AFFECTING_COMMANDS.has(name)) {
        await this.runtime.refreshSystemPrompt({ mode: this.state.mode, model: this.state.model });
      }
      if (res.message) {
        commitFixedBlock(
          this.state,
          "command",
          res.message.split("\n").map((line): Line => [{ text: line, style: "text" }]),
          this.renderCtx,
        );
      }
      if (res.quit) {
        this.exit(0);
        return;
      }
      this.scheduleRender();
      return;
    }

    // Run agent turn; files named with @ are listed for the model
    await this.runTurn(withMentionNote(text, this.workspaceRoot));
  }

  /** `!command`: one shell call, approved and classified like any other. */
  private async runShellCommand(command: string): Promise<void> {
    if (this.state.isRunning) {
      this.state.committedLines.push(
        ...formatNotice("Wait for the current turn to finish before running a command.", "warning"),
      );
      this.scheduleRender();
      return;
    }
    await this.runTurn(`!${command}`, { modelClient: createShellOnceClient(command) });
  }

  async runTurn(
    prompt: string,
    overrides: { modelClient?: ModelClient | undefined } = {},
  ): Promise<void> {
    const shellOnly = overrides.modelClient !== undefined;
    if (!this.state.model && !shellOnly) {
      this.state.committedLines.push([
        { text: NO_MODEL_TUI_MESSAGE, style: "status.segment.ctx.warn" },
      ]);
      this.scheduleRender();
      return;
    }
    // One runAgent per session at a time: a prompt sent mid-turn waits its turn.
    if (this.state.isRunning) {
      // Shown above the composer as "Queued: ..." until its turn comes.
      this.state.queuedPrompts.push(prompt);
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
    this.promptsSent += 1;
    this.state.lifecycleStatus = undefined;
    this.state.interrupting = false;
    this.state.reasoning = undefined;
    this.state.turnStartedAt = this.now();
    this.state.pausedMs = 0;
    this.state.pauseStartedAt = undefined;
    // This turn's own controller: a later turn's controller is never touched by
    // this turn's clean-up.
    const controller = new AbortController();
    this.activeAbortController = controller;
    // Applies one agent event to the state. Text deltas arrive through the motion driver,
    // which may delay them (pacing) but never reorders them.
    const applyEvent = (event: RylowEvent): void => {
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
    };

    this.startTicker();
    this.scheduleRender();

    try {
      const intentRes = classifyPromptIntent(prompt);
      const fastPath = this.runtime.settings.loop.greetingFastPath;
      if (!fastPath || intentRes.intent !== "greeting") {
        const stopMcpWait = turnPerf.startTimer("mcp_wait");
        await this.runtime.waitForMcp();
        stopMcpWait();
      }
      const outcome = await runAgent(
        {
          prompt,
          projectRoot: this.workspaceRoot,
          session: this.state.session,
          model: this.state.model || "local/shell",
          modelInfo: this.state.model ? this.runtime.modelInfoFor(this.state.model) : undefined,
          effort: this.state.status.effort,
          mode: this.state.mode,
          // Read per tool call: /mode and approvals given mid-turn apply at once.
          getMode: () => this.state.mode,
          getRules: () => [
            ...this.ruleManager.getSessionRules(),
            ...(this.runtime.settings.permissions.rules ?? []),
          ],
          routing: { fallback: this.runtime.settings.routing.fallback },
          isTrusted: this.runtime.trusted,
          toolHooks: createToolHooks({
            settings: this.runtime.settings.hooks,
            workspaceRoot: this.workspaceRoot,
            isTrusted: () => this.runtime.trusted,
          }),
          sandbox: this.runtime.sandboxContext,
          allowYolo: this.runtime.settings.permissions.allowYolo,
          maxTurns: this.runtime.settings.budget.maxTurns,
          maxWallClockMs: this.runtime.settings.budget.maxMinutes
            ? this.runtime.settings.budget.maxMinutes * 60_000
            : null,
          maxTokens: this.runtime.settings.budget.maxTokens,
          maxCostUsd: this.runtime.settings.budget.maxCostUsd,
          checks: {
            verifyOnFinish: shellOnly ? false : this.runtime.settings.checks.verifyAfterEdit,
            kinds: this.runtime.settings.checks.verifyKinds,
            maxFixAttempts: this.runtime.settings.checks.maxFixAttempts,
          },
          systemPrompt: this.runtime.systemPrompt,
          signal: controller.signal,
          perf: turnPerf,
          greetingFastPath: fastPath,
          profile: this.runtime.settings.loop.profile,
          canAskUser: true,
          // Plain prompts typed while this turn runs steer it; slash commands wait their turn.
          pendingUserMessages: () => {
            const queue = this.state.queuedPrompts;
            const take = queue.filter((p) => !/^[/!@]/.test(p));
            if (take.length > 0) this.state.queuedPrompts = queue.filter((p) => /^[/!@]/.test(p));
            // Background commands that ended on their own are reported to the model.
            const notices = defaultShellJobs.drainNotices(this.runtime.session.sessionId);
            return [...notices.map((n) => `[background job] ${n}`), ...take];
          },
          // Subagents spend from the same budget as this run.
          extraSpend: () =>
            this.runtime.orchestrator?.getSubagentSpend() ?? { tokens: 0, costUsd: 0 },
          toolConcurrency: this.runtime.settings.tools.maxConcurrency,
          toolOutputMaxBytes: this.runtime.settings.tools.maxOutputBytes,
          onEvent: (event: RylowEvent) => this.motion.route(event, applyEvent),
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
            // The turn was interrupted while the preview was computed: no stale card.
            if (controller.signal.aborted || this.activeAbortController !== controller) {
              return { decision: "deny", reason: "Interrupted" };
            }
            // A settings change reads as "Theme: dark → light", with the model's reason.
            let summary: string[] | undefined;
            let explanation: string | undefined;
            if (promptData.name === "update_settings") {
              const input = updateSettingsInputSchema.safeParse(promptData.args);
              if (input.success) {
                const described = describeUpdate(input.data, this.settings());
                // A change that cannot be made is refused without asking.
                if (described.refused) return { decision: "deny", reason: described.refused };
                summary = described.rows;
                explanation = input.data.reason;
              }
            }
            pauseTimer(this.state);
            this.renderer.notify?.("Rylow needs approval");
            return new Promise((resolve) => {
              this.state.approvalPrompt = {
                ...promptData,
                diff,
                summary,
                explanation,
                diffOffset: 0,
                resolve,
              };
              this.scheduleRender();
            });
          },
        },
        {
          modelClient: overrides.modelClient ?? this.modelClient,
          toolRegistry: this.toolRegistry,
          sessionStore: this.state.session,
          checkpointManager: this.checkpointManager,
          orchestrator: this.orchestrator(),
          ...this.runtime.contextDeps(),
        },
      );

      this.settleLiveRegion(controller.signal.aborted);
      const ascii = this.renderCtx.caps?.unicode === "ascii";
      if (outcome?.status === "cancelled") {
        this.commitInterrupted();
      } else if (
        outcome?.status === "budget_exceeded" ||
        outcome?.status === "policy_denied" ||
        outcome?.status === "blocked_loop" ||
        outcome?.status === "blocked_checks"
      ) {
        // A run that stops for budget, denials, the loop guard or failed checks says why.
        commitFixedBlock(
          this.state,
          "notice",
          formatStopReason(outcome.status, outcome.finalAnswer, { ascii }),
          this.renderCtx,
        );
      }
    } catch (err) {
      this.settleLiveRegion(controller.signal.aborted);
      if (controller.signal.aborted) {
        this.commitInterrupted();
      } else {
        commitFixedBlock(
          this.state,
          "error",
          formatActionableError(err, {
            model: this.state.model,
            workspaceRoot: this.workspaceRoot,
            mode: this.state.mode,
            ascii: this.renderCtx.caps?.unicode === "ascii",
          }),
          this.renderCtx,
        );
      }
      if (process.env.RYLOW_DEBUG === "1") {
        this.writeDebugLog(err);
      }
    } finally {
      // Leave the live region clean: commit or drop what the turn left open, then
      // clear the turn's own state before isRunning goes false.
      this.settleLiveRegion(controller.signal.aborted);
      resumeTimer(this.state);
      this.state.approvalPrompt = null;
      this.dropQuestion();
      if (this.activeAbortController === controller) this.activeAbortController = null;
      this.state.isRunning = false;
      this.state.interrupting = false;
      this.state.lifecycleStatus = undefined;
      void this.state.quota?.refresh();
      this.stopTicker();
      this.scheduleRender();
      // A shell command may have switched branches: look again (git runs inside the
      // turn's lifetime, bounded to 1 s, so nothing outlives it).
      if (this.branchMayHaveChanged) {
        this.branchMayHaveChanged = false;
        this.state.status.gitBranch = await currentGitBranch(this.workspaceRoot);
        this.scheduleRender();
      }
      if (this.promptStale && !this.isExiting) {
        this.promptStale = false;
        await this.runtime
          .refreshSystemPrompt({ mode: this.state.mode, model: this.state.model })
          .catch((err) => this.showError(err));
      }
      if (turnPerf.enabled) {
        const stderr = (this.options.io?.stderr ?? process.stderr) as {
          write: (s: string) => unknown;
        };
        stderr.write(turnPerf.formatReport("turn"));
      }
      this.activeTurnPerf = undefined;
    }

    // After an interrupt the queue was emptied; otherwise the next prompt runs now.
    const next = this.state.queuedPrompts.shift();
    if (next !== undefined && !this.isExiting) {
      await this.runTurn(next);
    }
  }

  /** One dim "⊘ Interrupted" line after the turn was stopped (once, however the turn ended). */
  private commitInterrupted(): void {
    const last = this.state.committedLines[this.state.committedLines.length - 1];
    if (last?.[0]?.text.startsWith("⊘ Interrupted")) return;
    commitFixedBlock(
      this.state,
      "notice",
      [
        [
          {
            text: this.renderCtx.caps?.unicode === "ascii" ? "(x) Interrupted" : "⊘ Interrupted",
            style: "text.subtle",
          },
        ],
      ],
      this.renderCtx,
    );
  }

  /**
   * End-of-turn clean-up of what the live region may still hold. Streamed text
   * that was cut off is kept in scrollback (it was already on screen); open tool
   * cards are closed as interrupted (or failed when the turn ended another way).
   */
  private settleLiveRegion(interrupted: boolean): void {
    // Text still queued for pacing is shown before the live region is settled.
    this.motion?.flushStream();
    const state = this.state;
    if (state.currentAssistantStreaming.trim().length > 0) {
      // The cut-off text continues the answer already on screen: no second "●".
      commitAssistantBlock(state, state.currentAssistantStreaming, this.renderCtx);
    }
    state.currentAssistantStreaming = "";
    state.streamHeaderCommitted = false;
    state.reasoning = undefined;
    for (const card of state.activeToolCards.values()) {
      card.status = interrupted ? "cancelled" : "failed";
      if (!interrupted) card.error = "Stopped before it finished";
      card.diff = undefined;
      commitComponent(
        state,
        "tool",
        toolCardComponent,
        toToolCardProps(card, this.now()),
        this.renderCtx,
      );
    }
    state.activeToolCards.clear();
  }

  /** RYLOW_DEBUG=1: the redacted error goes to a log file, never into the live screen. */
  private writeDebugLog(err: unknown): void {
    try {
      const file = path.join(this.runtime.rylowHome, "debug.log");
      const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
      fs.appendFileSync(file, `${new Date().toISOString()} ${redactSecrets(detail)}\n`);
    } catch {
      // The log is a convenience; failing to write it must not hide the real error.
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

    let wizardRan = false;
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
      wizardRan = true;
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

    // The welcome box already says so when the wizard did not run.
    if (!this.state.model && wizardRan && !this.isExiting) {
      this.state.committedLines.push([
        { text: NO_MODEL_TUI_MESSAGE, style: "status.segment.ctx.warn" },
      ]);
      this.render();
    }

    this.showUpdateNotice();
    // Index the repo for the prompt's map while the user is still reading the screen, so the
    // first turn does not wait for it.
    setImmediate(() => {
      if (!this.isExiting) this.runtime.prewarmRepoMap();
    });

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
      const choice = await this.state.openSelector(
        `Trust this folder? ${shortenHome(this.workspaceRoot, os.homedir())}`,
        [
          {
            id: "no",
            label: "No, ask me first",
            description: "Ask before every edit and command; ignore this folder's settings",
          },
          {
            id: "yes",
            label: "Yes, trust it",
            description: "Load this folder's .rylow settings, MCP servers and skills",
          },
        ],
      );
      // Dismissing the prompt (Esc or Ctrl+C) decides nothing: the folder is treated
      // as untrusted for this session only and is asked about again next time.
      if (choice) {
        try {
          await this.runtime.setTrusted(choice.id === "yes");
        } catch (err) {
          this.state.committedLines.push(
            ...formatNotice(err instanceof Error ? err.message : String(err), "warning"),
          );
        }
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

  /** What /review needs: a reviewer on the runtime's model client, tagged with the chat it belongs to. */
  private reviewDeps(sessionId: string): NonNullable<InteractiveState["review"]> {
    return {
      reviewerFn: createModelReviewer({
        modelClient: this.runtime.modelClient,
        modelInfoFor: (ref) => this.runtime.modelInfoFor(ref),
        sessionId,
      }),
      catalog: this.runtime.catalog,
    };
  }

  /** Releases runtime resources (session store, recall index) without running the UI loop. */
  async dispose(): Promise<void> {
    await this.runtime?.dispose();
  }

  /**
   * The line printed after the transcript on exit: how to come back to this
   * session. The renderer prints the fullscreen transcript into normal
   * scrollback itself (so it is never printed twice) and then this line.
   * Renderers without setFinalLine get it written after they stop.
   */
  private exitLine(): string | null {
    if (!this.state || this.promptsSent === 0) return null;
    return `Resume this session: rylow resume ${shortSessionId(this.state.sessionId)}`;
  }

  /** True once the app is leaving (Ctrl+C, quit): flows that were waiting must not save anything. */
  get exiting(): boolean {
    return this.isExiting;
  }

  exit(code = 0): void {
    if (this.isExiting) return;
    this.isExiting = true;
    this.removeProcessHandlers?.();
    this.removeProcessHandlers = undefined;
    this.stopAgentsPoll();
    this.stopTicker();
    this.voice?.dispose();
    this.motion?.dispose();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    // Abort a running turn and answer anything still waiting on the user.
    this.interrupt();
    const line = this.exitLine();
    const viaRenderer = typeof this.renderer.setFinalLine === "function";
    if (viaRenderer) this.renderer.setFinalLine?.(line);
    this.renderer
      .stop()
      .then(() => {
        if (viaRenderer || !line) return;
        const stdout = (this.options.io?.stdout ?? process.stdout) as {
          write: (s: string) => unknown;
        };
        stdout.write(`
${line}
`);
      })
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
