import type { TokenStyle } from "./tokens.js";

export interface RGB {
  r: number;
  g: number;
  b: number;
}

const ANSI16_COLORS: Record<string, { code: number; rgb: RGB }> = {
  black: { code: 30, rgb: { r: 0, g: 0, b: 0 } },
  red: { code: 31, rgb: { r: 205, g: 49, b: 49 } },
  green: { code: 32, rgb: { r: 13, g: 188, b: 121 } },
  yellow: { code: 33, rgb: { r: 229, g: 229, b: 16 } },
  blue: { code: 34, rgb: { r: 36, g: 114, b: 200 } },
  magenta: { code: 35, rgb: { r: 188, g: 63, b: 188 } },
  cyan: { code: 36, rgb: { r: 17, g: 168, b: 205 } },
  white: { code: 37, rgb: { r: 229, g: 229, b: 229 } },
  brightBlack: { code: 90, rgb: { r: 102, g: 102, b: 102 } },
  brightRed: { code: 91, rgb: { r: 241, g: 76, b: 76 } },
  brightGreen: { code: 92, rgb: { r: 35, g: 209, b: 139 } },
  brightYellow: { code: 93, rgb: { r: 245, g: 245, b: 67 } },
  brightBlue: { code: 94, rgb: { r: 59, g: 142, b: 234 } },
  brightMagenta: { code: 95, rgb: { r: 214, g: 112, b: 214 } },
  brightCyan: { code: 96, rgb: { r: 41, g: 184, b: 219 } },
  brightWhite: { code: 97, rgb: { r: 255, g: 255, b: 255 } },
};

/**
 * Parses hex color strings (#RRGGBB or #RGB) into RGB components.
 */
export function parseHex(hex: string): RGB | null {
  if (!hex?.startsWith("#")) return null;
  const clean = hex.slice(1).trim();
  // Only hex digits: parseInt reads "zz" as NaN and "1g" as 1, which would then
  // reach the terminal as a broken SGR ("38;2;NaN;NaN;NaN").
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean)) return null;
  if (clean.length === 3) {
    const c0 = clean.charAt(0);
    const c1 = clean.charAt(1);
    const c2 = clean.charAt(2);
    const r = Number.parseInt(c0 + c0, 16);
    const g = Number.parseInt(c1 + c1, 16);
    const b = Number.parseInt(c2 + c2, 16);
    return { r, g, b };
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return { r, g, b };
}

/**
 * Resolves a color string ($paletteName, #hex, or ANSI name) to an RGB structure.
 */
export function resolveColorRgb(color: string, palette: Record<string, string> = {}): RGB | null {
  if (!color || color === "none" || color === "default") return null;

  let val = color;
  if (val.startsWith("$")) {
    const key = val.slice(1);
    val = palette[key] ?? val;
  }

  const hexRgb = parseHex(val);
  if (hexRgb) return hexRgb;

  const ansiEntry = ANSI16_COLORS[val];
  if (ansiEntry) {
    return ansiEntry.rgb;
  }

  return null;
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

function nearestCubeLevel(v: number): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < CUBE_LEVELS.length; i++) {
    const d = Math.abs(v - (CUBE_LEVELS[i] as number));
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Quantizes an RGB color to the standard 256-color xterm palette index (16-255).
 * Like xterm and tmux, it picks the nearest of the 6x6x6 cube color and the
 * nearest step of the 24-step gray ramp (8, 18 ... 238), so a slightly bluish
 * dark gray stays a gray instead of jumping to a saturated cube hue.
 */
export function rgbTo256(r: number, g: number, b: number): number {
  const ci = nearestCubeLevel(r);
  const cj = nearestCubeLevel(g);
  const ck = nearestCubeLevel(b);
  const cr = CUBE_LEVELS[ci] as number;
  const cg = CUBE_LEVELS[cj] as number;
  const cb = CUBE_LEVELS[ck] as number;
  const cubeIndex = 16 + 36 * ci + 6 * cj + ck;

  const avg = (r + g + b) / 3;
  const step = Math.min(23, Math.max(0, Math.round((avg - 8) / 10)));
  const gv = 8 + step * 10;
  const grayIndex = 232 + step;

  const dist = (x: number, y: number, z: number): number =>
    (r - x) * (r - x) + (g - y) * (g - y) + (b - z) * (b - z);
  return dist(gv, gv, gv) < dist(cr, cg, cb) ? grayIndex : cubeIndex;
}

/**
 * Quantizes an RGB color to standard 16 ANSI color code.
 */
export function rgbToAnsi16(r: number, g: number, b: number): number {
  let closestCode = 37;
  let minDistance = Number.POSITIVE_INFINITY;

  for (const entry of Object.values(ANSI16_COLORS)) {
    const dr = r - entry.rgb.r;
    const dg = g - entry.rgb.g;
    const db = b - entry.rgb.b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < minDistance) {
      minDistance = dist;
      closestCode = entry.code;
    }
  }

  return closestCode;
}

/** Index 0-15 of a named ANSI color in the 256-color table. */
function ansiNameIndex(entry: { code: number }): number {
  return entry.code >= 90 ? entry.code - 90 + 8 : entry.code - 30;
}

function colorCodes(
  color: string,
  background: boolean,
  colorDepth: 4 | 8 | 24,
  palette: Record<string, string>,
): string | null {
  // A named ANSI color stays a palette slot at every depth, so the user's
  // terminal color scheme decides the shade.
  const named = ANSI16_COLORS[color];
  if (named) {
    if (colorDepth === 8) return `${background ? 48 : 38};5;${ansiNameIndex(named)}`;
    return `${background ? named.code + 10 : named.code}`;
  }
  const rgb = resolveColorRgb(color, palette);
  if (!rgb) return null;
  if (colorDepth === 24) return `${background ? 48 : 38};2;${rgb.r};${rgb.g};${rgb.b}`;
  if (colorDepth === 8) return `${background ? 48 : 38};5;${rgbTo256(rgb.r, rgb.g, rgb.b)}`;
  const code = rgbToAnsi16(rgb.r, rgb.g, rgb.b);
  return `${background ? code + 10 : code}`;
}

/**
 * Builds ANSI open sequence for a TokenStyle based on detected color depth.
 * At color depth 0 no colors are emitted. Text attributes (bold, underline,
 * inverse ...) are emitted only with `attributes`, which a real TTY under
 * NO_COLOR sets so emphasis and the cursor survive; plain and piped output
 * leaves it off and carries no escapes at all.
 */
export function formatAnsiOpen(
  style: TokenStyle,
  colorDepth: 0 | 4 | 8 | 24,
  palette: Record<string, string> = {},
  attributes = false,
): string {
  if (colorDepth === 0 && !attributes) return "";
  const codes: string[] = [];

  if (style.bold) codes.push("1");
  if (style.dim) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline) codes.push("4");
  if (style.inverse) codes.push("7");
  if (style.strikethrough) codes.push("9");

  if (style.fg && colorDepth !== 0) {
    const c = colorCodes(style.fg, false, colorDepth, palette);
    if (c) codes.push(c);
  }
  if (style.bg && colorDepth !== 0) {
    const c = colorCodes(style.bg, true, colorDepth, palette);
    if (c) codes.push(c);
  }

  if (codes.length === 0) return "";
  return `\x1b[${codes.join(";")}m`;
}

/**
 * Returns ANSI reset sequence when formatting was applied (never at depth 0).
 */
export function formatAnsiClose(
  style: TokenStyle,
  colorDepth: 0 | 4 | 8 | 24,
  keepBg = false,
  attributes = false,
): string {
  if (colorDepth === 0 && !attributes) return "";
  const hasFormatting =
    style.bold ||
    style.dim ||
    style.italic ||
    style.underline ||
    style.inverse ||
    style.strikethrough;
  const hasColor = colorDepth !== 0 && (style.fg || style.bg);

  if (hasFormatting || hasColor) {
    // Intensity, italic, underline, inverse, strikethrough and foreground off;
    // the background stays so a filled row is not broken mid-line.
    return keepBg ? "\x1b[22;23;24;27;29;39m" : "\x1b[0m";
  }
  return "";
}
