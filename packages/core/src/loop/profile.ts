import type { ModelInfo } from "@rylow/ai";

export type ProfileSetting = "auto" | "small" | "full";
export type SizeClass = "small" | "medium" | "large";

export interface ModelProfile {
  size: SizeClass;
  /** Tools sent to the model; null means all of them. */
  toolAllowlist: ReadonlySet<string> | null;
  compactPrompt: boolean;
  temperature: number | undefined;
  /** One tool call per turn: extra calls in a reply are sent back unrun. */
  oneToolPerTurn: boolean;
  /** Describe tools in the prompt and read calls from text. */
  textTools: boolean;
}

/** Tools a small model gets: read, list, search, edit, write, shell, todo, ask. */
export const SMALL_MODEL_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "list_dir",
  "glob",
  "grep",
  "edit_file",
  "write_file",
  "shell",
  "todo_write",
  "ask_user",
  "run_check",
]);

const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "llamacpp", "llama.cpp", "local", "vllm"]);

/** Size class from the model id (7b, 70b) or, failing that, the context window and provider. */
export function sizeClassOf(
  model: Pick<ModelInfo, "id" | "provider" | "contextWindow">,
): SizeClass {
  const m = /(?:^|[^a-z0-9])(\d{1,3}(?:\.\d+)?)\s?b(?:[^a-z]|$)/i.exec(model.id);
  if (m?.[1]) {
    const b = Number(m[1]);
    return b <= 14 ? "small" : b <= 40 ? "medium" : "large";
  }
  if (model.contextWindow !== null && model.contextWindow < 32_768) return "small";
  if (LOCAL_PROVIDERS.has(model.provider.toLowerCase())) return "medium";
  return "large";
}

export function resolveProfile(
  model: Pick<ModelInfo, "id" | "provider" | "contextWindow" | "caps">,
  setting: ProfileSetting = "auto",
): ModelProfile {
  const size: SizeClass =
    setting === "small" ? "small" : setting === "full" ? "large" : sizeClassOf(model);
  const small = size === "small";
  const sampling = model.caps.samplingParams !== false;
  return {
    size,
    toolAllowlist: small ? SMALL_MODEL_TOOLS : null,
    compactPrompt: small,
    temperature: small && sampling ? 0.2 : undefined,
    oneToolPerTurn: small || model.caps.parallelTools === false,
    // caps.tools === false is the only definite "no": unknown stays native.
    textTools: model.caps.tools === false,
  };
}

const COMPACT_HOW_TO = [
  "# How to work",
  "- Read a file before editing it. Make small edits with `edit_file`.",
  "- Call ONE tool per turn, then wait for its result.",
  "- After editing, run `run_check` or a short `shell` command to verify.",
  "- If blocked, say what is missing. Do not repeat a failing call; try something different.",
].join("\n");

/** Shorter system prompt for small models: same identity, environment and project rules. */
export function compactSystemPrompt(full: string): string {
  const sections = full.trim().split(/\n\n(?=# )/);
  const out: string[] = [];
  for (const s of sections) {
    if (s.startsWith("# How to work")) out.push(COMPACT_HOW_TO);
    else if (s.startsWith("# Communication") || s.startsWith("# Skills")) continue;
    else out.push(s);
  }
  return `${out.join("\n\n")}\n`;
}
