import * as path from "node:path";
import { isScopeForbidden } from "@rylow/core";
import { DEFAULT_SETTINGS, settingsSchema } from "@rylow/protocol";
import {
  deleteSettingsKey,
  projectSettingsPath,
  readSettingsFile,
  type SettingsWriteResult,
  updateSettingsFile,
  userSettingsPath,
} from "../../runtime/settings-io.js";
import {
  allOptions,
  displayValue,
  getPath,
  optionsOf,
  patchFor,
  SECTIONS,
  type SectionId,
  type SettingOption,
  type SettingsEnv,
  type SettingsHost,
  setPath,
} from "./registry.js";

export type SettingsScope = "user" | "project";

/** Who asks for the change: the person (the /settings view) or the model (update_settings). */
export type ChangeSource = "user" | "model";

export interface ChangeRequest {
  key: string;
  value: unknown;
}

export interface PlannedChange {
  option: SettingOption;
  key: string;
  /** The value that will be stored. */
  value: unknown;
  /** Row text: "Theme: dark → light". */
  from: string;
  to: string;
}

export type Planned = { ok: true; changes: PlannedChange[] } | { ok: false; error: string };

export interface ApplyResult {
  ok: boolean;
  /** One short line for the person (or for the model). */
  message: string;
  applied: PlannedChange[];
  /** Files written. */
  files: string[];
}

/** Keys the model may never change, whatever the option list says. */
const SECRET_KEY = /(^|\.)(keys?|credentials?|secrets?|tokens?|passwords?|apiKey\w*)(\.|$)/i;
const AI_NEVER = new Set(["permissions.allowYolo"]);

/** Why the model may not change this key, or undefined when it may. */
export function modelDenial(key: string, option: SettingOption | undefined): string | undefined {
  if (SECRET_KEY.test(key) || key.startsWith("keys")) {
    return "Keys and secrets can only be changed by you, in /settings > Keys.";
  }
  if (AI_NEVER.has(key) || key.startsWith("permissions.")) {
    return "Permissions can only be changed by you, in /settings > Permissions.";
  }
  if (key.startsWith("sandbox.") || key.startsWith("providers.")) {
    return "Only you can change this, in /settings.";
  }
  if (!option) return `Unknown setting '${key}'.`;
  if (option.ai !== true) return `'${key}' is not something Rylow changes for you. Use /settings.`;
  return undefined;
}

/** The text a number, text or color option shows for editing. */
function coerce(
  option: SettingOption,
  raw: unknown,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const bad = (what: string) => ({ ok: false as const, error: `${option.label}: ${what}` });
  switch (option.kind) {
    case "bool": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const t = String(raw).trim().toLowerCase();
      if (["true", "on", "yes", "1"].includes(t)) return { ok: true, value: true };
      if (["false", "off", "no", "0"].includes(t)) return { ok: true, value: false };
      return bad("use on or off.");
    }
    case "number": {
      let v: unknown = raw;
      if (typeof raw === "string")
        v = option.parse ? option.parse(raw) : raw.trim() === "" ? undefined : Number(raw);
      if (v === null) return { ok: true, value: null };
      if (typeof v !== "number" || !Number.isFinite(v)) return bad("enter a number.");
      if (option.integer && !Number.isInteger(v)) return bad("enter a whole number.");
      if (option.min !== undefined && v < option.min)
        return bad(`must be at least ${shown(option, option.min)}.`);
      if (option.max !== undefined && v > option.max)
        return bad(`must be at most ${shown(option, option.max)}.`);
      return { ok: true, value: v };
    }
    case "color": {
      if (raw === null || raw === "") return { ok: true, value: null };
      if (typeof raw !== "string") return bad("use #RGB or #RRGGBB.");
      return { ok: true, value: raw.trim() };
    }
    case "enum":
      return { ok: true, value: raw };
    case "text":
      // A list option (custom words): the option turns the typed text into the stored list.
      if (option.parse && Array.isArray(raw)) return { ok: true, value: raw };
      if (option.parse && typeof raw === "string") return { ok: true, value: option.parse(raw) };
      if (typeof raw !== "string") return bad("enter text.");
      return { ok: true, value: raw.trim() === "" ? undefined : raw.trim() };
    default:
      return bad("cannot be edited.");
  }
}

function shown(option: SettingOption, v: number): string {
  return option.format ? option.format(v, undefined as never) : String(v);
}

/**
 * Reads, validates, saves and applies settings changes. The /settings view and the
 * update_settings tool both go through here, so a value is checked the same way for both.
 */
export class SettingsService {
  constructor(
    readonly host: SettingsHost,
    private readonly io: {
      rylowHome: string;
      /** Test seam: where a change is written (default: the settings files). */
      write?:
        | ((file: string, patch: Record<string, unknown>) => Promise<SettingsWriteResult>)
        | undefined;
    },
  ) {}

  env(keyStatus: SettingsEnv["keyStatus"] = new Map()): SettingsEnv {
    return {
      settings: this.host.settings,
      state: this.host.state,
      workspaceRoot: this.host.workspaceRoot,
      userFile: userSettingsPath(this.io.rylowHome),
      projectFile: projectSettingsPath(this.host.workspaceRoot),
      keyStatus,
    };
  }

  fileFor(scope: SettingsScope): string {
    return scope === "project"
      ? projectSettingsPath(this.host.workspaceRoot)
      : userSettingsPath(this.io.rylowHome);
  }

  /** The option that stores `key`, searched in every section. */
  optionFor(key: string): SettingOption | undefined {
    return allOptions(this.env()).find((o) => o.key === key && o.kind !== "action");
  }

  /** Checks the requests and works out what would change. Nothing is written or applied. */
  plan(requests: ChangeRequest[], scope: SettingsScope, source: ChangeSource): Planned {
    if (requests.length === 0) return { ok: false, error: "Nothing to change." };
    const env = this.env();
    const changes: PlannedChange[] = [];
    const seen = new Set<string>();
    for (const req of requests) {
      const option = this.optionFor(req.key);
      if (source === "model") {
        const denied = modelDenial(req.key, option);
        if (denied) return { ok: false, error: denied };
      }
      if (!option?.key) return { ok: false, error: `Unknown setting '${req.key}'.` };
      if (option.disabled) return { ok: false, error: `${option.label}: ${option.disabled}` };
      if (seen.has(option.key)) return { ok: false, error: `'${option.key}' is listed twice.` };
      seen.add(option.key);
      if (scope === "project" && (option.userOnly || isScopeForbidden(option.key, "project"))) {
        return {
          ok: false,
          error: `${option.label} can only be set for all folders, not for this folder.`,
        };
      }

      const got = coerce(option, req.value);
      if (!got.ok) return got;
      let value = got.value;
      if (option.kind === "enum") {
        const list =
          typeof option.choices === "function" ? option.choices(env) : (option.choices ?? []);
        const hit = list.find((c) => c.value === value || String(c.value) === String(value));
        if (!hit) {
          return {
            ok: false,
            error: `${option.label}: choose ${list.map((c) => c.label).join(", ") || "another model"}.`,
          };
        }
        value = hit.value;
      }

      // The protocol schema has the last word on the value.
      const parsed = settingsSchema.safeParse(patchFor(option.key, value));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return { ok: false, error: `${option.label}: ${issue?.message ?? "not a valid value"}` };
      }
      const refused = option.check?.(this.host, value);
      if (refused) return { ok: false, error: refused };

      changes.push({
        option,
        key: option.key,
        value,
        from: this.show(option, env),
        to: this.show(option, env, value),
      });
    }
    return { ok: true, changes };
  }

  /** Text of the option's value now, or of `value` when given. */
  show(option: SettingOption, env: SettingsEnv, ...given: [value?: unknown]): string {
    if (given.length === 0) return displayValue(option, env);
    const value = given[0];
    // Options that read live app state (theme, mode, effort) show the new value directly.
    const forced: SettingOption = { ...option, read: () => value, value: undefined };
    return displayValue(forced, env);
  }

  /**
   * Saves the changes in the file of `scope`, then applies them to the running app. The app
   * changes first, so a failing disk does not leave the person looking at the old value.
   */
  async apply(
    requests: ChangeRequest[],
    scope: SettingsScope,
    source: ChangeSource,
  ): Promise<ApplyResult> {
    const planned = this.plan(requests, scope, source);
    if (!planned.ok) return { ok: false, message: planned.error, applied: [], files: [] };
    return this.commit(planned.changes, scope);
  }

  async commit(changes: PlannedChange[], scope: SettingsScope): Promise<ApplyResult> {
    const before = changes.map((c) => getPath(this.host.settings, c.key));
    for (const [i, c] of changes.entries()) {
      setPath(this.host.settings, c.key, c.value);
      try {
        await c.option.live?.(this.host, c.value);
      } catch (err) {
        // Nothing is saved, so the running app goes back to what the files say.
        for (let j = i; j >= 0; j--) {
          const done = changes[j] as PlannedChange;
          setPath(this.host.settings, done.key, before[j]);
          try {
            await done.option.live?.(this.host, before[j]);
          } catch {
            // The hook that just failed (or its twin) may fail again; the value is restored anyway.
          }
        }
        return {
          ok: false,
          message: `${c.option.label}: ${(err as Error).message}`,
          applied: [],
          files: [],
        };
      }
    }
    const patch: Record<string, unknown> = {};
    for (const c of changes) if (c.value !== undefined) setPath(patch, c.key, c.value);
    const file = this.fileFor(scope);
    const write = this.io.write ?? updateSettingsFile;
    // An emptied text setting is removed from the file instead of being written as nothing.
    for (const c of changes) {
      if (c.value === undefined) await deleteSettingsKey(file, c.key.split("."));
    }
    const saved = await write(file, patch);
    if (!saved.ok) {
      return {
        ok: false,
        message: `Applied, but could not save to ${saved.path}: ${saved.error}`,
        applied: changes,
        files: [],
      };
    }
    const note = await this.overrideNote(changes, scope);
    const restart = changes.some((c) => c.option.restart && !c.option.live);
    const first = changes[0];
    const head =
      changes.length === 1 && first
        ? `${first.option.label}: ${first.to}`
        : `${changes.length} settings changed`;
    return {
      ok: true,
      message: `${head}${restart ? ". Applies next start" : ""}${note}`,
      applied: changes,
      files: [saved.path],
    };
  }

  /** A folder file may hide a user-level change; say so in a few words. */
  private async overrideNote(changes: PlannedChange[], scope: SettingsScope): Promise<string> {
    if (scope !== "user") return "";
    try {
      const project = await readSettingsFile(projectSettingsPath(this.host.workspaceRoot));
      const hit = changes.find((c) => getPath(project, c.key) !== undefined);
      return hit ? `. This folder has its own ${hit.option.label.toLowerCase()}` : "";
    } catch {
      return "";
    }
  }

  /** Puts every resettable option of a section back to its default, in the file of `scope`. */
  async reset(section: SectionId, scope: SettingsScope): Promise<ApplyResult> {
    const env = this.env();
    const targets = optionsOf(section, env).filter(
      (o) => o.key && o.resettable !== false && o.kind !== "action" && o.kind !== "info",
    );
    const file = this.fileFor(scope);
    const done: PlannedChange[] = [];
    // Resetting the folder file falls back to the user file, then to the defaults.
    const user =
      scope === "project" ? await readSettingsFile(this.fileFor("user")).catch(() => ({})) : {};
    for (const o of targets) {
      const key = o.key as string;
      if (scope === "project" && (o.userOnly || isScopeForbidden(key, "project"))) continue;
      const value = getPath(user, key) ?? getPath(DEFAULT_SETTINGS, key);
      setPath(this.host.settings, key, value);
      try {
        await o.live?.(this.host, value);
      } catch {
        // A hook that cannot run for a default (no model for effort): the file is still reset.
      }
      const removed = await deleteSettingsKey(file, key.split("."));
      if (!removed.ok) {
        return {
          ok: false,
          message: `Could not save to ${removed.path}: ${removed.error}`,
          applied: done,
          files: [],
        };
      }
      done.push({ option: o, key, value, from: "", to: this.show(o, env, value) });
    }
    const name = SECTIONS.find((s) => s.id === section)?.label ?? section;
    return { ok: true, message: `${name} is back to its defaults`, applied: done, files: [file] };
  }

  /** "Theme: dark → light" rows for a card or a message. */
  describe(changes: PlannedChange[]): string[] {
    return changes.map((c) => `${c.option.label}: ${c.from} → ${c.to}`);
  }

  /** Path of the folder settings file relative to the folder, for messages. */
  relativeProjectFile(): string {
    return path.join(".rylow", "settings.json");
  }
}
