import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";

export type SandboxMode = "off" | "read-only" | "workspace-write" | "container";

export interface SandboxNetworkPolicy {
  mode: "off" | "allowlist" | "on";
  allowDomains: string[];
  denyDomains: string[];
  /** Loopback port of the egress proxy; with mode "allowlist" it is the only reachable address. */
  proxyPort?: number | undefined;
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
  readonly kind:
    | "seatbelt"
    | "bwrap"
    | "srt-windows"
    | "container"
    | "wsl"
    | "native-minimal"
    | "none";
  /**
   * Set when commands run in a POSIX shell inside the provider (container, WSL): the runner
   * then uses it instead of the host's PowerShell for string commands.
   */
  readonly innerShell?: { file: string; args: (command: string) => string[] } | undefined;
  probe(): Promise<SandboxProbeResult>;
  wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand>;
  dispose(): Promise<void>;
  /**
   * True when the provider can restrict egress to the local filtering proxy
   * (sandbox.network = "allowlist" is then enforced instead of running open).
   */
  readonly enforcesAllowlist?: boolean | undefined;
}

export const DEFAULT_ALLOW_DOMAINS: readonly string[] = [
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
];

/**
 * Builds a default SandboxPolicy with workspace containment, secret masking, and package registry access.
 */
export function buildDefaultSandboxPolicy(
  workspaceRoot: string,
  overrides?: Partial<SandboxPolicy>,
): SandboxPolicy {
  const home = os.homedir();
  const defaultReadRoots =
    process.platform === "win32" ? [path.resolve(workspaceRoot), os.tmpdir()] : ["/"];
  const defaultWriteRoots = [path.resolve(workspaceRoot), os.tmpdir()];
  const defaultDenyRead = [
    path.join(workspaceRoot, ".env"),
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".gnupg"),
    path.join(home, ".rylow"),
    // Credential preset: cloud, container, registry and git credentials stay unreadable.
    path.join(home, ".kube"),
    path.join(home, ".azure"),
    path.join(home, ".docker", "config.json"),
    path.join(home, ".config", "gcloud"),
    path.join(home, ".config", "gh"),
    path.join(home, ".config", "op"),
    path.join(home, ".git-credentials"),
    path.join(home, ".netrc"),
    path.join(home, ".npmrc"),
    path.join(home, ".pypirc"),
    path.join(home, ".cargo", "credentials.toml"),
    path.join(home, ".cargo", "credentials"),
  ];
  const defaultDenyWrite = [
    path.join(workspaceRoot, ".git"),
    path.join(workspaceRoot, ".rylow"),
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".rylow"),
  ];

  return {
    mode: "workspace-write",
    readRoots: defaultReadRoots,
    denyRead: defaultDenyRead,
    writeRoots: defaultWriteRoots,
    denyWrite: defaultDenyWrite,
    network: {
      mode: "allowlist",
      allowDomains: [...DEFAULT_ALLOW_DOMAINS],
      denyDomains: [],
    },
    env: {},
    limits: {
      timeoutMs: 120_000,
      maxOutputBytes: 30 * 1024,
    },
    ...overrides,
  };
}
