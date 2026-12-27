import type { ModelClient } from "@rylow/ai";
import type { CheckpointManager, Orchestrator, SessionStore, ToolRegistry } from "@rylow/core";
import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import type {
  AutocompleteState,
  ComposerState,
  HistoryBlock,
  InputModalState,
  Line,
  SelectorItem,
  SelectorState,
  StatusLineProps,
} from "@rylow/tui";

/** Options of an interactive selector. */
export interface SelectorOptions<T = string> {
  /** Called with the highlighted item as the person moves through the list (live previews). */
  onHighlight?: ((item: SelectorItem<T>) => void) | undefined;
  /** Rank typed text by fuzzy match instead of plain substring. */
  fuzzy?: boolean | undefined;
  /** Replaces the key hints under the list. */
  footer?: string | undefined;
  /** Keys that pick the highlighted item and tag it (item.via): "tab", "ctrl+s". */
  hotkeys?: string[] | undefined;
  /** Rows shown at once (default 8). */
  maxVisible?: number | undefined;
  /** The item (by id) the highlight starts on. */
  initial?: T | undefined;
}

export interface CliStreamWriter {
  write: (chunk: string) => unknown;
  columns?: number | undefined;
  rows?: number | undefined;
}

export interface InteractiveAppOptions {
  workspaceRoot?: string | undefined;
  session?: SessionStore | undefined;
  model?: string | undefined;
  mode?: ApprovalMode | undefined;
  effort?: string | undefined;
  prompt?: string | undefined;
  theme?: string | undefined;
  plain?: boolean | undefined;
  ascii?: boolean | undefined;
  /** --no-alt-screen: inline instead of fullscreen. */
  noAltScreen?: boolean | undefined;
  noColor?: boolean | undefined;
  /** Update check run at start-up (tests inject one; default is the cached registry check). */
  updateCheck?:
    | (() => Promise<{ updateAvailable: boolean; currentVersion: string; latestVersion: string }>)
    | undefined;
  /** Clock for elapsed times and notices (tests inject a fake one). Default Date.now. */
  clock?: (() => number) | undefined;
  io?:
    | {
        stdin?: NodeJS.ReadableStream | undefined;
        stdout?: NodeJS.WritableStream | CliStreamWriter | undefined;
        stderr?: NodeJS.WritableStream | CliStreamWriter | undefined;
        env?: NodeJS.ProcessEnv | undefined;
      }
    | undefined;
  modelClient?: ModelClient | undefined;
  toolRegistry?: ToolRegistry | undefined;
  checkpointManager?: CheckpointManager | undefined;
  /** Overrides the stored workspace-trust answer (tests and embedders). */
  trusted?: boolean | undefined;
  /** Opens a file in the person's editor (tests inject one; default $VISUAL / $EDITOR). */
  openEditor?: ((file: string) => Promise<string | undefined>) | undefined;
  orchestrator?: Orchestrator | undefined;
  /**
   * Where exit, signal and crash handlers are registered (default: process).
   * Tests pass an EventEmitter so they can emit these events safely.
   */
  processEvents?: NodeJS.EventEmitter | undefined;
}

export interface ActiveToolCard {
  callId: string;
  name: string;
  actionDescription?: string | undefined;
  args: Record<string, unknown>;
  risk: RiskLevel;
  status: "queued" | "running" | "awaiting-approval" | "succeeded" | "failed" | "cancelled";
  outputPreview?: string | undefined;
  durationMs?: number | undefined;
  summary?: string | undefined;
  summaryIsError?: boolean | undefined;
  error?: string | undefined;
  startTime?: number | undefined;
  /** Diff shown under the card (edit tools): from the result, or the approval preview. */
  diff?: string | undefined;
}

export interface PendingApproval {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  risk: RiskLevel;
  /** Preview of the change for edit tools (redacted unified diff). */
  diff?: string | undefined;
  /** Rows saying what will change, for tools whose arguments read badly (update_settings). */
  summary?: string[] | undefined;
  /** Why, in the model's words (update_settings reason). */
  explanation?: string | undefined;
  /** First visible diff row; scrolled with PgUp/PgDn. */
  diffOffset?: number | undefined;
  /** The highlighted option (Up/Down move it); kept between key presses. */
  selected?: number | undefined;
  resolve: (resp: {
    decision: "approve_once" | "approve_session" | "approve_always" | "deny" | "edit";
    reason?: string | undefined;
  }) => void;
}

/** A question the model asked with ask_user, waiting for the person. */
export interface PendingQuestion {
  state: import("@rylow/tui").QuestionState;
  /** Plain output: numbered lines, answered by a typed line. */
  plain: boolean;
  resolve: (answer: { answers: string[] } | null) => void;
}

/** A finished tool card's output block under it in scrollback (ctrl+o expands it). */
export interface ToolOutputRegion {
  lines: string[];
  /** The Line objects currently in committedLines for this block. */
  region: Line[];
  expanded: boolean;
  /** The history block that draws this output; ctrl+o flips `expanded` and bumps it. */
  block?: import("@rylow/tui").HistoryBlock | undefined;
}

export interface InteractiveState {
  workspaceRoot: string;
  sessionId: string;
  session: SessionStore;
  model: string;
  mode: ApprovalMode;
  /** permissions.allowYolo; /mode yolo is refused unless this is true. */
  allowYolo?: boolean | undefined;
  isRunning: boolean;
  /** Terminal width in columns, for text that adapts to it (/help). */
  columns?: (() => number) | undefined;
  /** Context window (tokens) of a model, for the status line's ctx percentage. */
  contextWindowOf?: ((model: string) => number | undefined) | undefined;
  /** Input tokens of the last model request: what is in the context right now. */
  lastContextTokens?: number | undefined;
  /** Clock for elapsed times; tests inject a fake one (default Date.now). */
  now?: (() => number) | undefined;
  /** Called with each block committed from a tool call, to ease it in (motion.ts). */
  onBlockCommitted?:
    | ((block: HistoryBlock, kind: { fade?: boolean; flash?: boolean }) => void)
    | undefined;
  /** Animation frame counter for spinners; bumped by the app ticker. */
  tick?: number | undefined;
  /** When the model turn in progress started (for the elapsed time on the lifecycle line). */
  turnStartedAt?: number | undefined;
  /** Reasoning text streamed so far this turn (shown collapsed, in full, or not at all). */
  reasoning?: { text: string; startedAt: number; endedAt?: number | undefined } | undefined;
  showReasoning?: "collapsed" | "full" | "hidden" | undefined;
  /** Time already spent waiting for the person this turn; it does not count as working time. */
  pausedMs?: number | undefined;
  /** Set while the person is being asked something (approval); the working timer is frozen. */
  pauseStartedAt?: number | undefined;
  /** Output blocks under finished tool cards, for ctrl+o. */
  toolOutputs?: ToolOutputRegion[] | undefined;
  /** True once the person expanded all tool outputs; later ones start expanded. */
  expandAllOutputs?: boolean | undefined;
  /** The compact shortcuts panel ("?" on an empty composer) is open. */
  shortcutsOpen?: boolean | undefined;
  /** True from the moment an interrupt is sent until the turn settles. */
  interrupting?: boolean | undefined;
  /** A short message shown above the status line until it expires; never put in scrollback. */
  notice?: { text: string; until: number } | undefined;
  /** Prompts submitted while a turn was running; they run in order afterwards. */
  queuedPrompts: string[];
  shouldQuit: boolean;
  committedLines: Line[];
  /** Visual lines scrolled up from the bottom of the chat viewport in fullscreen mode. */
  chatScrollOffset?: number | undefined;
  activeToolCards: Map<string, ActiveToolCard>;
  /** Streamed assistant text not yet committed to scrollback (the open paragraph). */
  currentAssistantStreaming: string;
  /** True once part of the current streamed message is in scrollback (the rest follows it directly). */
  streamHeaderCommitted?: boolean | undefined;
  composer: ComposerState;
  approvalPrompt: PendingApproval | null;
  /** An ask_user question waiting for an answer (the working timer is frozen meanwhile). */
  questionPrompt?: PendingQuestion | null | undefined;
  status: StatusLineProps;
  /** Local servers found in the background; /model and /connect re-probe it. */
  localDetector?: import("@rylow/ai").LocalDetector | undefined;
  /** Looks up what is left of a free or capped key; the app calls refresh() once per turn. */
  quota?: { refresh(): Promise<void> } | undefined;
  lifecycleStatus?: string | undefined;
  /**
   * A request is waiting to be retried (set by the provider.retry event). The working row can show
   * the label and count down from startedAt + delayMs; it is cleared with lifecycleStatus.
   */
  retry?:
    | {
        attempt: number;
        maxAttempts: number;
        delayMs: number;
        reason: "rate_limited" | "overloaded" | "network" | "server";
        label: string;
        startedAt: number;
      }
    | undefined;
  costUsd: number;
  totalTokens: number;
  theme?: string | undefined;
  orchestrator?: Orchestrator | undefined;
  setTheme?: ((themeName: string) => boolean) | undefined;
  /** Re-reads ui.paintBackground and ui.banner and applies them to the running screen. */
  applyLook?: (() => void) | undefined;
  /** Names of custom themes from ~/.rylow/themes, offered by /theme. */
  customThemeNames?: string[] | undefined;
  selector?: SelectorState<unknown> | null | undefined;
  autocomplete?: AutocompleteState | null | undefined;
  inputModal?: InputModalState | null | undefined;
  app?: unknown | undefined;
  /** Summarizes older turns of the session (/compact); rejects when the summarizer fails. */
  compact?: ((focus?: string) => Promise<string>) | undefined;
  /** What /review needs: a reviewer that makes real model calls through the runtime client. */
  review?:
    | {
        reviewerFn: NonNullable<import("@rylow/core").ReviewOptions["reviewerFn"]>;
        catalog: import("@rylow/ai").ModelCatalog;
      }
    | undefined;
  /** Live recall index shared with the recall tool (/recall); absent when node:sqlite is unavailable. */
  sessionIndex?: import("@rylow/core").SqliteSessionIndex | undefined;
  /** Live MCP server status/refresh (absent when a custom tool registry was injected). */
  mcp?: import("../runtime/mcp.js").McpController | undefined;
  /** Folds past session events into scrollback (/resume); set by the app. */
  replay?: ((events: readonly import("@rylow/protocol").RylowEvent[]) => void) | undefined;
  /**
   * Makes `next` the live session in the runtime (recall index, compaction, tools,
   * subagents, cleanup) and drops approvals given for the old one; the old store is closed.
   * Set by the app; without it only the state fields change.
   */
  replaceSession?: ((next: SessionStore) => Promise<void>) | undefined;
  /** Rebuilds the system prompt after a command changed the model or mode. Set by the app. */
  refreshPrompt?: (() => Promise<void>) | undefined;
  /** Aborted by Ctrl+C / Esc while a slash command that makes model calls (/review) runs. */
  commandAbort?: AbortController | undefined;
  /** Puts text on the clipboard with OSC 52; false when the terminal cannot take it. Set by the app. */
  copyToClipboard?: ((text: string) => boolean) | undefined;
  /** Checkpoint ids /undo has already restored, so repeating it walks back. */
  restoredCheckpoints?: Set<string> | undefined;
  /** fetch used to check API keys (/login); tests inject a fake. Default global fetch. */
  fetchFn?: typeof fetch | undefined;
  /** Voice input: what the screen shows (listening row, partial text, setup progress). Absent in plain output. */
  voice?: import("./voice/controller.js").VoiceUiState | undefined;
  /** Voice input: keys, setup and the engine. Set by the app. */
  voiceController?: import("./voice/controller.js").VoiceController | undefined;
  /** The full-screen settings view while /settings is open (it replaces the chat). */
  settings?: import("./settings/view.js").SettingsView | null | undefined;
  /** Opens the settings view, on the first option matching `query` when given. Absent in plain output. */
  openSettings?: ((query?: string) => void) | undefined;
  openSelector?:
    | (<T = string>(
        title: string,
        items: SelectorItem<T>[],
        options?: SelectorOptions<T>,
      ) => Promise<SelectorItem<T> | null>)
    | undefined;
  openTextInput?:
    | ((
        title: string,
        options?: { placeholder?: string; masked?: boolean },
      ) => Promise<string | null>)
    | undefined;
}
