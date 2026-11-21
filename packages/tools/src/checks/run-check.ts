import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { runProcess, stripAnsi } from "@rylow/sandbox";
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

/**
 * Executes a verification check for the workspace.
 */
export async function executeRunCheck(
  input: RunCheckInput,
  projectRoot: string,
  options?: RunCheckOptions,
): Promise<ToolExecutionResult<RunCheckOutput>> {
  const resolver = options?.resolver ?? new ChecksResolver();
  const detected = resolver.resolveCommand(input.kind, projectRoot, options);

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

  let cmdToRun: string[];
  if (process.platform === "win32") {
    const bin = (finalArgv[0] ?? "").toLowerCase();
    const isBatchTool =
      bin === "npm" ||
      bin === "npx" ||
      bin === "pnpm" ||
      bin === "yarn" ||
      bin.endsWith(".cmd") ||
      bin.endsWith(".bat");
    if (isBatchTool) {
      cmdToRun = [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", ...finalArgv];
    } else {
      cmdToRun = finalArgv;
    }
  } else {
    cmdToRun = finalArgv;
  }

  const start = Date.now();
  const timeoutMs = options?.timeoutMs ?? 120_000;

  const runRes = await runProcess({
    command: cmdToRun,
    workspaceRoot: projectRoot,
    timeoutMs,
    signal: options?.signal,
  });

  const durationMs = runRes.durationMs || Date.now() - start;
  const fullOutput = `${runRes.stdout}\n${runRes.stderr}`.trim();
  const cleanOutput = stripAnsi(fullOutput);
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
