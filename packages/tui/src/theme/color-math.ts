import { parseHex, rgbTo256 } from "./palette.js";

/** WCAG relative luminance of an sRGB color. */
function relLum(r: number, g: number, b: number): number {
  const lin = (v: number): number => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two #RRGGBB colors (1 to 21); 0 when one is not a hex color. */
export function contrastRatio(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 0;
  const l1 = relLum(x.r, x.g, x.b);
  const l2 = relLum(y.r, y.g, y.b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const hex2 = (n: number): string =>
  Math.min(255, Math.max(0, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

/** `a` moved `t` (0..1) of the way to `b`. */
export function mixHex(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  return `#${hex2(x.r + (y.r - x.r) * t)}${hex2(x.g + (y.g - x.g) * t)}${hex2(x.b + (y.b - x.b) * t)}`;
}

/** The xterm 256-color cube/gray color a hex color quantizes to, as hex. */
export function quantize256Hex(color: string): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const idx = rgbTo256(rgb.r, rgb.g, rgb.b);
  if (idx >= 232) {
    const v = 8 + (idx - 232) * 10;
    return `#${hex2(v)}${hex2(v)}${hex2(v)}`;
  }
  const steps = [0, 95, 135, 175, 215, 255];
  const c = idx - 16;
  return `#${hex2(steps[Math.floor(c / 36)] ?? 0)}${hex2(steps[Math.floor((c % 36) / 6)] ?? 0)}${hex2(steps[c % 6] ?? 0)}`;
}

export interface EnsureOptions {
  /** Backgrounds the color must read on. */
  against: readonly string[];
  /** Minimum ratio on every one of them. */
  min: number;
  /** Move toward white (dark themes) or black (light themes) until it reads. */
  toward: "#ffffff" | "#000000";
  /** Also require this ratio against `quantAgainst` after 256-color quantization. */
  quant?: { against: string; min: number } | undefined;
}

/**
 * The color itself when it already reads on every background; otherwise the
 * nearest color on the line toward white or black that does (smallest change).
 */
export function ensureContrast(color: string, opts: EnsureOptions): string {
  const ok = (c: string): boolean =>
    opts.against.every((bg) => contrastRatio(c, bg) >= opts.min) &&
    (!opts.quant || contrastRatio(quantize256Hex(c), opts.quant.against) >= opts.quant.min);
  if (ok(color)) return color;
  for (let i = 1; i <= 100; i++) {
    const next = mixHex(color, opts.toward, i / 100);
    if (ok(next)) return next;
  }
  return opts.toward;
}
