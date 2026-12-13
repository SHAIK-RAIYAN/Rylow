/**
 * Single source of truth for the Rylow version at runtime.
 *
 * `__RYLOW_VERSION__` is injected at build time by tsdown (`define` in
 * packages/cli/tsdown.config.ts) and at test time by vitest.config.ts, both
 * from packages/cli/package.json. Un-bundled source runs fall back to
 * "0.0.0-dev".
 */
export const RYLOW_VERSION: string =
  typeof __RYLOW_VERSION__ !== "undefined" ? __RYLOW_VERSION__ : "0.0.0-dev";

/** Honest, non-spoofed User-Agent for every outbound HTTP request Rylow makes. */
export function rylowUserAgent(): string {
  return `rylow/${RYLOW_VERSION} (+https://github.com/SHAIK-RAIYAN/Rylow; ${process.platform}; node/${process.versions.node})`;
}
