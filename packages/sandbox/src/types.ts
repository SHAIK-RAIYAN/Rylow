export type SandboxMode = "off" | "read-only" | "workspace-write" | "container";

export interface SandboxNetworkPolicy {
  mode: "off" | "allowlist" | "on";
  allowDomains: string[];
  denyDomains: string[];
}

export interface SandboxLimits {
  timeoutMs: number;
  maxOutputBytes: number;
  maxProcesses?: number | undefined;
  memoryMB?: number | undefined;
  cpuSeconds?: number | undefined;
}

export interface SandboxPolicy {
  mode: SandboxMode;
  readRoots: string[];
  denyRead: string[];
  writeRoots: string[];
  denyWrite: string[];
  network: SandboxNetworkPolicy;
  env: Record<string, string>;
  limits: SandboxLimits;
}

export interface WrappedCommand {
  file: string;
  argv: string[];
  env: Record<string, string>;
  cleanup: () => Promise<void>;
}

export interface SandboxProbeResult {
  available: boolean;
  reason?: string | undefined;
  version?: string | undefined;
  fixHint?: string | undefined;
}

export interface SandboxProvider {
  readonly kind: "seatbelt" | "bwrap" | "srt-windows" | "container" | "native-minimal" | "none";
  probe(): Promise<SandboxProbeResult>;
  wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand>;
  dispose(): Promise<void>;
}
