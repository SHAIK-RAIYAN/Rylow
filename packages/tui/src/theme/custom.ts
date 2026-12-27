import fs from "node:fs";
import path from "node:path";
import { type UiColors, userThemeFileSchema } from "@rylow/protocol";
import { resolveColorRgb } from "./palette.js";
import { getBuiltInTheme, getTheme } from "./themes/index.js";
import { isTokenName, type Theme, type TokenName, type TokenStyle } from "./tokens.js";

/** A theme can extend at most this many others. */
export const MAX_THEME_EXTENDS_DEPTH = 5;

export interface UserThemeLoad {
  themes: Theme[];
  /** Files that were skipped, one human sentence each. */
  warnings: string[];
}

/**
 * Reads `<rylowHome>/themes/*.json`. Every file is validated; an invalid one
 * is skipped with a warning and never stops startup.
 */
export function loadUserThemes(rylowHome: string): UserThemeLoad {
  const dir = path.join(rylowHome, "themes");
  const out: UserThemeLoad = { themes: [], warnings: [] };
  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith(".json"))
      .sort();
  } catch {
    return out;
  }
  const seen = new Set<string>();
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    } catch (err) {
      out.warnings.push(
        `Theme file ${file} skipped: not valid JSON (${err instanceof Error ? err.message : String(err)}).`,
      );
      continue;
    }
    const parsed = userThemeFileSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const at = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
      out.warnings.push(`Theme file ${file} skipped: ${issue?.message ?? "invalid"}${at}.`);
      continue;
    }
    const spec = parsed.data;
    const key = spec.name.toLowerCase();
    if (seen.has(key)) {
      out.warnings.push(`Theme file ${file} skipped: the name "${spec.name}" is already used.`);
      continue;
    }
    const tokens: Partial<Record<TokenName, TokenStyle>> = {};
    // Palette names this theme can use: its own, plus a built-in parent's. A
    // custom parent is only known later, so its names are not checked here.
    const parent = spec.extends ? getBuiltInTheme(spec.extends) : undefined;
    const checkRefs = !spec.extends || parent !== undefined;
    const known = { ...(parent?.palette ?? {}), ...(spec.palette ?? {}) };
    const badColor = (value: string | undefined | null): boolean => {
      if (!value || value === "none" || value === "default") return false;
      if (value.startsWith("$") && !checkRefs && !(value.slice(1) in known)) return false;
      return resolveColorRgb(value, known) === null;
    };
    for (const [pname, pvalue] of Object.entries(spec.palette ?? {})) {
      if (badColor(pvalue)) {
        out.warnings.push(
          `Theme ${spec.name}: palette color "${pname}" is "${pvalue}", which is not a color (use #RRGGBB, #RGB or an ANSI color name); ignored.`,
        );
      }
    }
    for (const [name, style] of Object.entries(spec.tokens ?? {})) {
      if (!isTokenName(name)) {
        out.warnings.push(`Theme ${spec.name}: unknown token "${name}" ignored.`);
        continue;
      }
      for (const side of ["fg", "bg"] as const) {
        const value = style[side];
        if (badColor(value)) {
          out.warnings.push(
            `Theme ${spec.name}: token "${name}" ${side} "${value}" is not a color (use #RRGGBB, a $palette name or an ANSI color name); no color is drawn.`,
          );
        }
      }
      tokens[name] = style;
    }
    seen.add(key);
    out.themes.push({
      name: spec.name,
      displayName: spec.name,
      version: 1,
      appearance: spec.appearance ?? "dark",
      palette: spec.palette ?? {},
      tokens,
      extends: spec.extends ?? null,
    });
  }
  return out;
}

export type ThemeLookup = (name: string) => Theme | undefined;

/** Custom themes first (they may shadow a built-in name), then built-in ones. */
export function makeThemeLookup(custom: readonly Theme[] = []): ThemeLookup {
  const byName = new Map(custom.map((t) => [t.name.toLowerCase(), t]));
  return (name) => byName.get(name.toLowerCase().trim()) ?? getBuiltInTheme(name);
}

/**
 * Flattens `extends` into one theme: the root first, then each child's
 * palette, tokens and ansi16 on top. A cycle, a chain deeper than
 * MAX_THEME_EXTENDS_DEPTH, or a missing parent throws.
 */
export function resolveThemeChain(theme: Theme, lookup: ThemeLookup): Theme {
  const chain: Theme[] = [];
  const visited = new Set<string>();
  let current: Theme | undefined = theme;
  while (current) {
    const key = current.name.toLowerCase();
    if (visited.has(key)) {
      throw new Error(`Theme "${theme.name}" has an extends cycle through "${current.name}".`);
    }
    visited.add(key);
    chain.push(current);
    if (chain.length > MAX_THEME_EXTENDS_DEPTH + 1) {
      throw new Error(
        `Theme "${theme.name}" extends more than ${MAX_THEME_EXTENDS_DEPTH} levels deep.`,
      );
    }
    if (!current.extends) break;
    const parent: Theme | undefined = lookup(current.extends);
    if (!parent) {
      throw new Error(`Theme "${current.name}" extends unknown theme "${current.extends}".`);
    }
    current = parent;
  }
  const root = chain[chain.length - 1] as Theme;
  const merged: Theme = {
    ...root,
    name: theme.name,
    displayName: theme.displayName,
    appearance: theme.appearance,
    palette: { ...root.palette },
    tokens: { ...root.tokens },
    ansi16: root.ansi16 ? { ...root.ansi16 } : undefined,
    ansi256: root.ansi256 ? { ...root.ansi256 } : undefined,
    extends: null,
  };
  for (let i = chain.length - 2; i >= 0; i--) {
    const t = chain[i] as Theme;
    Object.assign(merged.palette, t.palette);
    Object.assign(merged.tokens, t.tokens);
    if (merged.ansi16) {
      // A token the child restyles must also reach 16-color terminals.
      for (const name of Object.keys(t.tokens)) delete merged.ansi16[name as TokenName];
    }
    if (merged.ansi256) {
      for (const name of Object.keys(t.tokens)) delete merged.ansi256[name as TokenName];
    }
    if (t.ansi16) merged.ansi16 = { ...(merged.ansi16 ?? {}), ...t.ansi16 };
    if (t.ansi256) merged.ansi256 = { ...(merged.ansi256 ?? {}), ...t.ansi256 };
  }
  return merged;
}

/** Light and dark twins used when a theme says appearance "auto". */
const AUTO_PAIRS: Record<string, { dark: string; light: string }> = {
  auto: { dark: "rylow-dark", light: "rylow-light" },
  "rylow-dark": { dark: "rylow-dark", light: "rylow-light" },
  "rylow-light": { dark: "rylow-dark", light: "rylow-light" },
  "solarized-dark": { dark: "solarized-dark", light: "solarized-light" },
  "solarized-light": { dark: "solarized-dark", light: "solarized-light" },
};

/** The twin pair of a theme name; aliases such as "dark" and "light" resolve to their canonical name first. */
function autoPairFor(name: string): { dark: string; light: string } | undefined {
  const key = name.toLowerCase().trim();
  return AUTO_PAIRS[key] ?? AUTO_PAIRS[getBuiltInTheme(key)?.name ?? ""];
}

export type Appearance = "dark" | "light";

/** Light or dark from an RGB background, by perceived luminance. */
export function appearanceFromBackground(
  bg: { r: number; g: number; b: number } | undefined,
): Appearance {
  if (!bg) return "dark";
  const lum = 0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b;
  return lum > 140 ? "light" : "dark";
}

/** Which `ui.colors` key changes which tokens. */
const COLOR_TARGETS: Record<keyof UiColors, { fg?: TokenName[]; bg?: TokenName[] }> = {
  accent: {
    fg: ["accent", "prompt.symbol", "border.focus", "role.user", "spinner", "tool.running"],
  },
  text: { fg: ["text", "prompt.text"] },
  subtle: { fg: ["text.muted", "text.subtle", "prompt.placeholder", "status.text"] },
  border: { fg: ["border", "border.default"] },
  background: { bg: ["bg.panel", "status.bg", "md.codeBlock.bg"] },
  success: { fg: ["success", "tool.success", "diff.add", "status.segment.ctx.ok"] },
  warning: { fg: ["warning", "tool.approval", "status.segment.ctx.warn"] },
  error: { fg: ["error", "tool.error", "diff.del", "status.segment.ctx.crit"] },
};

/**
 * Applies `ui.colors` on top of a theme. Only the named color changes; bold,
 * italic and the like stay. The background color is used for panels only
 * (status line, code blocks); the terminal's own background is never repainted.
 */
export function applyColorOverrides(theme: Theme, colors: UiColors | undefined): Theme {
  if (!colors) return theme;
  const tokens = { ...theme.tokens };
  const ansi16 = theme.ansi16 ? { ...theme.ansi16 } : undefined;
  const ansi256 = theme.ansi256 ? { ...theme.ansi256 } : undefined;
  let changed = false;
  for (const [key, value] of Object.entries(colors) as [
    keyof UiColors,
    string | null | undefined,
  ][]) {
    if (!value) continue;
    const target = COLOR_TARGETS[key];
    if (!target) continue;
    for (const name of target.fg ?? []) {
      tokens[name] = { ...(tokens[name] ?? {}), fg: value };
      if (ansi16) delete ansi16[name];
      if (ansi256) delete ansi256[name];
      changed = true;
    }
    for (const name of target.bg ?? []) {
      tokens[name] = { ...(tokens[name] ?? {}), bg: value };
      if (ansi16) delete ansi16[name];
      if (ansi256) delete ansi256[name];
      changed = true;
    }
  }
  return changed ? { ...theme, tokens, ansi16, ansi256 } : theme;
}

export interface BuildThemeOptions {
  /** Custom themes from `loadUserThemes`. */
  custom?: readonly Theme[] | undefined;
  colors?: UiColors | undefined;
  /** Terminal background (OSC 11 or COLORFGBG), used when a theme is "auto". */
  background?: { r: number; g: number; b: number } | undefined;
}

export interface BuiltTheme {
  theme: Theme;
  /** Set when the requested theme could not be used and a fallback was taken. */
  warning?: string | undefined;
}

/** True when the theme name (or a custom theme of that name) wants the terminal background. */
export function themeNeedsBackground(
  name: string | undefined,
  custom: readonly Theme[] = [],
): boolean {
  // No theme named means the default, which is "auto".
  const wanted = (name ?? "").trim().toLowerCase() || "auto";
  if (wanted === "auto") return true;
  return custom.some((t) => t.name.toLowerCase() === wanted && t.appearance === "auto");
}

/**
 * The one place a theme name becomes a Theme: looks the name up (custom, then
 * built in), flattens `extends`, resolves "auto" against the terminal
 * background, then applies `ui.colors`.
 */
export function buildTheme(name: string | undefined, opts: BuildThemeOptions = {}): BuiltTheme {
  const lookup = makeThemeLookup(opts.custom);
  const wanted = (name ?? "auto").trim() || "auto";
  const appearance = appearanceFromBackground(opts.background);
  let warning: string | undefined;

  if (wanted.toLowerCase() === "auto") {
    const twin = AUTO_PAIRS.auto?.[appearance] ?? "rylow-dark";
    return { theme: applyColorOverrides(getTheme(twin), opts.colors) };
  }

  let base = lookup(wanted);
  if (!base) {
    warning = `Unknown theme "${wanted}"; using rylow-dark.`;
    base = getTheme("rylow-dark");
  }

  // appearance "auto" on a custom theme: swap its parent for the light/dark twin.
  if (base.appearance === "auto" && base.extends) {
    const pair = autoPairFor(base.extends);
    if (pair) base = { ...base, extends: pair[appearance] };
  }

  let flat: Theme;
  try {
    flat = resolveThemeChain(base, lookup);
  } catch (err) {
    warning = `${err instanceof Error ? err.message : String(err)} Using rylow-dark.`;
    flat = getTheme("rylow-dark");
  }
  return { theme: applyColorOverrides(flat, opts.colors), warning };
}
