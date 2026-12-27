import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  createRylowError,
  DEFAULT_SETTINGS,
  ErrorCode,
  migrateAndValidateSettings,
  type Settings,
  settingsSchema,
} from "@rylow/protocol";
import { mergeLayer } from "./merge.js";
import type { LoadSettingsOptions, ResolvedSettings, SettingsOrigin } from "./types.js";

/** Index of the next character after `i` that is not whitespace or a comment. */
function nextSignificant(text: string, i: number): number {
  let j = i;
  while (j < text.length) {
    const ch = text[j];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      j++;
    } else if (ch === "/" && text[j + 1] === "/") {
      while (j < text.length && text[j] !== "\n") j++;
    } else if (ch === "/" && text[j + 1] === "*") {
      j += 2;
      while (j < text.length && !(text[j] === "*" && text[j + 1] === "/")) j++;
      j += 2;
    } else {
      return j;
    }
  }
  return j;
}

/**
 * Strips single-line (`// ...`) and multi-line (`/* ... * /`) comments and trailing commas from JSONC.
 * Comments and trailing commas are only recognised outside strings, and newlines
 * inside block comments are kept so JSON.parse error line numbers stay accurate.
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
        // Skip till newline
        i += 1;
        while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
          i++;
        }
        if (i < text.length) result += text[i];
      } else if (ch === "/" && next === "*") {
        // Skip till */, keeping line breaks
        i += 2;
        while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
          if (text[i] === "\n") result += "\n";
          i++;
        }
        i += 1; // skip /
      } else if (ch === ",") {
        // Trailing comma: drop it when the next significant token closes the container.
        const after = text[nextSignificant(text, i + 1)];
        if (after !== "}" && after !== "]") result += ch;
      } else {
        result += ch;
      }
    }
  }

  const sanitized = result.trim();
  if (!sanitized) {
    return {};
  }
  return JSON.parse(sanitized) as Record<string, unknown>;
}

type JsoncRead = { value: Record<string, unknown> } | { error: string } | null;

/** Reads a JSONC settings file: null when absent, else its value or a parse error. */
async function tryReadJsonc(filePath: string): Promise<JsoncRead> {
  if (!existsSync(filePath)) return null;
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    return { error: `cannot be read: ${(err as Error).message}` };
  }
  try {
    const value = parseJsonc(raw.replace(/^﻿/, ""));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { error: "is not a JSON object" };
    }
    return { value };
  } catch (err) {
    const message = (err as Error).message;
    const line = /\(line (\d+)/.exec(message)?.[1];
    return { error: `is invalid JSON${line ? ` (line ${line})` : ""}: ${message}` };
  }
}

/** Removes the value at `keyPath` (array elements are removed from their array). */
function deletePath(target: Record<string, unknown>, keyPath: PropertyKey[]): boolean {
  const idx = keyPath.findIndex((k) => typeof k === "number");
  const effective = idx >= 0 ? keyPath.slice(0, idx + 1) : keyPath;
  let cur: unknown = target;
  for (const key of effective.slice(0, -1)) {
    if (!cur || typeof cur !== "object") return false;
    cur = (cur as Record<PropertyKey, unknown>)[key as string];
  }
  const last = effective[effective.length - 1];
  if (!cur || typeof cur !== "object" || last === undefined) return false;
  if (Array.isArray(cur) && typeof last === "number") {
    if (last >= cur.length) return false;
    cur.splice(last, 1);
    return true;
  }
  const obj = cur as Record<PropertyKey, unknown>;
  if (!(last in obj)) return false;
  delete obj[last as string];
  return true;
}

/**
 * Validates one settings layer on its own (over the defaults) and removes every
 * key the schema rejects, so one bad key never discards the rest of the layer.
 * Returns the dotted paths that were removed, with the schema message.
 */
function stripInvalidKeys(layer: Record<string, unknown>): string[] {
  const removed: string[] = [];
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = settingsSchema.safeParse(layer);
    if (result.success) break;
    let progressed = false;
    for (const issue of result.error.issues) {
      if (issue.path.length === 0) continue;
      if (deletePath(layer, issue.path)) {
        removed.push(`${issue.path.join(".")} (${issue.message})`);
        progressed = true;
        break; // re-validate: indexes shift after an array removal
      }
    }
    if (!progressed) break;
  }
  return removed;
}

function displayPath(file: string | undefined, fallback: string): string {
  if (!file) return fallback;
  const home = os.homedir();
  return file.startsWith(home) ? `~${file.slice(home.length)}` : file;
}

/**
 * Loads, merges, and validates configuration settings across all layers
 * adhering strictly to the 5-layer hierarchy and precedence matrix:
 * Defaults -> User -> Project -> Project Local -> Session -> Env -> CLI flags -> Managed
 *
 * Errors are never silent: an unreadable or invalid user/project file is skipped
 * with a warning, invalid keys are dropped one by one with a warning each, and a
 * broken managed (admin) file fails closed by throwing SETTINGS_MANAGED_INVALID.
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
  // Fail closed: callers pass the trust-store answer; an omitted value means untrusted.
  const isTrusted = options.trusted ?? false;

  /** Drops schema-invalid keys from a layer, warning once per key. */
  const sanitizeLayer = (layer: Record<string, unknown>, label: string) => {
    for (const removed of stripInvalidKeys(layer)) {
      notifyWarning(`settings: ${label}: ignoring invalid value for ${removed}`);
    }
  };

  /** Reads a user/project file layer; parse errors skip only that layer. */
  const readFileLayer = async (file: string) => {
    const read = await tryReadJsonc(file);
    if (!read) return null;
    if ("error" in read) {
      notifyWarning(`settings: ${displayPath(file, file)} ${read.error}. This file was ignored.`);
      return null;
    }
    sanitizeLayer(read.value, displayPath(file, file));
    return read.value;
  };

  // 1. User settings: ~/.rylow/settings.json
  const userSettingsPath = path.join(homeDir, "settings.json");
  const userRaw = await readFileLayer(userSettingsPath);
  if (userRaw) {
    mergeLayer(merged, userRaw, "user", userSettingsPath, origins, warnings, true);
  }

  // 2. Project settings: <root>/.rylow/settings.json
  const projectSettingsPath = path.join(workspaceRoot, ".rylow", "settings.json");
  const projectRaw = await readFileLayer(projectSettingsPath);
  if (projectRaw) {
    mergeLayer(merged, projectRaw, "project", projectSettingsPath, origins, warnings, isTrusted);
  }

  // 3. Project Local settings: <root>/.rylow/settings.local.json
  const localSettingsPath = path.join(workspaceRoot, ".rylow", "settings.local.json");
  const localRaw = await readFileLayer(localSettingsPath);
  if (localRaw) {
    mergeLayer(merged, localRaw, "local", localSettingsPath, origins, warnings, isTrusted);
  }

  // 4. Session overrides
  if (options.sessionOverrides) {
    mergeLayer(
      merged,
      options.sessionOverrides as Record<string, unknown>,
      "session",
      undefined,
      origins,
      warnings,
      true,
    );
  }

  // 5. Environment variables
  const envOverrides: Record<string, unknown> = {};
  if (env.RYLOW_MODEL) {
    envOverrides.model = { main: env.RYLOW_MODEL };
  }
  if (env.RYLOW_MODE) {
    envOverrides.permissions = { mode: env.RYLOW_MODE };
  }
  if (env.RYLOW_THEME) {
    envOverrides.ui = { theme: env.RYLOW_THEME };
  }
  if (env.RYLOW_EFFORT) {
    envOverrides.effort = env.RYLOW_EFFORT;
  }
  if (env.RYLOW_MAX_TOKENS) {
    const val = Number.parseInt(env.RYLOW_MAX_TOKENS, 10);
    if (!Number.isNaN(val)) {
      envOverrides.context = { maxTokens: val };
    }
  }
  if (Object.keys(envOverrides).length > 0) {
    sanitizeLayer(envOverrides, "environment (RYLOW_*)");
    mergeLayer(merged, envOverrides, "env", undefined, origins, warnings, true);
  }

  // 6. CLI flags
  const flagOverrides: Record<string, unknown> = {};
  const flags = options.flags ?? {};
  if (typeof flags.model === "string") {
    flagOverrides.model = { main: flags.model };
  }
  if (typeof flags.mode === "string") {
    flagOverrides.permissions = { mode: flags.mode };
  }
  if (typeof flags.theme === "string") {
    flagOverrides.ui = { theme: flags.theme };
  }
  if (typeof flags.effort === "string") {
    flagOverrides.effort = flags.effort;
  }
  if (Object.keys(flagOverrides).length > 0) {
    sanitizeLayer(flagOverrides, "command-line flags");
    mergeLayer(merged, flagOverrides, "flags", undefined, origins, warnings, true);
  }

  // 7. Managed settings (if present). These are admin restrictions, so they fail
  // closed: an unreadable or invalid file stops Rylow instead of being ignored.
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

  const managedRead = await tryReadJsonc(managedPath);
  if (managedRead) {
    const problem =
      "error" in managedRead
        ? managedRead.error
        : (() => {
            const copy = JSON.parse(JSON.stringify(managedRead.value)) as Record<string, unknown>;
            const removed = stripInvalidKeys(copy);
            return removed.length > 0 ? `has invalid values: ${removed.join("; ")}` : undefined;
          })();
    if (problem) {
      throw createRylowError({
        code: ErrorCode.SETTINGS_MANAGED_INVALID,
        class: "config",
        userMessage: `Managed settings file ${managedPath} ${problem}. Rylow will not start until an administrator fixes it.`,
      });
    }
    if ("value" in managedRead) {
      mergeLayer(merged, managedRead.value, "managed", managedPath, origins, warnings, true);
    }
  }

  // Validate the merged result. Layers were validated individually, so this only
  // fails on cross-layer combinations; drop those keys too rather than all settings.
  let finalSettings: Settings;
  try {
    finalSettings = migrateAndValidateSettings(merged);
  } catch {
    sanitizeLayer(merged, "merged settings");
    finalSettings = migrateAndValidateSettings(merged);
  }

  return {
    settings: finalSettings,
    origins,
    warnings,
  };
}
