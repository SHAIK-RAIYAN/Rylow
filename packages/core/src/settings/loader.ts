import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { DEFAULT_SETTINGS, migrateAndValidateSettings, type Settings } from "@rylow/protocol";
import { mergeLayer } from "./merge.js";
import type { LoadSettingsOptions, ResolvedSettings, SettingsOrigin } from "./types.js";

/**
 * Strips single-line (`// ...`) and multi-line (`/* ... * /`) comments and trailing commas from JSONC.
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
        // Skip till */
        i += 2;
        while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
          i++;
        }
        i += 1; // skip /
      } else {
        result += ch;
      }
    }
  }

  // Remove trailing commas before } or ]
  const sanitized = result.replace(/,\s*([}\]])/g, "$1").trim();
  if (!sanitized) {
    return {};
  }
  return JSON.parse(sanitized) as Record<string, unknown>;
}

async function tryReadJsonc(filePath: string): Promise<Record<string, unknown> | null> {
  if (!existsSync(filePath)) return null;
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return parseJsonc(raw);
  } catch {
    return null;
  }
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
  const userRaw = await tryReadJsonc(userSettingsPath);
  if (userRaw) {
    mergeLayer(merged, userRaw, "user", userSettingsPath, origins, warnings, true);
  }

  // 2. Project settings: <root>/.rylow/settings.json
  const projectSettingsPath = path.join(workspaceRoot, ".rylow", "settings.json");
  const projectRaw = await tryReadJsonc(projectSettingsPath);
  if (projectRaw) {
    mergeLayer(merged, projectRaw, "project", projectSettingsPath, origins, warnings, isTrusted);
  }

  // 3. Project Local settings: <root>/.rylow/settings.local.json
  const localSettingsPath = path.join(workspaceRoot, ".rylow", "settings.local.json");
  const localRaw = await tryReadJsonc(localSettingsPath);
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
    mergeLayer(merged, envOverrides, "env", undefined, origins, warnings, true);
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
    mergeLayer(merged, flagOverrides, "flags", undefined, origins, warnings, true);
  }

  // 7. Managed settings (if present)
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
    try {
      const managedRaw = await tryReadJsonc(managedPath);
      if (managedRaw) {
        mergeLayer(merged, managedRaw, "managed", managedPath, origins, warnings, true);
      }
    } catch {
      // Managed file fails closed per CANONICAL_SPEC
      notifyWarning(`Managed policy file ${managedPath} failed to parse; failing closed.`);
      merged.permissions = {
        ...(merged.permissions as Record<string, unknown>),
        mode: "plan",
      };
      merged.shell = {
        ...(merged.shell as Record<string, unknown>),
        enabled: false,
      };
    }
  }

  // Validate final object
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
