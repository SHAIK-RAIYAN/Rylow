import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import { defaultShellJobs, type ShellJobInfo, type ShellJobs } from "./jobs.js";

const DEFAULT_READ_CHARS = 16_000;

const jobSchema = z.object({
  id: z.string(),
  command: z.string(),
  state: z.enum(["running", "exited", "killed"]),
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  runningMs: z.number(),
});

export const shellStatusInputSchema = z.object({
  id: z
    .string()
    .optional()
    .describe("Job id from shell (background: true). Omit to list all jobs."),
});
export type ShellStatusInput = z.infer<typeof shellStatusInputSchema>;

export const shellStatusOutputSchema = z.object({
  jobs: z.array(jobSchema),
  /** Output produced since the last shell_status call for this job. */
  output: z.string().optional(),
  nextOffset: z.number().optional(),
  skipped: z.number().optional(),
});
export type ShellStatusOutput = z.infer<typeof shellStatusOutputSchema>;

export const shellOutputInputSchema = z.object({
  id: z.string().describe("Job id from shell (background: true)."),
  sinceOffset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Character offset to read from (nextOffset of an earlier read). Default: start."),
  maxChars: z
    .number()
    .int()
    .min(1)
    .max(100_000)
    .optional()
    .describe("Maximum characters to return (default 16000); the newest output wins."),
});
export type ShellOutputInput = z.infer<typeof shellOutputInputSchema>;

export const shellOutputOutputSchema = z.object({
  job: jobSchema,
  output: z.string(),
  nextOffset: z.number(),
  skipped: z.number(),
});
export type ShellOutputOutput = z.infer<typeof shellOutputOutputSchema>;

export const shellKillInputSchema = z.object({
  id: z.string().describe("Job id from shell (background: true)."),
});
export type ShellKillInput = z.infer<typeof shellKillInputSchema>;

export const shellKillOutputSchema = z.object({ job: jobSchema });
export type ShellKillOutput = z.infer<typeof shellKillOutputSchema>;

function view(job: ShellJobInfo, now = Date.now()): z.infer<typeof jobSchema> {
  return {
    id: job.id,
    command: job.command.length > 200 ? `${job.command.slice(0, 197)}...` : job.command,
    state: job.state,
    exitCode: job.exitCode,
    signal: job.signal,
    runningMs: (job.endedAt ?? now) - job.startedAt,
  };
}

function jobLine(j: z.infer<typeof jobSchema>): string {
  const state =
    j.state === "running"
      ? "running"
      : j.state === "killed"
        ? "killed"
        : `exited ${j.exitCode ?? "?"}`;
  return `${j.id} | ${state} | ${(j.runningMs / 1000).toFixed(0)}s | ${j.command}`;
}

export const shellStatusContract: ToolContract<ShellStatusInput, ShellStatusOutput> =
  defineToolContract({
    name: "shell_status",
    description:
      "Shows a background command started with shell (background: true): running or exited, exit code, and the output printed since you last asked. Without an id it lists all jobs.",
    inputSchema: shellStatusInputSchema,
    outputSchema: shellStatusOutputSchema,
    risk: "R0",
    concurrencySafe: true,
    render: (data) => {
      const lines = data.jobs.map(jobLine);
      const text = [
        lines.join("\n") || "(no background commands)",
        data.output ? `--- new output ---\n${data.output}` : "",
        data.skipped ? `[${data.skipped} chars of older output skipped; use shell_output]` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return { modelText: text, summary: lines[0] ?? "no background commands" };
    },
  });

export const shellOutputContract: ToolContract<ShellOutputInput, ShellOutputOutput> =
  defineToolContract({
    name: "shell_output",
    description:
      "Reads the output of a background command from a character offset. Returns nextOffset to continue from.",
    inputSchema: shellOutputInputSchema,
    outputSchema: shellOutputOutputSchema,
    risk: "R0",
    concurrencySafe: true,
    render: (data) => ({
      modelText: `${jobLine(data.job)} | next offset ${data.nextOffset}${data.skipped ? ` | ${data.skipped} chars skipped` : ""}\n${data.output || "(no output)"}`,
      summary: jobLine(data.job),
    }),
  });

export const shellKillContract: ToolContract<ShellKillInput, ShellKillOutput> = defineToolContract({
  name: "shell_kill",
  description: "Stops a background command started with shell (background: true).",
  inputSchema: shellKillInputSchema,
  outputSchema: shellKillOutputSchema,
  risk: "R1",
  concurrencySafe: false,
  render: (data) => ({ modelText: jobLine(data.job), summary: jobLine(data.job) }),
});

const notFound = (id: string) => ({
  ok: false as const,
  error: `NOT_FOUND: no background command '${id}'. Use shell_status to list them.`,
  code: "NOT_FOUND",
});

export function executeShellStatus(
  input: ShellStatusInput,
  jobs: ShellJobs = defaultShellJobs,
): ToolExecutionResult<ShellStatusOutput> {
  if (!input.id) return { ok: true, data: { jobs: jobs.list().map((j) => view(j)) } };
  const res = jobs.readNew(input.id, DEFAULT_READ_CHARS);
  if (!res) return notFound(input.id);
  return {
    ok: true,
    data: {
      jobs: [view(res.info)],
      output: res.text,
      nextOffset: res.nextOffset,
      skipped: res.skipped,
    },
  };
}

export function executeShellOutput(
  input: ShellOutputInput,
  jobs: ShellJobs = defaultShellJobs,
): ToolExecutionResult<ShellOutputOutput> {
  const res = jobs.read(input.id, input.sinceOffset ?? 0, input.maxChars ?? DEFAULT_READ_CHARS);
  if (!res) return notFound(input.id);
  return {
    ok: true,
    data: {
      job: view(res.info),
      output: res.text,
      nextOffset: res.nextOffset,
      skipped: res.skipped,
    },
  };
}

export async function executeShellKill(
  input: ShellKillInput,
  jobs: ShellJobs = defaultShellJobs,
): Promise<ToolExecutionResult<ShellKillOutput>> {
  const info = await jobs.kill(input.id);
  if (!info) return notFound(input.id);
  return { ok: true, data: { job: view(info) } };
}
