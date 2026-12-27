/**
 * The declarative list of settings the /settings view shows and the update_settings tool may
 * change. One entry per option; the view, the validation, the live apply and the tool all read
 * this list, so a new setting (voice, for example) is added here and nowhere else:
 *
 *   registerOption({
 *     id: "voice.engine",            // unique; for stored settings use the settings key
 *     section: "voice",
 *     label: "Engine",
 *     hint: "Where speech is turned into text.",
 *     kind: "enum",
 *     key: "voice.engine",           // dotted key in settings.json (omit for actions)
 *     choices: [{ value: "local", label: "Local" }, { value: "cloud", label: "Cloud" }],
 *     ai: false,                     // may the model change it with update_settings? (default false)
 *   });
 *
 * Rows that depend on runtime data (the list of providers) come from registerDynamic().
 */
import type { Settings } from "@rylow/protocol";
import { type ThemeSwatch, themePickerEntries } from "@rylow/tui";
import type { InteractiveState } from "../types.js";

export type SectionId =
  | "model"
  | "voice"
  | "look"
  | "permissions"
  | "keys"
  | "context"
  | "advanced";

export interface SettingsSection {
  id: SectionId;
  label: string;
  /** One short line under the title of the section. */
  hint: string;
}

export const SECTIONS: SettingsSection[] = [
  { id: "model", label: "Model", hint: "Which model answers and how hard it thinks." },
  { id: "voice", label: "Voice", hint: "Speak instead of typing." },
  { id: "look", label: "Look", hint: "Colors, mouse and screen." },
  { id: "permissions", label: "Permissions", hint: "What Rylow may do without asking." },
  { id: "keys", label: "Keys", hint: "API keys for providers." },
  { id: "context", label: "Context", hint: "Memory, limits and checks." },
  { id: "advanced", label: "Advanced", hint: "Files and resets." },
];

export interface Choice {
  value: string | number | boolean;
  label: string;
  hint?: string | undefined;
  /** A heading the list shows above the first item of each group (Dark, Light). */
  group?: string | undefined;
  /** Color dots drawn after the label (themes). */
  swatch?: ThemeSwatch | undefined;
}

export type OptionKind =
  | "bool"
  | "enum"
  | "number"
  | "text"
  | "color"
  /** Runs something (open a picker, connect a key, open a file). */
  | "action"
  /** Shows a value, and a read-only list on Enter. */
  | "info";

/** Everything an option may read about the running app. */
export interface SettingsEnv {
  settings: Settings;
  state: InteractiveState;
  workspaceRoot: string;
  /** Path of the user and folder settings files. */
  userFile: string;
  projectFile: string;
  /** Provider key status by provider id, filled by the view (async lookups). */
  keyStatus: ReadonlyMap<string, KeyState>;
}

export type KeyState = "connected" | "env" | "not set";

/** What a live hook can reach to make a change take effect without a restart. */
export interface SettingsHost {
  settings: Settings;
  state: InteractiveState;
  workspaceRoot: string;
}

export interface SettingOption {
  /** Unique. For an option stored in settings.json this is the settings key. */
  id: string;
  section: SectionId;
  label: string;
  /** One short line, shown while the row is selected. */
  hint: string;
  kind: OptionKind;
  /** Dotted settings key (ui.theme). Absent for actions. */
  key?: string | undefined;
  choices?: Choice[] | ((env: SettingsEnv) => Choice[]) | undefined;
  /** Numbers: allowed range, whole numbers only. */
  min?: number | undefined;
  max?: number | undefined;
  integer?: boolean | undefined;
  /** Text typed by the person to the stored value (percent to a fraction, "" to null...). */
  parse?: ((text: string) => unknown) | undefined;
  /** The stored value to the text shown in the row and offered for editing. */
  format?: ((value: unknown, env: SettingsEnv) => string) | undefined;
  /** What the value is read from (default: the settings key in env.settings). */
  read?: ((env: SettingsEnv) => unknown) | undefined;
  /** Placeholder of the input box. */
  placeholder?: string | undefined;
  /** Makes the change take effect at once. Without one the change waits for the next start. */
  live?: ((host: SettingsHost, value: unknown) => void | Promise<void>) | undefined;
  /** Refuses a value the schema accepts but the running app cannot use. Returns one short line. */
  check?: ((host: SettingsHost, value: unknown) => string | undefined) | undefined;
  /** Shown instead of the hint when the change needs a restart. */
  restart?: boolean | undefined;
  /** An extra warning line under the list while selected. */
  warn?: string | undefined;
  /** Only the person may change it (never in the folder file, never by the model). */
  userOnly?: boolean | undefined;
  /** The model may change it through update_settings. Default false. */
  ai?: boolean | undefined;
  /** The theme moves as the choice list moves (preview), and goes back on Esc. */
  preview?: boolean | undefined;
  /** Greyed out with this reason; Enter says why. */
  disabled?: string | undefined;
  /** The row is hidden when this returns false. */
  show?: ((env: SettingsEnv) => boolean) | undefined;
  /** Option shown value override for actions and info rows. */
  value?: ((env: SettingsEnv) => string) | undefined;
  /** Rows of the read-only list of an info row. */
  detail?: ((env: SettingsEnv) => string[]) | undefined;
  /** Name of what Enter runs on an action row (handled by the view). */
  action?: string | undefined;
  /** Included when the section is reset to defaults (default true for options with a key). */
  resettable?: boolean | undefined;
  /** Extra words the "/" filter also matches. */
  keywords?: string | undefined;
}

const options: SettingOption[] = [];
const dynamics: { section: SectionId; make: (env: SettingsEnv) => SettingOption[] }[] = [];

/** Adds an option (or replaces the one with the same id). */
export function registerOption(option: SettingOption): void {
  const at = options.findIndex((o) => o.id === option.id);
  if (at >= 0) options[at] = option;
  else options.push(option);
}

/** Removes an option (tests, and features that switch off at run time). */
export function unregisterOption(id: string): void {
  const at = options.findIndex((o) => o.id === id);
  if (at >= 0) options.splice(at, 1);
}

/** Adds rows that depend on runtime data; `make` runs every time the list is drawn. */
export function registerDynamic(
  section: SectionId,
  make: (env: SettingsEnv) => SettingOption[],
): void {
  dynamics.push({ section, make });
}

/** The options of one section, in order, with the hidden ones left out. */
export function optionsOf(section: SectionId, env: SettingsEnv): SettingOption[] {
  const fixed = options.filter((o) => o.section === section);
  const extra = dynamics.filter((d) => d.section === section).flatMap((d) => d.make(env));
  return [...fixed, ...extra].filter((o) => !o.show || o.show(env));
}

/** Every visible option of every section. */
export function allOptions(env: SettingsEnv): SettingOption[] {
  return SECTIONS.flatMap((s) => optionsOf(s.id, env));
}

/** The option stored under a settings key (static options only). */
export function optionForKey(key: string): SettingOption | undefined {
  return options.find((o) => o.key === key);
}

// ---------------------------------------------------------------------------------------------
// Helpers shared by the entries below and by the service.

export function getPath(root: unknown, key: string): unknown {
  let node: unknown = root;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** Sets a dotted key in a plain object, creating the objects on the way. */
export function setPath(root: object, key: string, value: unknown): void {
  const parts = key.split(".");
  let node = root as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (typeof next !== "object" || next === null) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (last !== undefined) node[last] = value;
}

/** {a:{b:value}} for "a.b". */
export function patchFor(key: string, value: unknown): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  setPath(patch, key, value);
  return patch;
}

const yesNo = (v: unknown): string => (v === true ? "On" : "Off");

/** Value text shown at the right of a row. */
export function displayValue(option: SettingOption, env: SettingsEnv): string {
  if (option.value) return option.value(env);
  const raw = option.read ? option.read(env) : option.key ? getPath(env.settings, option.key) : "";
  if (option.format) return option.format(raw, env);
  switch (option.kind) {
    case "bool":
      return yesNo(raw);
    case "enum": {
      const list = typeof option.choices === "function" ? option.choices(env) : option.choices;
      return list?.find((c) => c.value === raw)?.label ?? String(raw ?? "");
    }
    case "number":
      return raw === null || raw === undefined ? "none" : String(raw);
    case "color":
      return typeof raw === "string" && raw ? raw : "theme";
    default:
      return raw === undefined || raw === null || raw === "" ? "none" : String(raw);
  }
}

/** Theme names the picker offers: the built-in ones, then the person's own. */
export const BUILTIN_THEMES: Choice[] = themePickerEntries().map((e) => ({
  value: e.id,
  label: e.label,
  hint: e.description,
  group: e.group,
  swatch: e.swatch,
}));

function themeChoices(env: SettingsEnv): Choice[] {
  const custom = (env.state.customThemeNames ?? []).map((name) => ({
    value: name,
    label: name,
    hint: "Your own theme",
    group: "Custom",
  }));
  return [...BUILTIN_THEMES, ...custom];
}

const percent = (v: unknown): string =>
  typeof v === "number" ? `${Math.round(v * 100)}%` : String(v ?? "");

function parsePercent(text: string): unknown {
  const n = Number(text.trim().replace(/%$/, ""));
  return Number.isFinite(n) ? n / 100 : text;
}

function modeChoices(env: SettingsEnv): Choice[] {
  const all: Choice[] = [
    { value: "plan", label: "plan", hint: "Read and plan only. No edits, no commands." },
    { value: "ask", label: "ask", hint: "Ask before every edit and command." },
    { value: "auto-edit", label: "auto-edit", hint: "Edit files freely. Ask before commands." },
    { value: "auto", label: "auto", hint: "Run safe actions. Ask before risky ones." },
    { value: "yolo", label: "yolo", hint: "Never ask. Use with care." },
  ];
  return env.settings.permissions.allowYolo ? all : all.filter((c) => c.value !== "yolo");
}

function ruleLines(env: SettingsEnv): string[] {
  const rules = env.settings.permissions.rules ?? [];
  const lines = rules.map((r) => {
    const target = r.pattern ?? r.path ?? r.domain ?? "";
    return `${r.effect.padEnd(5)} ${r.tool}${target ? ` ${target}` : ""}${r.scope ? `  (${r.scope})` : ""}`;
  });
  if (lines.length === 0) lines.push("No rules.");
  lines.push("", `Edit them in ${env.userFile}`);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// The settings Rylow has today.

const BUILT: SettingOption[] = [
  // Model
  {
    id: "model.main",
    section: "model",
    label: "Model",
    hint: "Open the model list.",
    kind: "action",
    key: "model.main",
    action: "model",
    value: (env) => env.state.model || "not set",
    resettable: false,
    keywords: "provider llm",
  },
  {
    id: "model.effort",
    section: "model",
    label: "Effort",
    hint: "How hard the model thinks. Higher is slower.",
    kind: "enum",
    key: "model.effort",
    choices: (env) => effortChoices(env),
    read: (env) => env.state.status.effort,
    format: (v) => (typeof v === "string" && v ? v : "model default"),
    live: (host, v) => {
      host.state.status.effort = typeof v === "string" ? v : undefined;
    },
    check: (host, v) =>
      effortLevels(host.state.model).includes(String(v))
        ? undefined
        : `${host.state.model || "This model"} does not take effort ${String(v)}.`,
    ai: true,
    keywords: "reasoning thinking",
  },
  {
    id: "model.summarize",
    section: "model",
    label: "Summary model",
    hint: "Model that shortens long chats. Empty uses the main model.",
    kind: "text",
    key: "model.summarize",
    restart: true,
    placeholder: "provider/model",
    keywords: "compact",
  },

  // Voice: filled in by the voice lane; this row keeps the section from being empty.
  {
    id: "voice.soon",
    section: "voice",
    label: "Voice input",
    hint: "Speech to text is coming. Words will appear in the prompt as you speak.",
    kind: "info",
    value: () => "Off (coming soon)",
    disabled: "Coming soon.",
    resettable: false,
    keywords: "speech microphone dictation",
  },

  // Look
  {
    id: "ui.theme",
    section: "look",
    label: "Theme",
    hint: "Colors of the whole app. Moves as you look.",
    kind: "enum",
    key: "ui.theme",
    choices: themeChoices,
    preview: true,
    read: (env) => env.state.theme ?? env.settings.ui.theme,
    live: (host, v) => {
      host.state.theme = String(v);
      host.state.setTheme?.(String(v));
    },
    ai: true,
    keywords: "colors dark light oled",
  },
  {
    id: "ui.paintBackground",
    section: "look",
    label: "Theme background",
    hint: "Fill the screen with the theme's background. Auto: when you pick a theme by name.",
    kind: "enum",
    key: "ui.paintBackground",
    choices: [
      { value: "auto", label: "auto", hint: "Paint it when a theme is picked (not for auto)" },
      { value: "on", label: "on", hint: "Always paint it" },
      { value: "off", label: "off", hint: "Keep your terminal's own background" },
    ],
    live: (host) => host.state.applyLook?.(),
    ai: true,
    keywords: "background paint fill colors terminal",
  },
  {
    id: "ui.banner",
    section: "look",
    label: "Startup banner",
    hint: "The big RYLOW wordmark at the top, or one small line.",
    kind: "enum",
    key: "ui.banner",
    choices: [
      { value: "big", label: "big", hint: "Large RYLOW lettering in the theme gradient" },
      { value: "compact", label: "compact", hint: "One line" },
    ],
    live: (host) => host.state.applyLook?.(),
    ai: true,
    keywords: "logo wordmark header title",
  },
  {
    id: "ui.reducedMotion",
    section: "look",
    label: "Reduce motion",
    hint: "Still spinners and no fades. Applies next start.",
    kind: "bool",
    key: "ui.reducedMotion",
    restart: true,
    ai: true,
    keywords: "animation",
  },
  {
    id: "ui.mouse",
    section: "look",
    label: "Mouse wheel",
    hint: "Scroll the chat with the wheel. Off leaves selection to the terminal. Applies next start.",
    kind: "bool",
    key: "ui.mouse",
    restart: true,
    ai: true,
    keywords: "capture scroll select",
  },
  {
    id: "ui.screen",
    section: "look",
    label: "Screen mode",
    hint: "Full screen, or inline in your terminal history. Applies next start.",
    kind: "enum",
    key: "ui.screen",
    choices: [
      { value: "fullscreen", label: "fullscreen", hint: "Own screen, like an editor" },
      { value: "inline", label: "inline", hint: "Writes into your terminal history" },
    ],
    restart: true,
    ai: true,
    keywords: "alt screen alternate",
  },
  {
    id: "ui.ascii",
    section: "look",
    label: "Plain symbols",
    hint: "Draw boxes with + - | only. Applies next start.",
    kind: "bool",
    key: "ui.ascii",
    restart: true,
    ai: true,
    keywords: "ascii unicode",
  },
  {
    id: "ui.showReasoning",
    section: "look",
    label: "Show thinking",
    hint: "Model reasoning: one line, in full, or hidden.",
    kind: "enum",
    key: "ui.showReasoning",
    choices: [
      { value: "collapsed", label: "collapsed", hint: "One line" },
      { value: "full", label: "full", hint: "All of it" },
      { value: "hidden", label: "hidden", hint: "Nothing" },
    ],
    live: (host, v) => {
      host.state.showReasoning = v as "collapsed" | "full" | "hidden";
    },
    ai: true,
    keywords: "reasoning thoughts",
  },
  {
    id: "ui.colors.accent",
    section: "look",
    label: "Accent color",
    hint: "Your own accent as #RRGGBB. Empty uses the theme.",
    kind: "color",
    key: "ui.colors.accent",
    placeholder: "#ff8800",
    live: (host) => {
      host.state.setTheme?.(host.state.theme ?? host.settings.ui.theme);
    },
    ai: true,
    keywords: "colour highlight",
  },

  // Permissions
  {
    id: "permissions.mode",
    section: "permissions",
    label: "Approval mode",
    hint: "How much Rylow asks before it acts.",
    kind: "enum",
    key: "permissions.mode",
    choices: modeChoices,
    read: (env) => env.state.mode,
    live: async (host, v) => {
      host.state.mode = v as typeof host.state.mode;
      host.state.status.mode = v as typeof host.state.mode;
      await host.state.refreshPrompt?.();
    },
    check: (host, v) =>
      v === "yolo" && !host.settings.permissions.allowYolo
        ? "Turn on Allow yolo first."
        : undefined,
    keywords: "approval ask auto plan yolo",
  },
  {
    id: "permissions.allowYolo",
    section: "permissions",
    label: "Allow yolo mode",
    hint: "Lets you choose yolo, which runs everything without asking.",
    kind: "bool",
    key: "permissions.allowYolo",
    warn: "Yolo runs every action with no approval. Only turn this on for work you trust.",
    userOnly: true,
    live: async (host, v) => {
      host.state.allowYolo = v === true;
      if (v !== true && host.state.mode === "yolo") {
        host.state.mode = "ask";
        host.state.status.mode = "ask";
        await host.state.refreshPrompt?.();
      }
    },
    keywords: "dangerous approvals",
  },
  {
    id: "permissions.rules",
    section: "permissions",
    label: "Allow and deny rules",
    hint: "Read only here. Enter shows them and where to edit.",
    kind: "info",
    value: (env) => {
      const rules = env.settings.permissions.rules ?? [];
      const n = (e: string) => rules.filter((r) => r.effect === e).length;
      return rules.length === 0 ? "none" : `${n("allow")} allow · ${n("deny")} deny`;
    },
    detail: ruleLines,
    resettable: false,
    keywords: "policy",
  },
  {
    id: "sandbox.enabled",
    section: "permissions",
    label: "Sandbox",
    hint: "Run commands in an OS sandbox when one exists. Applies next start.",
    kind: "enum",
    key: "sandbox.enabled",
    choices: [
      { value: "auto", label: "auto", hint: "On where supported" },
      { value: "on", label: "on", hint: "Required; refuse commands if it cannot start" },
      { value: "off", label: "off", hint: "Never" },
    ],
    restart: true,
    userOnly: true,
    keywords: "isolation",
  },

  // Context
  {
    id: "context.compactAt",
    section: "context",
    label: "Shorten chat at",
    hint: "Summarize older turns when the context is this full (10 to 95).",
    kind: "number",
    key: "context.compactAt",
    min: 0.1,
    max: 0.95,
    parse: parsePercent,
    format: percent,
    placeholder: "80",
    ai: true,
    keywords: "compact compaction threshold",
  },
  {
    id: "context.repoMapInPrompt",
    section: "context",
    label: "Repo map",
    hint: "Give the model a map of your code at the start of each task.",
    kind: "bool",
    key: "context.repoMapInPrompt",
    ai: true,
    keywords: "repository symbols",
  },
  {
    id: "checks.verifyAfterEdit",
    section: "context",
    label: "Check after edits",
    hint: "Run tests and type checks after changes, then fix what breaks.",
    kind: "bool",
    key: "checks.verifyAfterEdit",
    ai: true,
    keywords: "verify tests",
  },
  {
    id: "loop.greetingFastPath",
    section: "context",
    label: "Quick hello",
    hint: "Answer a plain hi or thanks without calling the model.",
    kind: "bool",
    key: "loop.greetingFastPath",
    ai: true,
    keywords: "greeting hello fast",
  },
  {
    id: "loop.profile",
    section: "context",
    label: "Small model mode",
    hint: "Small models get fewer tools, a short prompt and one tool call per turn.",
    kind: "enum",
    key: "loop.profile",
    choices: [
      { value: "auto", label: "auto", hint: "Decide by model size" },
      { value: "small", label: "small", hint: "Always use the small-model setup" },
      { value: "full", label: "full", hint: "Never reduce tools or the prompt" },
    ],
    ai: true,
    keywords: "small local model tools prompt",
  },
  {
    id: "checks.maxFixAttempts",
    section: "context",
    label: "Fix attempts",
    hint: "How many times Rylow retries after a failed check (0 to 10).",
    kind: "number",
    key: "checks.maxFixAttempts",
    min: 0,
    max: 10,
    integer: true,
    placeholder: "3",
    ai: true,
  },
  {
    id: "budget.maxTurns",
    section: "context",
    label: "Max steps",
    hint: "Most model steps in one task.",
    kind: "number",
    key: "budget.maxTurns",
    min: 1,
    max: 10000,
    integer: true,
    placeholder: "200",
    ai: true,
    keywords: "turns limit",
  },
  {
    id: "budget.maxCostUsd",
    section: "context",
    label: "Cost limit",
    hint: "Stop a task at this many dollars. Empty means no limit.",
    kind: "number",
    key: "budget.maxCostUsd",
    min: 0.01,
    format: (v) => (typeof v === "number" ? `$${v}` : "none"),
    parse: (t) => (t.trim() === "" ? null : Number(t.trim().replace(/^\$/, ""))),
    placeholder: "5",
    userOnly: true,
    keywords: "budget money spend",
  },

  // Advanced
  {
    id: "files.user",
    section: "advanced",
    label: "User file",
    hint: "Applies everywhere. Enter opens it in your editor.",
    kind: "action",
    action: "edit-user-file",
    value: (env) => shorten(env.userFile),
  },
  {
    id: "files.project",
    section: "advanced",
    label: "Folder file",
    hint: "Applies in this folder only. Enter opens it in your editor.",
    kind: "action",
    action: "edit-project-file",
    value: () => ".rylow/settings.json",
  },
  {
    id: "update.checkOnStartup",
    section: "advanced",
    label: "Check for updates",
    hint: "Look for a new version when Rylow starts. Applies next start.",
    kind: "bool",
    key: "update.checkOnStartup",
    restart: true,
    userOnly: true,
  },
  {
    id: "advanced.reset",
    section: "advanced",
    label: "Reset a section",
    hint: "Put one section back to its defaults.",
    kind: "action",
    action: "reset",
    value: () => "",
  },
];
for (const o of BUILT) registerOption(o);

// Keys: one row per provider that takes a key.
registerDynamic("keys", (env) => providerKeyRows(env));

function providerKeyRows(env: SettingsEnv): SettingOption[] {
  return keyProviders().map((p) => ({
    id: `keys.${p.id}`,
    section: "keys" as const,
    label: p.label,
    hint: "Enter to connect, replace or remove the key. The key itself is never shown.",
    kind: "action" as const,
    action: `key:${p.id}`,
    value: () => env.keyStatus.get(p.id) ?? "not set",
    resettable: false,
    keywords: `${p.id} api key login connect`,
  }));
}

/** Providers listed under Keys; set by the app (needs the provider registry). */
let keyProviderList: () => { id: string; label: string }[] = () => [];
export function setKeyProviders(list: () => { id: string; label: string }[]): void {
  keyProviderList = list;
}
function keyProviders(): { id: string; label: string }[] {
  return keyProviderList();
}

// Effort levels of the model in use; set by the app (needs the model catalog).
let effortLevelsOf: (model: string) => string[] = () => [];
export function setEffortLevels(fn: (model: string) => string[]): void {
  effortLevelsOf = fn;
}
function effortLevels(model: string): string[] {
  return effortLevelsOf(model);
}
function effortChoices(env: SettingsEnv): Choice[] {
  return effortLevels(env.state.model).map((v) => ({ value: v, label: v }));
}

function shorten(file: string): string {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  return home && file.startsWith(home) ? `~${file.slice(home.length).replace(/\\/g, "/")}` : file;
}
