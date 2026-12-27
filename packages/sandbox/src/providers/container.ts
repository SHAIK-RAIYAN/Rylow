import { existsSync, statSync } from "node:fs";
import * as path from "node:path";
import type {
  SandboxPolicy,
  SandboxProbeResult,
  SandboxProvider,
  WrappedCommand,
} from "../types.js";
import { buildBwrapArgs, defaultBwrapProbeExec } from "./bwrap-srt.js";

/**
 * Opt-in providers for hosts without a native OS sandbox (mainly Windows):
 *  - "docker": runs the command in a container (docker or podman) with the workspace
 *    bind-mounted read-write and the network per setting.
 *  - "wsl": runs the command through wsl.exe inside a bubblewrap jail in the default distro.
 * Both run a POSIX shell (`/bin/sh -c`) inside, so they set `innerShell`; the runner then
 * does not use the host's PowerShell for string commands.
 */

export type ProviderProbeExec = (
  file: string,
  args: string[],
) => Promise<{
  code: number | null;
  stdout?: string | undefined;
  stderr?: string | undefined;
  error?: string | undefined;
}>;

/**
 * Finds an executable on PATH as an absolute path (Windows: .exe/.cmd/.bat too). Bare names
 * are never handed to spawn on Windows, where libuv would look in the workspace first.
 */
export function resolveOnPath(
  name: string,
  env: Record<string, string | undefined> = process.env,
  exists: (p: string) => boolean = existsSync,
  win = process.platform === "win32",
): string | undefined {
  const sep = win ? ";" : ":";
  const pathMod = win ? path.win32 : path.posix;
  const exts = win ? [".exe", ".cmd", ".bat"] : [""];
  for (const raw of (env.PATH ?? env.Path ?? "").split(sep)) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !pathMod.isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = pathMod.join(dir, name + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

export const INNER_SHELL = { file: "/bin/sh", args: (command: string) => ["-c", command] } as const;

/** Environment the container/jail receives: locale, terminal and proxy only (never secrets). */
const PASS_ENV =
  /^(LANG|LC_[A-Z_]+|TZ|TERM|COLORTERM|CI|NODE_ENV|NO_COLOR|FORCE_COLOR|(HTTP|HTTPS|ALL|NO)_PROXY|(http|https|all|no)_proxy)$/;

export function passableEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (PASS_ENV.test(k)) out[k] = v;
  return out;
}

/** `C:\Users\me\ws` -> `/mnt/c/Users/me/ws`; POSIX paths are returned unchanged. */
export function toWslPath(p: string): string {
  const m = /^([A-Za-z]):[\\/]*(.*)$/.exec(p);
  if (!m) return p.replace(/\\/g, "/");
  return `/mnt/${(m[1] as string).toLowerCase()}/${(m[2] ?? "").replace(/\\/g, "/")}`.replace(
    /\/$/,
    "",
  );
}

/** Host path -> container path under /workspace. Returns undefined outside the workspace. */
function containerPath(root: string, p: string): string | undefined {
  const rel = path.relative(root, p);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return rel === "" ? "/workspace" : `/workspace/${rel.split(path.sep).join("/")}`;
}

export class DockerSandboxProvider implements SandboxProvider {
  readonly kind = "container" as const;
  readonly innerShell = INNER_SHELL;
  private engine: string | undefined;

  constructor(
    private readonly options: {
      execFn?: ProviderProbeExec | undefined;
      image?: string | undefined;
      /** Test seam for finding the engine on PATH. */
      resolve?: ((name: string) => string | undefined) | undefined;
      /** Test seam for "does this host path exist". */
      exists?: ((p: string) => boolean) | undefined;
    } = {},
  ) {}

  private get exec(): ProviderProbeExec {
    return this.options.execFn ?? (defaultBwrapProbeExec as ProviderProbeExec);
  }

  async probe(): Promise<SandboxProbeResult> {
    for (const engine of ["docker", "podman"] as const) {
      const exe = (this.options.resolve ?? resolveOnPath)(engine);
      if (!exe) continue;
      const res = await this.exec(exe, ["version", "--format", "{{.Server.Version}}"]).catch(
        () => ({ code: 1 }),
      );
      if (res.code === 0) {
        this.engine = exe;
        return { available: true, version: `${engine} container` };
      }
    }
    return {
      available: false,
      reason: "Neither docker nor podman is installed or running",
      fixHint: "Install Docker Desktop (or podman) and start it, or set sandbox.provider to auto",
    };
  }

  async wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand> {
    const exists = this.options.exists ?? existsSync;
    const root = path.resolve(policy.writeRoots[0] ?? cmd.cwd);
    const workdir = containerPath(root, path.resolve(cmd.cwd)) ?? "/workspace";
    const args: string[] = [
      "run",
      "--rm",
      "-i",
      "--init",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=512",
      `--workdir=${workdir}`,
      "-v",
      `${root}:/workspace:${policy.mode === "workspace-write" ? "rw" : "ro"}`,
    ];
    if (policy.network.mode === "off") args.push("--network=none");
    // Secrets and protected paths inside the workspace stay hidden or read-only.
    for (const deny of policy.denyRead) {
      const target = containerPath(root, path.resolve(deny));
      if (target && exists(deny)) args.push("-v", `/dev/null:${target}:ro`);
    }
    if (policy.mode === "workspace-write") {
      for (const deny of policy.denyWrite) {
        const target = containerPath(root, path.resolve(deny));
        if (target && target !== "/workspace" && exists(deny))
          args.push("-v", `${deny}:${target}:ro`);
      }
    }
    for (const [k, v] of Object.entries(passableEnv(policy.env))) args.push("-e", `${k}=${v}`);
    args.push(this.options.image ?? "node:22-bookworm", cmd.file, ...cmd.argv);
    return {
      file: this.engine ?? "docker",
      argv: args,
      env: { ...policy.env },
      cleanup: async () => {},
    };
  }

  async dispose(): Promise<void> {}
}

export class WslSandboxProvider implements SandboxProvider {
  readonly kind = "wsl" as const;
  readonly innerShell = INNER_SHELL;

  constructor(
    private readonly options: {
      execFn?: ProviderProbeExec | undefined;
      /** Absolute path of wsl.exe (default: %SystemRoot%\System32\wsl.exe). */
      wslPath?: string | undefined;
    } = {},
  ) {}

  private get wsl(): string {
    return (
      this.options.wslPath ??
      path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "wsl.exe")
    );
  }

  private get exec(): ProviderProbeExec {
    return this.options.execFn ?? (defaultBwrapProbeExec as ProviderProbeExec);
  }

  async probe(): Promise<SandboxProbeResult> {
    const res = await this.exec(this.wsl, ["-e", "sh", "-c", "command -v bwrap"]).catch(() => ({
      code: 1,
      stdout: "",
    }));
    if (res.code === 0 && (res.stdout ?? "").trim().length > 0) {
      return { available: true, version: "WSL + bubblewrap" };
    }
    const noWsl =
      res.code === null || /ENOENT|not recognized/i.test(("error" in res && res.error) || "");
    return {
      available: false,
      reason: noWsl
        ? "WSL is not installed"
        : "bubblewrap (bwrap) was not found in the default WSL distro",
      fixHint: noWsl
        ? "Install WSL (wsl --install), then: sudo apt install bubblewrap"
        : "In WSL run: sudo apt install bubblewrap",
    };
  }

  async wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand> {
    // wsl.exe exists only on Windows: host paths are Windows paths whatever the test host is.
    const tr = (p: string): string => toWslPath(path.win32.resolve(p));
    const wslCwd = tr(cmd.cwd);
    const wslPolicy: SandboxPolicy = {
      ...policy,
      readRoots: ["/"],
      // Windows home and credential dirs are not reachable by name inside the distro;
      // workspace-relative secrets and protected paths are translated.
      denyRead: policy.denyRead.map(tr),
      writeRoots: policy.writeRoots.map(tr),
      denyWrite: policy.denyWrite.map(tr),
      env: {},
    };
    // Masks are decided on the host path (stat) and applied to its WSL twin.
    const hostOf = new Map([...policy.denyRead, ...policy.denyWrite].map((p) => [tr(p), p]));
    const kindOf = (wp: string): "dir" | "file" | undefined => {
      const host = hostOf.get(wp);
      if (!host) return undefined;
      try {
        return statSync(host).isDirectory() ? "dir" : "file";
      } catch {
        return undefined;
      }
    };
    const bwrap = buildBwrapArgs(
      { file: cmd.file, argv: cmd.argv, cwd: wslCwd },
      wslPolicy,
      kindOf,
    );
    // bwrap has no -e: insert --setenv pairs before the "--" command delimiter.
    const delim = bwrap.indexOf("--", bwrap.indexOf("--chdir"));
    const setenv = Object.entries(passableEnv(policy.env)).flatMap(([k, v]) => ["--setenv", k, v]);
    const full = [...bwrap.slice(0, delim), ...setenv, ...bwrap.slice(delim)];
    return {
      file: this.wsl,
      argv: ["--cd", wslCwd, "-e", "bwrap", ...full],
      env: { ...policy.env },
      cleanup: async () => {},
    };
  }

  async dispose(): Promise<void> {}
}
