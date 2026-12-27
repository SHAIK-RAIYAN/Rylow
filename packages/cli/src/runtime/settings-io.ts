import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { applyProviderSettings, type ProviderRegistry } from "@rylow/ai";
import { parseJsonc } from "@rylow/core";
import { settingsSchema } from "@rylow/protocol";

/** Rylow's per-user directory: RYLOW_HOME, else ~/.rylow. */
export function rylowHomeDir(): string {
  return process.env.RYLOW_HOME
    ? path.resolve(process.env.RYLOW_HOME)
    : path.join(os.homedir(), ".rylow");
}

/** Path of the user settings file (~/.rylow/settings.json). */
export function userSettingsPath(rylowHome: string = rylowHomeDir()): string {
  return path.join(rylowHome, "settings.json");
}

export type SettingsPatch = Record<string, unknown>;

export type SettingsWriteResult =
  | { ok: true; path: string }
  | { ok: false; path: string; error: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep-merges `patch` into `target` (objects merge, everything else replaces). */
function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = target[key];
    if (isPlainObject(value) && isPlainObject(current)) {
      deepMerge(current, value);
    } else {
      target[key] = isPlainObject(value) ? structuredClone(value) : value;
    }
  }
}

/** Path of a folder's own settings file (<folder>/.rylow/settings.json). */
export function projectSettingsPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".rylow", "settings.json");
}

/** Reads the user settings file as plain JSON ({} when it does not exist). */
export async function readUserSettings(
  rylowHome: string = rylowHomeDir(),
): Promise<Record<string, unknown>> {
  return readSettingsFile(userSettingsPath(rylowHome));
}

/** Reads any settings file as plain JSON ({} when it does not exist). */
export async function readSettingsFile(file: string): Promise<Record<string, unknown>> {
  try {
    // JSONC is accepted (comments are not preserved when the file is rewritten).
    // A UTF-8 BOM (Windows editors add one) is not part of the JSON.
    const parsed: unknown = parseJsonc((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    return isPlainObject(parsed) ? parsed : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

/**
 * Reads ~/.rylow/settings.json, deep-merges `patch` into it and writes it back
 * atomically (temp file + rename). Errors are returned, not swallowed, so the
 * caller can tell the user. An existing file that is not valid JSON is left
 * untouched rather than overwritten.
 */
/** Writes in this process run one after another (two quick /theme changes must not share a temp file). */
let writeQueue: Promise<unknown> = Promise.resolve();

export function updateUserSettings(
  patch: SettingsPatch,
  rylowHome: string = rylowHomeDir(),
): Promise<SettingsWriteResult> {
  return updateSettingsFile(userSettingsPath(rylowHome), patch);
}

/** Same as updateUserSettings for any settings file (the folder's .rylow/settings.json). Shares the write queue. */
export function updateSettingsFile(
  file: string,
  patch: SettingsPatch,
): Promise<SettingsWriteResult> {
  const run = writeQueue.then(() => writeSettingsFile(file, patch));
  writeQueue = run.catch(() => undefined);
  return run;
}

async function writeSettingsFile(file: string, patch: SettingsPatch): Promise<SettingsWriteResult> {
  try {
    const current = await readSettingsFile(file);
    deepMerge(current, patch);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    try {
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, path: file, error: (err as Error).message };
  }
}

/** One-line note for a failed settings write, or "" on success. */
export function settingsWriteNote(result: SettingsWriteResult): string {
  return result.ok ? "" : `\n⚠ Could not save to ${result.path}: ${result.error}`;
}

/**
 * Applies `providers` from the user settings file to a registry, for commands
 * that run without a full runtime (`rylow provider`, `rylow model`). Only the
 * user file is read: base URLs and headers are never taken from project
 * settings. Returns warnings (invalid entries, insecure URLs).
 */
export async function applyUserProviderSettings(
  registry: ProviderRegistry,
  rylowHome: string = rylowHomeDir(),
): Promise<string[]> {
  let raw: Record<string, unknown>;
  try {
    raw = await readUserSettings(rylowHome);
  } catch (err) {
    return [`Could not read ${userSettingsPath(rylowHome)}: ${(err as Error).message}`];
  }
  if (raw.providers === undefined) return [];
  const parsed = settingsSchema.shape.providers.safeParse(raw.providers);
  if (!parsed.success) {
    return [
      `Ignoring invalid 'providers' in ${userSettingsPath(rylowHome)}: ${parsed.error.message}`,
    ];
  }
  return applyProviderSettings(registry, { providers: parsed.data });
}

/**
 * Removes one key path from the user settings file (e.g. ["providers", "my-llm"]).
 * Returns whether the key existed.
 */
export async function deleteUserSetting(
  keyPath: string[],
  rylowHome: string = rylowHomeDir(),
): Promise<SettingsWriteResult & { existed?: boolean }> {
  return deleteSettingsKey(userSettingsPath(rylowHome), keyPath);
}

/** Removes one key path from any settings file. Returns whether the key existed. */
export function deleteSettingsKey(
  file: string,
  keyPath: string[],
): Promise<SettingsWriteResult & { existed?: boolean }> {
  const run = writeQueue.then(() => removeSettingsKey(file, keyPath));
  writeQueue = run.catch(() => undefined);
  return run;
}

async function removeSettingsKey(
  file: string,
  keyPath: string[],
): Promise<SettingsWriteResult & { existed?: boolean }> {
  try {
    const current = await readSettingsFile(file);
    let node: unknown = current;
    for (const k of keyPath.slice(0, -1)) {
      node = isPlainObject(node) ? node[k] : undefined;
    }
    const last = keyPath[keyPath.length - 1];
    if (!isPlainObject(node) || last === undefined || !Object.hasOwn(node, last)) {
      return { ok: true, path: file, existed: false };
    }
    delete node[last];
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    try {
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    return { ok: true, path: file, existed: true };
  } catch (err) {
    return { ok: false, path: file, error: (err as Error).message };
  }
}
