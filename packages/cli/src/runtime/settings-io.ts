import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";

export interface UpdateUserSettingsOptions {
  /** Exact directory containing settings.json (e.g. from RYLOW_HOME). */
  settingsDir?: string | undefined;
  /** User home directory whose `.rylow/settings.json` should be updated. */
  homeDir?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export type UpdateUserSettingsResult =
  | { ok: true; path: string; settings: Record<string, unknown> }
  | { ok: false; path: string; error: string };

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function deepMergeInto(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (isPlainObject(val) && isPlainObject(target[key])) {
      target[key] = deepMergeInto({ ...target[key] }, val);
    } else if (isPlainObject(val)) {
      target[key] = deepMergeInto({}, val);
    } else {
      target[key] = val;
    }
  }
  return target;
}

/**
 * Resolves the target `~/.rylow/settings.json` path respecting settingsDir, RYLOW_HOME, and homeDir.
 */
export function resolveUserSettingsPath(options?: UpdateUserSettingsOptions): string {
  const env = options?.env ?? process.env;
  const dir =
    options?.settingsDir ??
    (options?.homeDir
      ? path.join(options.homeDir, ".rylow")
      : env.RYLOW_HOME?.trim()
        ? path.resolve(env.RYLOW_HOME)
        : path.join(os.homedir(), ".rylow"));
  return path.join(dir, "settings.json");
}

/**
 * Reads, deep-merges, and atomically writes user settings (`settings.json`).
 * Returns errors explicitly instead of swallowing failures.
 */
export function updateUserSettings(
  patch: Record<string, unknown>,
  options?: UpdateUserSettingsOptions,
): UpdateUserSettingsResult {
  const settingsPath = resolveUserSettingsPath(options);
  const dir = path.dirname(settingsPath);
  const tmpPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    fs.mkdirSync(dir, { recursive: true });

    let existing: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, "utf8");
      if (raw.trim().length > 0) {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPlainObject(parsed)) {
          return {
            ok: false,
            path: settingsPath,
            error: `Existing ${settingsPath} must contain a JSON object`,
          };
        }
        existing = parsed;
      }
    }

    const updated = deepMergeInto({ ...existing }, patch);
    fs.writeFileSync(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, settingsPath);

    return { ok: true, path: settingsPath, settings: updated };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    return {
      ok: false,
      path: settingsPath,
      error: (err as Error).message,
    };
  }
}
