import process from "node:process";

declare const __RYLOW_VERSION__: string | undefined;

export const RYLOW_VERSION: string =
  typeof __RYLOW_VERSION__ !== "undefined" ? __RYLOW_VERSION__ : "0.0.0-dev";

export function rylowUserAgent(): string {
  return `rylow/${RYLOW_VERSION} (+https://github.com/shaik-raiyan/rylow; ${process.platform}; node/${process.versions.node})`;
}
