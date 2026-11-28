import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  DEFAULT_SETTINGS,
  ErrorCode,
  migrateAndValidateSettings,
  RylowError,
  type Settings,
  settingsSchema,
} from "@rylow/protocol";
import { mergeLayer } from "./merge.js";
import type {
  LoadSettingsOptions,
  ResolvedSettings,
  SettingsOrigin,
  SettingsScope,
} from "./types.js";

function findNextSignificantCharIndex(text: string, startIdx: number): number {
  let i = startIdx;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    return i;
  }
  return -1;
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  const bounded = Math.min(Math.max(0, offset), text.length);
  for (let i = 0; i < bounded; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

/**
 * Strips single-line (`// ...`) and multi-line (`/* ... * /`) comments and trailing commas from JSONC
 * inside the single-pass tokenizer so string contents (like `"x,}"`) are preserved untouched.
 */
export function parseJsonc(text: string): Record<string, unknown> {
  let insideString = false;
  let stringChar = "";
  let isEscaped = false;
  let result = "";

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (insideString) {
      result += ch;
      if (isEscaped) {
        isEscaped = false;
      } else if (ch === "\\") {
        isEscaped = true;
      } else if (ch === stringChar) {
        insideString = false;
      }
    } else {
      if (ch === '"' || ch === "'") {
        insideString = true;
        stringChar = ch;
        result += ch;
      } else if (ch === "/" && next === "/") {
        i += 1;
        while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
          i++;
        }
        if (i < text.length) result += text[i];
      } else if (ch === "/" && next === "*") {
        i += 2;
        while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
          i++;
        }
        i += 1; // skip /
      } else if (ch === ",") {
        const nextIdx = findNextSignificantCharIndex(text, i + 1);
        const nextSig = nextIdx >= 0 ? text[nextIdx] : undefined;
        if (nextSig === "}" || nextSig === "]") {
          // Skip trailing comma outside string
          continue;
        }
        result += ch;
      } else {
        result += ch;
      }
    }
  }

  const trimmed = result.trim();
  if (!trimmed) {
    return {};
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Root JSON value must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    const msg = (err as Error).message;
    const posMatch = /position (\d+)/i.exec(msg);
    const lineMatch = /line (\d+)/i.exec(msg);
    const lineNum = lineMatch
      ? Number(lineMatch[1])
      : posMatch
        ? lineNumberAtOffset(trimmed, Number(posMatch[1]))
        : 1;
    const wrapped = new Error(`line ${lineNum}: ${msg}`);
    throw wrapped;
  }
}

type ReadJsoncResult =
  | { exists: false }
  | { exists: true; value: Record<string, unknown> }
  | { exists: true; error: string };

async function tryReadJsonc(filePath: string): Promise<ReadJsoncResult> {
  if (!existsSync(filePath)) return { exists: false };
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return { exists: true, value: parseJsonc(raw) };
  } catch (err) {
    return { exists: true, error: (err as Error).message };
  }
}

function deleteNestedKey(obj: Record<string, unknown>, pathSegments: PropertyKey[]): boolean {
  if (pathSegments.length === 0) return false;
  let curr: unknown = obj;
  for (let i = 0; i < pathSegments.length - 1; i++) {
    const seg = pathSegments[i];
    if (typeof curr !== "object" || curr === null || seg === undefined) return false;
    curr = (curr as Record<PropertyKey, unknown>)[seg];
  }
  const last = pathSegments[pathSegments.length - 1];
  if (typeof curr === "object" && curr !== null && last !== undefined) {
    if (Array.isArray(curr) && typeof last === "number") {
      curr.splice(last, 1);
      return true;
    }
    delete (curr as Record<PropertyKey, unknown>)[last];
    return true;
  }
  return false;
}

function sanitizeLayer(
  rawLayer: Record<string, unknown>,
  scope: SettingsScope,
  notifyWarning: (w: string) => void,
): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(rawLayer)) as Record<string, unknown>;
  for (let pass = 0; pass < 25; pass++) {
    const candidate = { ...copy };
    if (typeof candidate.settingsVersion !== "number") {
      candidate.settingsVersion = 1;
    }
    const parsed = settingsSchema.safeParse(candidate);
    if (parsed.success) {
      return copy;
    }
    let removedAny = false;
    for (const issue of parsed.error.issues) {
      if (issue.path.length === 0) continue;
      const keyPath = issue.path.map(String).join(".");
      notifyWarning(`settings (${scope}): invalid key '${keyPath}' dropped (${issue.message})`);
      if (deleteNestedKey(copy, issue.path)) {
        removedAny = true;
      }
    }
    if (!removedAny) break;
  }
  return copy;
}

/**
 * Loads, merges, and validates configuration settings across all layers
 * adhering strictly to the 5-layer hierarchy and precedence matrix:
 * Defaults -> User -> Project -> Project Local -> Session -> Env -> CLI flags -> Managed
 */
export async function loadSettings(options: LoadSettingsOptions = {}): Promise<ResolvedSettings> {
  const warnings: string[] = [];
  const notifyWarning = (w: string) => {
    warnings.push(w);
    options.onWarning?.(w);
  };
  const origins = new Map<string, SettingsOrigin>();

  // Start with default settings
  const merged: Record<string, unknown> = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const key of Object.keys(merged)) {
    origins.set(key, { scope: "defaults", keyPath: key });
  }

  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
  const homeDir = options.homeDir ?? process.env.RYLOW_HOME ?? path.join(os.homedir(), ".rylow");
  const env = options.env ?? process.env;
  const isTrusted = options.trusted ?? true;

  // 1. User settings: ~/.rylow/settings.json
  const userSettingsPath = path.join(homeDir, "settings.json");
  const userRead = await tryReadJsonc(userSettingsPath);
  if (userRead.exists) {
    if ("error" in userRead) {
      notifyWarning(`settings: ${userSettingsPath} is invalid JSON (${userRead.error})`);
    } else {
      const sanitized = sanitizeLayer(userRead.value, "user", notifyWarning);
      mergeLayer(merged, sanitized, "user", userSettingsPath, origins, warnings, true);
    }
  }

  // 2. Project settings: <root>/.rylow/settings.json
  const projectSettingsPath = path.join(workspaceRoot, ".rylow", "settings.json");
  const projectRead = await tryReadJsonc(projectSettingsPath);
  if (projectRead.exists) {
    if ("error" in projectRead) {
      notifyWarning(`settings: ${projectSettingsPath} is invalid JSON (${projectRead.error})`);
    } else {
      const sanitized = sanitizeLayer(projectRead.value, "project", notifyWarning);
      mergeLayer(merged, sanitized, "project", projectSettingsPath, origins, warnings, isTrusted);
    }
  }

  // 3. Project Local settings: <root>/.rylow/settings.local.json
  const localSettingsPath = path.join(workspaceRoot, ".rylow", "settings.local.json");
  const localRead = await tryReadJsonc(localSettingsPath);
  if (localRead.exists) {
    if ("error" in localRead) {
      notifyWarning(`settings: ${localSettingsPath} is invalid JSON (${localRead.error})`);
    } else {
      const sanitized = sanitizeLayer(localRead.value, "local", notifyWarning);
      mergeLayer(merged, sanitized, "local", localSettingsPath, origins, warnings, isTrusted);
    }
  }

  // 4. Session overrides
  if (options.sessionOverrides) {
    const sanitized = sanitizeLayer(
      options.sessionOverrides as Record<string, unknown>,
      "session",
      notifyWarning,
    );
    mergeLayer(merged, sanitized, "session", undefined, origins, warnings, true);
  }

  // 5. Environment variables
  const envOverrides: Record<string, unknown> = {};
  if (env.RYLOW_MODEL) {
    envOverrides.model = { ...(merged.model as Record<string, unknown>), main: env.RYLOW_MODEL };
  }
  if (env.RYLOW_MODE) {
    envOverrides.permissions = {
      ...(merged.permissions as Record<string, unknown>),
      mode: env.RYLOW_MODE,
    };
  }
  if (env.RYLOW_THEME) {
    envOverrides.ui = { ...(merged.ui as Record<string, unknown>), theme: env.RYLOW_THEME };
  }
  if (env.RYLOW_EFFORT) {
    envOverrides.effort = env.RYLOW_EFFORT;
  }
  if (env.RYLOW_MAX_TOKENS) {
    const val = Number.parseInt(env.RYLOW_MAX_TOKENS, 10);
    if (!Number.isNaN(val)) {
      envOverrides.context = { ...(merged.context as Record<string, unknown>), maxTokens: val };
    }
  }
  if (Object.keys(envOverrides).length > 0) {
    const sanitized = sanitizeLayer(envOverrides, "env", notifyWarning);
    mergeLayer(merged, sanitized, "env", undefined, origins, warnings, true);
  }

  // 6. CLI flags
  const flagOverrides: Record<string, unknown> = {};
  const flags = options.flags ?? {};
  if (typeof flags.model === "string") {
    flagOverrides.model = { ...(merged.model as Record<string, unknown>), main: flags.model };
  }
  if (typeof flags.mode === "string") {
    flagOverrides.permissions = {
      ...(merged.permissions as Record<string, unknown>),
      mode: flags.mode,
    };
  }
  if (typeof flags.theme === "string") {
    flagOverrides.ui = { ...(merged.ui as Record<string, unknown>), theme: flags.theme };
  }
  if (typeof flags.effort === "string") {
    flagOverrides.effort = flags.effort;
  }
  if (Object.keys(flagOverrides).length > 0) {
    const sanitized = sanitizeLayer(flagOverrides, "flags", notifyWarning);
    mergeLayer(merged, sanitized, "flags", undefined, origins, warnings, true);
  }

  // 7. Managed settings (if present) - fail closed on parse error
  let managedPath = options.managedPath;
  if (!managedPath) {
    if (process.platform === "win32") {
      const programData = process.env.ProgramData || "C:\\ProgramData";
      managedPath = path.join(programData, "Rylow", "managed-settings.json");
    } else if (process.platform === "darwin") {
      managedPath = "/Library/Application Support/Rylow/managed-settings.json";
    } else {
      managedPath = "/etc/rylow/managed-settings.json";
    }
  }

  if (existsSync(managedPath)) {
    const managedRead = await tryReadJsonc(managedPath);
    if (managedRead.exists) {
      if ("error" in managedRead) {
        throw new RylowError({
          code: ErrorCode.SETTINGS_MANAGED_INVALID,
          class: "config",
          retryable: false,
          userMessage: `SETTINGS_MANAGED_INVALID: Managed settings file '${managedPath}' is invalid JSON (${managedRead.error}).`,
          audience: "user",
        });
      }
      const sanitized = sanitizeLayer(managedRead.value, "managed", notifyWarning);
      mergeLayer(merged, sanitized, "managed", managedPath, origins, warnings, true);
    }
  }

  // Validate final object (each layer was already sanitized so merged stays intact)
  let finalSettings: Settings;
  try {
    finalSettings = migrateAndValidateSettings(merged);
  } catch (err) {
    notifyWarning(
      `Settings validation failed: ${(err as Error).message}. Falling back to default.`,
    );
    finalSettings = DEFAULT_SETTINGS;
  }

  return {
    settings: finalSettings,
    origins,
    warnings,
  };
}
