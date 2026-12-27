import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadSettings, WorkspaceTrustStore } from "@rylow/core";
import { createSandboxProvider, resolveSandbox } from "@rylow/sandbox";
import type { TerminalCaps } from "@rylow/tui";
import { identifyTerminal, probeTerminal } from "@rylow/tui";
import type { ParsedArgs } from "../args.js";
import { type VoiceDoctorInput, voiceDoctorLine } from "../interactive/voice/doctor.js";

export interface DoctorIO {
  stdout?: { write: (str: string) => unknown } | undefined;
  stderr?: { write: (str: string) => unknown } | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Workspace used to read settings and the sandbox setting (default: process.cwd()). */
  cwd?: string | (() => string) | undefined;
  /** Settings home (default: RYLOW_HOME or ~/.rylow). */
  rylowHome?: string | undefined;
  /** Node version to check (default: the running one). */
  nodeVersion?: string | undefined;
  /** Test seam for the voice line. */
  voiceLoader?: VoiceDoctorInput["load"] | undefined;
}

/** Oldest Node.js that Rylow supports (package.json engines). */
const MIN_NODE = [22, 19, 0] as const;
/** Most settings problems shown before "+N more". */
const MAX_SETTINGS_LINES = 2;

type Level = "ok" | "warn" | "fail";

export interface Check {
  level: Level;
  label: string;
  text: string;
}

function nodeAtLeast(version: string): boolean {
  const parts = version
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < MIN_NODE.length; i++) {
    const have = parts[i] ?? 0;
    const need = MIN_NODE[i] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

function describeColors(caps: TerminalCaps): string {
  if (caps.colorDepth === 24) return "24-bit";
  if (caps.colorDepth === 8) return "256 colors";
  if (caps.colorDepth === 4) return "16 colors";
  return "off (NO_COLOR, or not a terminal)";
}

function describeUnicode(caps: TerminalCaps): { level: Level; text: string } {
  if (caps.unicode === "full") return { level: "ok", text: "full (boxes and symbols)" };
  if (caps.unicode === "basic") return { level: "ok", text: "basic (square boxes)" };
  return { level: "warn", text: "ASCII only. Use a UTF-8 locale or a newer terminal for symbols" };
}

function describeTerminal(caps: TerminalCaps, env: NodeJS.ProcessEnv): string {
  if (!caps.isTTY) return "not a terminal (plain text output)";
  const entry = identifyTerminal(caps, env);
  let name = entry?.name ?? caps.terminal.name ?? "unknown terminal";
  if (caps.multiplexer) name += ` (inside ${caps.multiplexer})`;
  if (caps.remote) name += " over SSH";
  return name;
}

const KEY_VARS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
];

/** Walks up from dir looking for a .git entry (no process is spawned). */
function findGitRoot(dir: string): string | undefined {
  let cur = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

/** One plain-words step that makes the OS sandbox available on this system. */
function sandboxFix(platform: string = process.platform): string {
  if (platform === "win32") return "Run Rylow inside WSL2 to isolate commands.";
  if (platform === "darwin") return "Needs macOS 13 or newer.";
  return "Install bubblewrap (bwrap) to isolate commands.";
}

/** Plain-words doctor report, at most about a dozen lines. */
export function formatDoctorReport(checks: Check[], ascii: boolean): string {
  const mark: Record<Level, string> = ascii
    ? { ok: "+", warn: "!", fail: "x" }
    : { ok: "✓", warn: "!", fail: "✗" };
  const width = Math.max(...checks.map((c) => c.label.length));
  const lines = checks.map((c) => `${mark[c.level]} ${c.label.padEnd(width)}  ${c.text}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Runs the doctor diagnostic command. Exit code 1 when something blocks use:
 * an unsupported Node.js, unreadable settings, or a required sandbox that is
 * not available (every shell command would be refused).
 */
export async function runDoctor(args: ParsedArgs, io: DoctorIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const workspaceRoot = typeof io.cwd === "function" ? io.cwd() : (io.cwd ?? process.cwd());
  const rylowHome = io.rylowHome ?? env.RYLOW_HOME ?? path.join(os.homedir(), ".rylow");
  const json = Boolean(args.flags.json);

  // Probe the real terminal (raw mode and stdin handling are done inside; it leaves stdin paused).
  const caps = await probeTerminal(
    process.stdin,
    process.stdout,
    env,
    json ? { skipProbe: true } : { timeoutMs: 250 },
  );

  // Same trust decision the app uses, so project settings are not shown when they would be ignored.
  const trustStore = new WorkspaceTrustStore({ trustFilePath: path.join(rylowHome, "trust.json") });
  await trustStore.load();
  const trusted = trustStore.isTrusted(path.resolve(workspaceRoot));

  let settingsError: string | undefined;
  let settingsWarnings: string[] = [];
  let sandboxSettings:
    | {
        enabled?: unknown;
        network?: unknown;
        provider?: unknown;
        image?: unknown;
        allowedHosts?: unknown;
      }
    | undefined;
  let model: string | undefined;
  let voiceSettings: {
    enabled: boolean;
    engine: "local" | "deepgram";
    profile: "light" | "standard" | "quality";
  } = {
    enabled: false,
    engine: "local",
    profile: "standard",
  };
  try {
    const loaded = await loadSettings({ workspaceRoot, homeDir: rylowHome, env, trusted });
    settingsWarnings = loaded.warnings;
    sandboxSettings = loaded.settings.sandbox;
    model = loaded.settings.model.main;
    voiceSettings = loaded.settings.voice;
  } catch (err) {
    settingsError = err instanceof Error ? err.message : String(err);
  }

  const sandbox = createSandboxProvider("auto");
  const sandboxProbe = await sandbox.probe();
  const resolved = await resolveSandbox({
    setting: sandboxSettings?.enabled as never,
    network: sandboxSettings?.network as never,
    provider: sandboxSettings?.provider as never,
    image: sandboxSettings?.image as never,
    allowedHosts: sandboxSettings?.allowedHosts as never,
  });
  // Opt-in providers (sandbox.provider = "wsl" | "docker"): reported, never required.
  const optInProviders = await Promise.all(
    (["docker", ...(process.platform === "win32" ? (["wsl"] as const) : [])] as const).map(
      async (kind) => ({ kind, ...(await createSandboxProvider(kind).probe()) }),
    ),
  );

  const nodeVersion = io.nodeVersion ?? process.versions.node;
  const nodeOk = nodeAtLeast(nodeVersion);
  // failClosed (sandbox.enabled = on) only blocks when the sandbox cannot run.
  const sandboxBlocks = resolved.failClosed && !resolved.active;
  const exitCode = !nodeOk || settingsError !== undefined || sandboxBlocks ? 1 : 0;

  if (json) {
    stdout.write(
      `${JSON.stringify(
        {
          ...caps,
          node: { version: nodeVersion, supported: nodeOk },
          settings: {
            ok: settingsError === undefined,
            error: settingsError,
            warnings: settingsWarnings,
          },
          model,
          sandbox: {
            kind: sandbox.kind,
            ...sandboxProbe,
            enabled: resolved.setting,
            active: resolved.active,
            failClosed: resolved.failClosed,
            network: resolved.network,
            effectiveNetwork: resolved.effectiveNetwork,
            notes: resolved.notes,
            providers: optInProviders,
          },
          ok: exitCode === 0,
        },
        null,
        2,
      )}\n`,
    );
    return exitCode;
  }

  const unicode = describeUnicode(caps);
  const checks: Check[] = [
    { level: "ok", label: "Terminal", text: describeTerminal(caps, env) },
    { level: caps.colorDepth === 0 ? "warn" : "ok", label: "Colors", text: describeColors(caps) },
    { level: unicode.level, label: "Unicode", text: unicode.text },
    {
      level: nodeOk ? "ok" : "fail",
      label: "Node",
      text: nodeOk
        ? `v${nodeVersion.replace(/^v/, "")}`
        : `v${nodeVersion.replace(/^v/, "")} is too old. Install Node ${MIN_NODE.join(".")} or newer`,
    },
  ];

  if (settingsError !== undefined) {
    checks.push({
      level: "fail",
      label: "Settings",
      text: `${settingsError}. Fix or delete the file, then run rylow doctor again`,
    });
  } else if (settingsWarnings.length === 0) {
    checks.push({ level: "ok", label: "Settings", text: "ok" });
  } else {
    for (const warning of settingsWarnings.slice(0, MAX_SETTINGS_LINES)) {
      checks.push({ level: "warn", label: "Settings", text: warning });
    }
    if (settingsWarnings.length > MAX_SETTINGS_LINES) {
      checks.push({
        level: "warn",
        label: "Settings",
        text: `+${settingsWarnings.length - MAX_SETTINGS_LINES} more`,
      });
    }
  }

  checks.push(
    model
      ? { level: "ok", label: "Model", text: model }
      : { level: "warn", label: "Model", text: "none yet. Run rylow, then type /setup" },
  );

  const keyVar = KEY_VARS.find((name) => (env[name] ?? "").trim() !== "");
  checks.push(
    keyVar
      ? { level: "ok", label: "Credentials", text: `API key in ${keyVar}` }
      : {
          level: "warn",
          label: "Credentials",
          text: "no API key in the environment. Keys saved with rylow auth are not checked here",
        },
  );

  const gitRoot = findGitRoot(workspaceRoot);
  checks.push(
    gitRoot
      ? { level: "ok", label: "Git", text: "this folder is in a git repository" }
      : {
          level: "warn",
          label: "Git",
          text: "not a git repository. Some features work best in one",
        },
  );

  for (const p of optInProviders) {
    checks.push(
      p.available
        ? {
            level: "ok",
            label: `Sandbox ${p.kind}`,
            text: `available. Set sandbox.provider to "${p.kind}" to run commands there`,
          }
        : {
            level: "ok",
            label: `Sandbox ${p.kind}`,
            text: `not available (${p.reason ?? "not installed"}). Optional${p.fixHint ? `. ${p.fixHint}` : ""}`,
          },
    );
  }

  if (resolved.active) {
    checks.push({
      level: "ok",
      label: "Sandbox",
      text: `on. Shell commands run inside ${sandbox.kind}, network ${resolved.effectiveNetwork}`,
    });
  } else if (sandboxBlocks) {
    checks.push({
      level: "fail",
      label: "Sandbox",
      text: `required but not available, so shell commands are refused. ${sandboxFix()} Or set sandbox.enabled to auto`,
    });
  } else if (sandboxProbe.available) {
    checks.push({
      level: "warn",
      label: "Sandbox",
      text: "off. Commands run directly and ask first. Set sandbox.enabled to on to isolate them",
    });
  } else {
    checks.push({
      level: "warn",
      label: "Sandbox",
      text: `not available here. Commands run directly and ask first. ${sandboxFix()}`,
    });
  }

  const voice = await voiceDoctorLine({ ...voiceSettings, load: io.voiceLoader }).catch((e) => ({
    level: "warn" as const,
    text: `could not check. ${(e as Error).message}`,
  }));
  checks.push({ level: voice.level, label: "Voice", text: voice.text });

  stdout.write(formatDoctorReport(checks, caps.unicode === "ascii"));
  return exitCode;
}
