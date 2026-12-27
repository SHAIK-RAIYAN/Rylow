import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { runProcess, type SandboxProvider, stripAnsi } from "@rylow/sandbox";
import { parseCheckOutput } from "./parsers.js";
import { ChecksResolver, type ChecksResolverOptions } from "./resolver.js";
import {
  type DetectedCheckCommand,
  type RunCheckInput,
  type RunCheckOutput,
  runCheckInputSchema,
  runCheckOutputSchema,
} from "./types.js";

export interface RunCheckOptions extends ChecksResolverOptions {
  resolver?: ChecksResolver | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  sandboxed?: boolean | undefined;
  sandboxProvider?: SandboxProvider | undefined;
  requireSandbox?: boolean | undefined;
  sandboxNetwork?: "off" | "allowlist" | "on" | undefined;
  confirmChecks?: ((detected: DetectedCheckCommand) => Promise<boolean> | boolean) | undefined;
}

export const runCheckContract: ToolContract<RunCheckInput, RunCheckOutput> = defineToolContract({
  name: "run_check",
  description:
    "Runs configured test, lint, typecheck, build, or format commands with structured results (pass/fail counts and failure locations).",
  inputSchema: runCheckInputSchema,
  outputSchema: runCheckOutputSchema,
  risk: "R2",
  concurrencySafe: false,
});

/** Plain path or package name: no shell/cmd metacharacters, no leading dash, no NUL. */
export function isSafeTarget(target: string): boolean {
  if (target.length === 0 || target.startsWith("-") || target.includes(String.fromCharCode(0))) {
    return false;
  }
  return !/[&|<>^%"`\r\n]/.test(target);
}

/**
 * Executes a verification check for the workspace.
 */
export async function executeRunCheck(
  input: RunCheckInput,
  projectRoot: string,
  options?: RunCheckOptions,
): Promise<ToolExecutionResult<RunCheckOutput>> {
  // The target becomes a single argv element, never shell text: reject anything that could
  // act as a cmd.exe/shell metacharacter or look like an option (`--config=evil.js`).
  if (input.target !== undefined && !isSafeTarget(input.target)) {
    return {
      ok: false,
      error:
        "Invalid target: it must be a plain file, directory or package name (no & | < > ^ % \" `, no line breaks, and it must not start with '-').",
      code: "INVALID_TARGET",
    };
  }

  const resolver = options?.resolver ?? new ChecksResolver();
  const detected = resolver.resolveCommand(input.kind, projectRoot, {
    ...options,
    fix: input.fix === true,
  });

  if (!detected || detected.command.length === 0) {
    const notConfiguredResult: RunCheckOutput = {
      kind: input.kind,
      command: [],
      exitCode: null,
      durationMs: 0,
      status: "not_configured",
      summary: {},
      failures: [],
      rawTail: `No command configured or detected for check kind '${input.kind}'.`,
      parser: "generic",
    };
    return {
      ok: true,
      data: notConfiguredResult,
    };
  }

  // A command read from repo prose (AGENTS.md) runs only after someone confirmed it. With no
  // way to ask, fail closed instead of running an arbitrary binary the repo named.
  if (!detected.confirmed && detected.source === "agents_md" && !options?.confirmChecks) {
    return {
      ok: false,
      error: `CHECK_NOT_CONFIRMED: '${detected.command.join(" ")}' comes from AGENTS.md and has not been confirmed. Add it to settings (checks.commands.${input.kind}) to allow it.`,
      code: "CHECK_NOT_CONFIRMED",
    };
  }

  // Check confirmation if required
  if (!detected.confirmed && options?.confirmChecks) {
    const confirmed = await options.confirmChecks(detected);
    if (!confirmed) {
      return {
        ok: false,
        error: `Check command '${detected.command.join(" ")}' for ${input.kind} was not confirmed by user.`,
        code: "CHECK_NOT_CONFIRMED",
      };
    }
    detected.confirmed = true;
  }

  // Build final argv command array
  const finalArgv = [...detected.command];

  if (input.target) {
    // Append target file/package
    finalArgv.push(input.target);
  }

  if (input.fix) {
    const cmdStr = finalArgv.join(" ");
    if (input.kind === "lint") {
      if (cmdStr.includes("eslint") && !finalArgv.includes("--fix")) {
        finalArgv.push("--fix");
      } else if (cmdStr.includes("biome") && !finalArgv.includes("--write")) {
        finalArgv.push("--write");
      } else if (cmdStr.includes("ruff") && !finalArgv.includes("--fix")) {
        finalArgv.push("--fix");
      }
    } else if (input.kind === "format") {
      // Detected biome/gofmt commands are read-only; writing is opt-in via fix.
      if (cmdStr.includes("biome") && !finalArgv.includes("--write")) {
        finalArgv.push("--write");
      } else if (finalArgv[0] === "gofmt" && !finalArgv.includes("-w")) {
        finalArgv.push("-w");
      }
      const checkIdx = finalArgv.indexOf("--check");
      if (checkIdx !== -1) {
        if (cmdStr.includes("prettier")) {
          finalArgv[checkIdx] = "--write";
        } else {
          finalArgv.splice(checkIdx, 1);
        }
      }
    }
  }

  const start = Date.now();
  const timeoutMs = options?.timeoutMs ?? 120_000;

  // runProcess resolves Windows .cmd/.bat shims (npm, npx, pnpm, ...) and runs them
  // through cmd.exe with quoted arguments, rejecting cmd metacharacters in `target`.
  const runRes = await runProcess({
    command: finalArgv,
    workspaceRoot: projectRoot,
    timeoutMs,
    signal: options?.signal,
    sandboxed: options?.sandboxed ?? false,
    sandboxProvider: options?.sandboxProvider,
    requireSandbox: options?.requireSandbox,
    sandboxNetwork: options?.sandboxNetwork,
  });

  const durationMs = runRes.durationMs || Date.now() - start;
  const fullOutput = `${runRes.stdout}\n${runRes.stderr}`.trim();
  const runError = !runRes.ok && !runRes.timedOut && runRes.error ? runRes.error : "";
  const cleanOutput = stripAnsi([fullOutput, runError].filter(Boolean).join("\n"));
  const rawTail = cleanOutput.length > 8192 ? cleanOutput.slice(-8192) : cleanOutput;

  let status: "passed" | "failed" | "error" | "timeout" | "not_configured";
  if (runRes.timedOut) {
    status = "timeout";
  } else if (!runRes.ok && runRes.exitCode === null) {
    status = "error";
  } else if (runRes.exitCode === 0) {
    status = "passed";
  } else {
    status = "failed";
  }

  const runnerHint = detected.command.join(" ");
  const parsed = parseCheckOutput(fullOutput, runRes.exitCode, runnerHint);

  const outputData: RunCheckOutput = {
    kind: input.kind,
    command: finalArgv,
    exitCode: runRes.exitCode,
    durationMs,
    status,
    summary: parsed.summary,
    failures: parsed.failures.slice(0, 50),
    rawTail,
    parser: parsed.parser,
  };

  return {
    ok: true,
    data: outputData,
  };
}
