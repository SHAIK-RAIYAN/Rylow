import { createSandboxProvider } from "@rylow/sandbox";
import type { TerminalCaps } from "@rylow/tui";
import { probeCaps } from "@rylow/tui";
import type { ParsedArgs } from "../args.js";

export interface DoctorIO {
  stdout?: { write: (str: string) => unknown } | undefined;
  stderr?: { write: (str: string) => unknown } | undefined;
  env?: NodeJS.ProcessEnv | undefined;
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

  if (args.flags.json) {
    stdout.write(
      `${JSON.stringify({ ...caps, sandbox: { kind: sandbox.kind, ...sandboxProbe } }, null, 2)}\n`,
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
  }

  return 0;
}
