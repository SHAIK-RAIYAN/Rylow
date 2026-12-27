import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * Installs the native speech modules the first time voice is set up, instead of shipping them to
 * everybody. `npm install --no-save --prefix <dir> <pinned packages>`, run through npm's own JS
 * entry with the current Node (no shell, no `.cmd` shim). The voice package resolves its native
 * modules from `<dir>/node_modules` first (packages/voice/src/native.js).
 */
export const RUNTIME_PACKAGES = ["sherpa-onnx-node@2.0.4", "@picovoice/pvrecorder-node@1.2.9"];

export interface NpmRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type NpmRunner = (
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined },
) => Promise<NpmRun>;

export interface InstallRuntimeOptions {
  /** The prefix directory (`<Rylow home>/voice-runtime`). */
  dir: string;
  run?: NpmRunner | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Test seam: where npm's JS entry is. */
  npmCli?: string | undefined;
}

export type InstallResult = { ok: true } | { ok: false; reason: string };

/** npm's own JS entry, found next to the running Node (Windows and POSIX layouts). */
export function findNpmCli(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    env.npm_execpath ? path.join(path.dirname(env.npm_execpath), "npm-cli.js") : "",
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].filter(Boolean);
  return candidates.find((c) => fs.existsSync(c));
}

/** The arguments after the npm entry. Pinned versions, nothing saved, no project file touched. */
export function installArgs(dir: string): string[] {
  return [
    "install",
    "--no-save",
    "--prefix",
    dir,
    ...RUNTIME_PACKAGES,
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--loglevel=error",
  ];
}

/** The command a person can run by hand when the automatic install cannot. */
export function manualInstallCommand(dir: string): string {
  return `npm install --no-save --prefix "${dir}" ${RUNTIME_PACKAGES.join(" ")}`;
}

export const defaultRunner = (npmCli: string): NpmRunner => {
  return (args, opts) =>
    new Promise<NpmRun>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [npmCli, ...args], {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          signal: opts.signal,
        });
      } catch (e) {
        reject(e);
        return;
      }
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (d: Buffer) => {
        stdout = (stdout + d.toString()).slice(-4000);
      });
      child.stderr?.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-4000);
      });
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
};

/** One short line from npm's error output. */
export function npmErrorLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/^npm (error|ERR!|warn) ?/i, "").trim())
    .filter((l) => l && !/^(A complete log|code |errno |syscall |path )/i.test(l));
  return lines[0] ?? "npm failed";
}

export async function installVoiceRuntime(opts: InstallRuntimeOptions): Promise<InstallResult> {
  const env: NodeJS.ProcessEnv = {
    ...(opts.env ?? process.env),
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
  let run = opts.run;
  if (!run) {
    const cli = opts.npmCli ?? findNpmCli(env);
    if (!cli) {
      return {
        ok: false,
        reason: `npm was not found next to Node. Run: ${manualInstallCommand(opts.dir)}`,
      };
    }
    run = defaultRunner(cli);
  }
  try {
    fs.mkdirSync(opts.dir, { recursive: true });
  } catch (e) {
    return { ok: false, reason: `Cannot create ${opts.dir}: ${(e as Error).message}` };
  }
  try {
    const res = await run(installArgs(opts.dir), { cwd: opts.dir, env, signal: opts.signal });
    if (res.code === 0) return { ok: true };
    return {
      ok: false,
      reason: `Install failed: ${npmErrorLine(res.stderr)}. You can run: ${manualInstallCommand(opts.dir)}`,
    };
  } catch (e) {
    if (opts.signal?.aborted || (e as Error).name === "AbortError") {
      return { ok: false, reason: "Install cancelled." };
    }
    return { ok: false, reason: `Install failed: ${(e as Error).message}` };
  }
}
