import process from "node:process";
import {
  type CredentialManager,
  type CredentialSource,
  checkDataPolicyConsent,
  type KeyVerification,
  type ProviderDef,
  providerEnvVar,
  verifyApiKey,
} from "@rylow/ai";
import { updateUserSettings } from "../runtime/settings-io.js";
import { formatNotice } from "./errors.js";
import type { InteractiveState } from "./types.js";

/** "Anthropic (Claude)" -> "Anthropic": the short name reads better in one line. */
export function shortName(def: { name: string }): string {
  return def.name.replace(/\s*\([^)]*\)\s*$/, "");
}

/** Longest a key test may take; the key is still saved when the provider cannot be reached. */
export const KEY_TEST_TIMEOUT_MS = 3000;

/** Key attempts before /connect and the first-run flow stop asking. */
export const MAX_KEY_ATTEMPTS = 3;

/** Where to create a key, for the providers whose page is stable and well known. */
export const KEY_PAGES: Readonly<Record<string, string>> = {
  openrouter: "openrouter.ai/keys",
  google: "aistudio.google.com/apikey",
  groq: "console.groq.com/keys",
  openai: "platform.openai.com/api-keys",
  anthropic: "console.anthropic.com/settings/keys",
};

/**
 * Validates API key formatting for known provider patterns.
 */
export function validateKeyFormat(
  providerId: string,
  key: string,
): { valid: boolean; hint?: string } {
  const trimmed = key.trim();
  if (trimmed.length < 10) {
    return { valid: false, hint: "API key is too short (must be at least 10 characters)." };
  }

  switch (providerId.toLowerCase()) {
    case "anthropic":
      if (!trimmed.startsWith("sk-ant-")) {
        return { valid: false, hint: "Anthropic keys typically start with 'sk-ant-'." };
      }
      break;
    case "openai":
      if (!trimmed.startsWith("sk-")) {
        return { valid: false, hint: "OpenAI keys typically start with 'sk-'." };
      }
      break;
    case "deepseek":
      if (!trimmed.startsWith("sk-")) {
        return { valid: false, hint: "DeepSeek keys typically start with 'sk-'." };
      }
      break;
    case "xai":
      if (!trimmed.startsWith("xai-")) {
        return { valid: false, hint: "xAI keys typically start with 'xai-'." };
      }
      break;
    case "google":
      if (!trimmed.startsWith("AIza") && trimmed.length < 20) {
        return { valid: false, hint: "Google Gemini keys typically start with 'AIza'." };
      }
      break;
    case "openrouter":
      if (!trimmed.startsWith("sk-or-")) {
        return { valid: false, hint: "OpenRouter keys typically start with 'sk-or-'." };
      }
      break;
    case "groq":
      if (!trimmed.startsWith("gsk_")) {
        return { valid: false, hint: "Groq keys typically start with 'gsk_'." };
      }
      break;
  }

  return { valid: true };
}

/** How to set an environment variable for the current shell: PowerShell syntax on Windows. */
export function envVarHint(name: string, platform: string = process.platform): string {
  return platform === "win32" ? `$env:${name} = "your-key"` : `export ${name}=your-key`;
}

/**
 * Runs `work` while a one-line progress row ("| Testing key...") shows above the status line.
 * The row is a transient notice, never scrollback, and is cleared when the work ends.
 */
export async function withProgress<T>(
  state: Pick<InteractiveState, "notice" | "now" | "app">,
  text: string,
  work: () => Promise<T>,
): Promise<T> {
  const frames = ["|", "/", "-", "\\"];
  const app = state.app as { scheduleRender?: () => void } | undefined;
  const now = () => state.now?.() ?? Date.now();
  let i = 0;
  const tick = () => {
    state.notice = { text: `${frames[i % frames.length]} ${text}`, until: now() + 1000 };
    app?.scheduleRender?.();
  };
  tick();
  const timer = setInterval(() => {
    i++;
    tick();
  }, 120);
  timer.unref?.();
  try {
    return await work();
  } finally {
    clearInterval(timer);
    state.notice = undefined;
    app?.scheduleRender?.();
  }
}

/**
 * Shows the provider's free-tier data note once (Gemini free tier, OpenRouter free models),
 * through the existing consent check, and remembers it was shown. A note, not a gate: nothing
 * is blocked, and it never repeats for the same provider and wording.
 */
export async function showDataPolicyNote(
  state: Pick<InteractiveState, "committedLines">,
  def: ProviderDef,
  acknowledged: Record<string, unknown> | undefined,
): Promise<boolean> {
  if (!def.dataPolicyNote) return false;
  const gate = checkDataPolicyConsent({
    provider: def,
    projectId: "-",
    tier: "free",
    userSettings: { [`privacy.acknowledged.${def.id}`]: acknowledged?.[def.id] },
  });
  if (gate.allowed || !gate.note) return false;
  state.committedLines.push(...formatNotice(`Free tier: ${gate.note}`, "info"));
  await updateUserSettings({
    privacy: {
      acknowledged: { [def.id]: { at: new Date().toISOString(), noteHash: gate.noteHash } },
    },
  });
  return true;
}

export type ConnectOutcome =
  | {
      status: "connected";
      /** Where the key lives: the environment (never copied) or a store Rylow wrote. */
      source: CredentialSource;
      fingerprint?: string | undefined;
      envVar?: string | undefined;
      /** True when the provider accepted the key; false when it could not be reached. */
      verified: boolean;
    }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

export interface ConnectOptions {
  state: InteractiveState;
  def: ProviderDef;
  credentialManager: CredentialManager;
  fetchFn?: typeof fetch | undefined;
  /** A key given on the command line (one attempt, never re-asked). */
  directKey?: string | undefined;
  noVerify?: boolean | undefined;
  /** Offer the key found in the environment or the store before asking for a new one. */
  offerExisting?: boolean | undefined;
}

const verdictLine = (name: string, v: Extract<KeyVerification, { ok: false; rejected: true }>) =>
  `${name} rejected the key (${v.status}). Not saved.`;

/**
 * Gets a working key for a provider and stores it. One Enter when a key already sits in the
 * environment; otherwise a masked paste. The key is tested against the provider (3 s, with a
 * progress row), a rejected key is never saved and is asked for again at most three times, and
 * an unreachable provider saves the key with an honest warning. Keys from the environment are
 * used as they are and never copied to disk.
 */
export async function connectProvider(options: ConnectOptions): Promise<ConnectOutcome> {
  const { state, def, credentialManager: cm } = options;
  const fetchFn = options.fetchFn ?? state.fetchFn ?? globalThis.fetch;
  const name = shortName(def);
  const envVar = providerEnvVar(def.id);
  const warn = (text: string) => state.committedLines.push(...formatNotice(text, "warning"));

  const test = (key: string): Promise<KeyVerification> =>
    withProgress(state, `Testing the ${name} key...`, () =>
      verifyApiKey(def, key, fetchFn, KEY_TEST_TIMEOUT_MS),
    );

  // 1. A key that is already there: one Enter uses it.
  if (!options.directKey && options.offerExisting !== false && state.openSelector) {
    const existing = await cm.resolve(def.id);
    if (existing && existing.source !== "flag") {
      const fromEnv = existing.source === "env";
      const choice = await state.openSelector(
        fromEnv ? `Use ${envVar} for ${name}?` : `${name} is already connected`,
        [
          {
            id: "use",
            label: fromEnv ? "Use it" : "Keep the saved key",
            description: fromEnv ? "from your environment, not copied to disk" : existing.source,
          },
          { id: "paste", label: "Paste a different key" },
        ],
      );
      if (!choice) return { status: "cancelled" };
      if (choice.id === "use") {
        if (options.noVerify) {
          return {
            status: "connected",
            source: existing.source,
            envVar: fromEnv ? envVar : undefined,
            verified: false,
          };
        }
        const check = await test(existing.value);
        if (check.ok || !check.rejected) {
          if (!check.ok)
            warn(`Could not test the ${name} key (${check.message}). Using it anyway.`);
          return {
            status: "connected",
            source: existing.source,
            fingerprint: existing.fingerprint,
            envVar: fromEnv ? envVar : undefined,
            verified: check.ok,
          };
        }
        warn(verdictLine(name, check));
        // The stored/env key is bad: fall through to ask for a new one.
      }
    }
  }

  // 2. Ask for a key (or take the one given), test it, keep it.
  let key = options.directKey?.trim();
  let problem = "";
  const page = KEY_PAGES[def.id];
  for (let attempt = 0; attempt < MAX_KEY_ATTEMPTS; attempt++) {
    if (!key) {
      if (!state.openTextInput) {
        return {
          status: "failed",
          message: `No key given. Set ${envVar} (${envVarHint(envVar)}) or run: rylow auth login ${def.id}`,
        };
      }
      const input = await state.openTextInput(
        `API key for ${name}${problem ? ` (${problem})` : ""}`,
        {
          masked: true,
          placeholder: page ? `Paste your key · get one at ${page}` : "Paste your API key",
        },
      );
      if (!input?.trim()) return { status: "cancelled" };
      key = input.trim();
    }

    if (attempt === 0) {
      const format = validateKeyFormat(def.id, key);
      if (!format.valid) warn(format.hint ?? "The key does not look right.");
    }

    let verified = false;
    if (!options.noVerify) {
      const check = await test(key);
      if (check.ok) {
        verified = true;
      } else if (check.rejected) {
        const line = verdictLine(name, check);
        if (options.directKey || attempt === MAX_KEY_ATTEMPTS - 1) {
          return {
            status: "failed",
            message: `${line}${options.directKey ? "" : ` Gave up after ${MAX_KEY_ATTEMPTS} tries.`} Run /connect ${def.id} to try again.`,
          };
        }
        warn(line);
        problem = `rejected, try ${attempt + 2} of ${MAX_KEY_ATTEMPTS}`;
        key = undefined;
        continue;
      } else {
        warn(
          `Could not test the ${name} key (${check.message.replace(/^could not verify the key: /, "")}). Saved it anyway.`,
        );
      }
    }

    try {
      // Never copied into process.env: it would leak into every child process the agent starts.
      const stored = await cm.store(def.id, key);
      return {
        status: "connected",
        source: stored.source,
        fingerprint: stored.fingerprint,
        verified,
      };
    } catch (err) {
      return { status: "failed", message: `Could not save the key: ${(err as Error).message}` };
    }
  }
  return { status: "cancelled" };
}
