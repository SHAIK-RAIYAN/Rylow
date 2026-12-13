import * as os from "node:os";
import * as path from "node:path";
import { loadSettings } from "@rylow/core";
import { createSandboxProvider, resolveSandbox } from "@rylow/sandbox";
import type { TerminalCaps } from "@rylow/tui";
import { probeCaps } from "@rylow/tui";
import type { ParsedArgs } from "../args.js";

export interface DoctorIO {
  stdout?: { write: (str: string) => unknown } | undefined;
  stderr?: { write: (str: string) => unknown } | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Workspace used to read settings.sandbox (default: process.cwd()). */
  cwd?: string | (() => string) | undefined;
  /** Settings home (default: RYLOW_HOME or ~/.rylow). */
  rylowHome?: string | undefined;
}

/**
 * Formats a terminal capabilities object for human reading
 */
export function formatCapsReport(caps: TerminalCaps): string {
  const depthLabel =
    caps.colorDepth === 24
      ? "24-bit (truecolor)"
      : caps.colorDepth === 8
        ? "8-bit (256 colors)"
        : caps.colorDepth === 4
          ? "4-bit (16 colors)"
          : "None (monochrome / NO_COLOR)";

  const lines = [
    "=== Rylow Terminal Capabilities Doctor ===",
    `TTY:                ${caps.isTTY ? "Yes" : "No"}`,
    `Color Depth:        ${depthLabel}`,
    `Kitty Keyboard:     ${caps.kittyKeyboard ? "Yes" : "No / not detected"}`,
    `Synchronized Output:${caps.synchronizedOutput ? "Yes (DEC 2026 supported)" : "No"}`,
    `Bracketed Paste:    ${caps.bracketedPaste ? "Yes" : "No"}`,
    `Hyperlinks (OSC 8): ${caps.hyperlinks ? "Yes" : "No"}`,
    `Unicode Support:    ${caps.unicode}`,
    `Multiplexer:        ${caps.multiplexer ?? "None"}`,
    `Remote (SSH):       ${caps.remote ? "Yes" : "No"}`,
    `Terminal Name:      ${caps.terminal.name ?? "Unknown"} (${caps.terminal.source})`,
  ];

  if (caps.windowsConsole) {
    lines.push(`Windows Console:    ${caps.windowsConsole}`);
  }

  if (caps.background) {
    lines.push(
      `Background Color:   rgb(${caps.background.r}, ${caps.background.g}, ${caps.background.b}) (${caps.background.source})`,
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Runs the doctor diagnostic command
 */
export async function runDoctor(args: ParsedArgs, io: DoctorIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;

  const caps = await probeCaps(env, { timeoutMs: 150 });
  const sandbox = createSandboxProvider("auto");
  const sandboxProbe = await sandbox.probe();
  const sandboxSettings = await loadSettings({
    workspaceRoot: typeof io.cwd === "function" ? io.cwd() : (io.cwd ?? process.cwd()),
    homeDir: io.rylowHome ?? env.RYLOW_HOME ?? path.join(os.homedir(), ".rylow"),
    env,
  })
    .then((r) => r.settings.sandbox)
    .catch(() => undefined);
  const resolved = await resolveSandbox({
    setting: sandboxSettings?.enabled,
    network: sandboxSettings?.network,
  });

  if (args.flags.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ...caps,
          sandbox: {
            kind: sandbox.kind,
            ...sandboxProbe,
            enabled: resolved.setting,
            active: resolved.active,
            failClosed: resolved.failClosed,
            network: resolved.network,
            effectiveNetwork: resolved.effectiveNetwork,
            notes: resolved.notes,
          },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    stdout.write(formatCapsReport(caps));
    stdout.write("\n=== OS Sandbox Doctor ===\n");
    stdout.write(`Backend:            ${sandbox.kind}\n`);
    stdout.write(`Status:             ${sandboxProbe.available ? "Available" : "Not available"}\n`);
    if (sandboxProbe.version) {
      stdout.write(`Version:            ${sandboxProbe.version}\n`);
    }
    if (sandboxProbe.reason) {
      stdout.write(`Reason:             ${sandboxProbe.reason}\n`);
    }
    if (sandboxProbe.fixHint) {
      stdout.write(`Fix:                ${sandboxProbe.fixHint}\n`);
    }
    stdout.write(`Setting:            sandbox.enabled = ${resolved.setting}\n`);
    stdout.write(
      `In use:             ${resolved.active ? "Yes (shell and run_check run sandboxed)" : "No (commands run unsandboxed; R2 needs approval in auto mode)"}\n`,
    );
    stdout.write(
      `Network:            ${resolved.network} (enforced as ${resolved.effectiveNetwork})\n`,
    );
    for (const note of resolved.notes) {
      stdout.write(`Note:               ${note}\n`);
    }
  }

  return 0;
}
