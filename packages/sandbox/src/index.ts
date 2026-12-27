import process from "node:process";
import { BwrapSandboxProvider } from "./providers/bwrap-srt.js";
import { DockerSandboxProvider, WslSandboxProvider } from "./providers/container.js";
import { NoneSandboxProvider } from "./providers/none.js";
import { SeatbeltSandboxProvider } from "./providers/seatbelt-srt.js";
import type { SandboxProvider } from "./types.js";

export const SANDBOX_LAYER = "sandbox";

export * from "./audit.js";
export * from "./classifier/index.js";
export * from "./egress-proxy.js";
export * from "./env-policy.js";
export * from "./ignore.js";
export { isPrivateOrReservedIP } from "./net-safety.js";
export * from "./path-jail.js";
export * from "./providers/bwrap-srt.js";
export * from "./providers/container.js";
export * from "./providers/none.js";
export * from "./providers/seatbelt-srt.js";
export * from "./redact.js";
export * from "./resolve.js";
export * from "./runner.js";
export * from "./threat-matrix.js";
export * from "./trash.js";
export * from "./types.js";
export * from "./untrusted.js";
export * from "./windows-eval.js";

/**
 * Creates the appropriate sandbox provider based on configured kind and host platform
 */
export function createSandboxProvider(
  kind: "auto" | "seatbelt" | "bwrap" | "wsl" | "docker" | "none" = "auto",
  platform: NodeJS.Platform = process.platform,
  options: { image?: string | undefined } = {},
): SandboxProvider {
  if (kind === "docker") return new DockerSandboxProvider({ image: options.image });
  if (kind === "wsl") return new WslSandboxProvider();
  if (kind === "seatbelt" || (kind === "auto" && platform === "darwin")) {
    return new SeatbeltSandboxProvider({ platform });
  }

  if (kind === "bwrap" || (kind === "auto" && platform === "linux")) {
    return new BwrapSandboxProvider({ platform });
  }

  return new NoneSandboxProvider({ platform });
}
