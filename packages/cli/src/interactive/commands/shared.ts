import { defaultCredentialManager, defaultRegistry, isFreeRef, ModelCatalog } from "@rylow/ai";
import type { CheckpointManager, SessionStore } from "@rylow/core";
import type { ApprovalMode, RylowEvent } from "@rylow/protocol";
import type { InteractiveState } from "../types.js";

export interface SlashCommandResult {
  handled: boolean;
  message?: string | undefined;
  quit?: boolean | undefined;
}

/** What every command-group handler receives. */
export interface CommandContext {
  command: string;
  args: string[];
  state: InteractiveState;
  checkpointManager?: CheckpointManager | undefined;
  /** Re-dispatch another slash command (used to reopen a picker). */
  rerun: (input: string) => Promise<SlashCommandResult>;
}

export const VALID_MODES: ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];

/** One description per mode, shared by /mode, /help and the docs so they never disagree. */
export const MODE_DESCRIPTIONS: Record<ApprovalMode, string> = {
  plan: "Read and plan only. No edits, no commands.",
  ask: "Ask before every edit and command.",
  "auto-edit": "Edit files freely. Ask before commands.",
  auto: "Run safe actions. Ask before risky ones.",
  yolo: "Never ask. Use with care.",
};

export const YOLO_DISABLED_MESSAGE =
  "Mode 'yolo' is disabled. Set permissions.allowYolo=true in ~/.rylow/settings.json to enable it.";

/** Modes the person may switch to; yolo needs permissions.allowYolo. */
export function selectableModes(state: InteractiveState): ApprovalMode[] {
  return state.allowYolo === true ? VALID_MODES : VALID_MODES.filter((m) => m !== "yolo");
}

/** Selector id of the "Refresh models…" entry in the /model picker. */
export const REFRESH_MODELS_ID = "__refresh_models__";

/**
 * True when an environment variable provides the provider's key. Checked
 * synchronously so pickers open at once; keys saved with /login are not seen
 * here, so pickers only mark env-ready providers and never claim a key is missing.
 */
export function hasEnvKey(providerId: string): boolean {
  return Boolean(defaultRegistry.resolveApiKey(providerId));
}

/** Columns available for help text: the terminal width when the app knows it. */
export function helpWidth(state: InteractiveState): number {
  return state.columns?.() ?? 80;
}

/**
 * Providers whose key resolves right now: environment, OS keychain or the
 * credentials file. Local servers need no key and are not listed here.
 */
export async function readyProviders(): Promise<Set<string>> {
  const ids = defaultRegistry
    .list()
    .filter((p) => p.authType !== "none")
    .map((p) => p.id);
  try {
    const statuses = await defaultCredentialManager.getStatus(ids);
    return new Set(statuses.filter((s) => s.hasCredential).map((s) => s.providerId));
  } catch {
    return new Set(ids.filter(hasEnvKey));
  }
}

/** A whole number with thousands separators, the same in every locale (2,000,000, never 20,00,000). */
export function formatCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** Dollars for people: "$0.42", "$0.0031" for tiny amounts, "free" for zero. */
export function formatUsd(n: number): string {
  if (n === 0) return "free";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

/** The last 8 characters of a session id: short, and the part that differs between sessions. */
export function shortSessionId(id: string): string {
  return id.replace(/^ses_/i, "").slice(-8).toLowerCase();
}

/** One catalog for the free check; built on first use (it reads the cache file once). */
let freeCatalog: ModelCatalog | undefined;

/**
 * True when a model needs no payment: a local server, an OpenRouter ":free" model, a zero price,
 * or a provider free tier (Gemini, Groq). Decided from provider and catalog data, never from
 * the spelling of the id.
 */
export function isFreeModel(ref: string): boolean {
  freeCatalog ??= new ModelCatalog({ registry: defaultRegistry, loadCache: true });
  return isFreeRef(ref, { registry: defaultRegistry, catalog: freeCatalog });
}

/** ctx % = what the last request sent over the model window; undefined when either is unknown. */
export function refreshContextPercent(state: InteractiveState): void {
  const window = state.contextWindowOf?.(state.model);
  if (!window || window <= 0 || state.lastContextTokens === undefined) {
    state.status.contextPercent = undefined;
    return;
  }
  state.status.contextPercent = Math.min(100, Math.round((state.lastContextTokens / window) * 100));
}

/** Everything the status line derives from the model: name, free badge, unknown cost, ctx %. */
export function applyModelChange(state: InteractiveState, ref: string): void {
  state.model = ref;
  state.status.model = ref;
  state.status.isFree = isFreeModel(ref);
  state.status.costUnknown = false;
  refreshContextPercent(state);
}

/** Zeroes cost, token and context counters and per-session undo state (a different chat starts). */
export function resetSessionCounters(state: InteractiveState): void {
  state.costUsd = 0;
  state.totalTokens = 0;
  state.lastContextTokens = undefined;
  state.status.costUsd = 0;
  state.status.costUnknown = false;
  state.status.isFree = isFreeModel(state.model);
  state.status.contextPercent = undefined;
  state.restoredCheckpoints = new Set<string>();
}

/**
 * Makes `next` the live session: the runtime rebinds recall, compaction, tools,
 * subagents and cleanup to it and closes the old store, the app drops the
 * approvals given for the old chat, and every counter shown on screen restarts.
 */
export async function adoptSession(state: InteractiveState, next: SessionStore): Promise<void> {
  const previous = state.session;
  if (state.replaceSession) await state.replaceSession(next);
  else if (previous && previous !== next) await previous.close().catch(() => undefined);
  state.session = next;
  state.sessionId = next.sessionId;
  state.activeToolCards.clear();
  state.currentAssistantStreaming = "";
  state.streamHeaderCommitted = false;
  state.reasoning = undefined;
  resetSessionCounters(state);
}

/** Text of the last assistant message in the events, or undefined when there is none. */
export function lastAssistantText(events: readonly RylowEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.type !== "assistant.message") continue;
    const text = ev.data.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (text) return text;
  }
  return undefined;
}

/** True when the terminal is likely to honor the OSC 52 "set clipboard" sequence. */
export function osc52Supported(env: NodeJS.ProcessEnv, isTTY: boolean): boolean {
  if (!isTTY || env.RYLOW_NO_OSC52 === "1") return false;
  const term = env.TERM ?? "";
  if (term === "dumb" || term === "linux") return false;
  if (env.TMUX || term.startsWith("screen")) return false;
  return true;
}

/** The escape sequence that puts `text` on the clipboard of a terminal that supports OSC 52. */
export function osc52Sequence(text: string): string {
  return `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;
}

/** Copies via OSC 52 when allowed; false (nothing written) in --plain mode or on an unsupported terminal. */
export function copyWithOsc52(opts: {
  text: string;
  plain: boolean;
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  write: (s: string) => unknown;
}): boolean {
  // Raw escape bytes would corrupt linear (--plain) output.
  if (opts.plain || !osc52Supported(opts.env, opts.isTTY)) return false;
  opts.write(osc52Sequence(opts.text));
  return true;
}
