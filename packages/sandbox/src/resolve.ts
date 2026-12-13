import process from "node:process";
import { createSandboxProvider } from "./index.js";
import type { SandboxProbeResult, SandboxProvider } from "./types.js";

export type SandboxSetting = "auto" | "on" | "off";
export type SandboxNetworkSetting = "off" | "allowlist" | "on";

export interface ResolvedSandbox {
  /** The user's sandbox.enabled setting. */
  setting: SandboxSetting;
  kind: SandboxProvider["kind"];
  /** True when commands will actually run inside the OS sandbox. */
  active: boolean;
  /** sandbox.enabled="on": refuse to run commands unsandboxed instead of falling back. */
  failClosed: boolean;
  /** Provider (probe result cached) to hand to runProcess. */
  provider: SandboxProvider;
  probe: SandboxProbeResult;
  /** Configured network mode (sandbox.network). */
  network: SandboxNetworkSetting;
  /** Network mode actually enforced. */
  effectiveNetwork: SandboxNetworkSetting;
  /** Why the sandbox is not active, or caveats such as the unenforced allowlist. */
  notes: string[];
}

/**
 * Decides whether commands run in the OS sandbox.
 *  - "off": never.
 *  - "auto" (default): macOS when sandbox-exec works, Linux when bwrap works, never on Windows.
 *  - "on": like auto, but a missing sandbox is an error (failClosed) instead of a fallback.
 *
 * A network mode of "allowlist" cannot be enforced without a filtering proxy (not built yet),
 * so it runs as "on" and says so in `notes`; see KNOWN_ISSUES.md.
 */
export async function resolveSandbox(
  options: {
    setting?: SandboxSetting | undefined;
    network?: SandboxNetworkSetting | undefined;
    platform?: NodeJS.Platform | undefined;
    /** Test seam. */
    createProvider?: ((platform: NodeJS.Platform) => SandboxProvider) | undefined;
  } = {},
): Promise<ResolvedSandbox> {
  const setting = options.setting ?? "auto";
  const platform = options.platform ?? process.platform;
  const network = options.network ?? "allowlist";
  const notes: string[] = [];
  const effectiveNetwork: SandboxNetworkSetting = network === "allowlist" ? "on" : network;

  const make = options.createProvider ?? ((p: NodeJS.Platform) => createSandboxProvider("auto", p));
  const inner = make(platform);

  let probe: SandboxProbeResult;
  if (setting === "off") {
    probe = { available: false, reason: 'sandbox.enabled is "off"' };
  } else if (platform === "win32") {
    probe = { available: false, reason: "The OS sandbox is not available on Windows" };
  } else {
    probe = await inner.probe();
  }

  const active = probe.available;
  if (!active && probe.reason) notes.push(probe.reason);
  if (setting === "on" && !active) {
    notes.push('sandbox.enabled is "on": commands are refused while the sandbox is unavailable');
  }
  if (active && network === "allowlist") {
    notes.push(
      "sandbox.network=allowlist is not enforced yet (no filtering proxy): outbound network is open inside the sandbox",
    );
  }

  const provider: SandboxProvider = {
    kind: inner.kind,
    probe: async () => probe,
    wrap: (cmd, policy) => inner.wrap(cmd, policy),
    dispose: () => inner.dispose(),
  };

  return {
    setting,
    kind: inner.kind,
    active,
    failClosed: setting === "on",
    provider,
    probe,
    network,
    effectiveNetwork,
    notes,
  };
}
