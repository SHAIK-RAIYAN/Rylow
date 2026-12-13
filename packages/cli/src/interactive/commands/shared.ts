import { defaultCredentialManager, defaultRegistry } from "@rylow/ai";
import type { CheckpointManager } from "@rylow/core";
import type { ApprovalMode } from "@rylow/protocol";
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

export const MODE_DESCRIPTIONS: Record<ApprovalMode, string> = {
  plan: "Read and search only; propose a plan",
  ask: "Ask before every edit and command",
  "auto-edit": "Auto-approve workspace edits; ask for commands",
  auto: "Auto-approve most actions; ask for high-risk ones",
  yolo: "Auto-approve everything",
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
