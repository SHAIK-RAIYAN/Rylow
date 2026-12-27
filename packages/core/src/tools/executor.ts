import type { RiskLevel, ToolExecutionResult } from "@rylow/protocol";
import type { Orchestrator } from "../orchestrator/orchestrator.js";
import type { SqliteSessionIndex } from "../session/index-sqlite.js";
import type { SessionStore } from "../session/store.js";
import type { ToolRegistry } from "./registry.js";
import { SYNTAX_CHECKED_TOOLS, syntaxProblems } from "./syntax-gate.js";

export interface ScheduledToolCall {
  callId: string;
  name: string;
  args: unknown;
  risk: RiskLevel;
  concurrencySafe: boolean;
}

export interface ExecutedToolResult {
  callId: string;
  name: string;
  ok: boolean;
  content: string;
  error?: string | undefined;
  code?: string | undefined;
  artifactId?: string | undefined;
  cancelled?: boolean | undefined;
}

/**
 * Partitions calls: consecutive R0 concurrency-safe calls run in parallel;
 * any R1+ call or non-concurrency-safe call acts as a sequential barrier.
 */
export function scheduleCalls<T extends { risk: RiskLevel; concurrencySafe: boolean }>(
  calls: T[],
): T[][] {
  const groups: T[][] = [];
  let cur: T[] = [];

  for (const c of calls) {
    if (c.risk === "R0" && c.concurrencySafe) {
      cur.push(c);
      continue;
    }
    if (cur.length > 0) {
      groups.push(cur);
      cur = [];
    }
    groups.push([c]); // Barrier: alone, in sequential order
  }

  if (cur.length > 0) {
    groups.push(cur);
  }

  return groups;
}

/** Tool output above this many bytes is saved as an artifact and shown head + tail. */
export const TOOL_OUTPUT_INLINE_LIMIT = 32 * 1024;
const TOOL_OUTPUT_KEEP_BYTES = 8 * 1024;
/** Calls in flight at once inside one parallel group. */
export const DEFAULT_TOOL_CONCURRENCY = 8;

/** Resolves with undefined when the signal aborts, so a tool that ignores it cannot hang the run. */
function abortRace(signal: AbortSignal): { promise: Promise<undefined>; stop: () => void } {
  let onAbort: (() => void) | undefined;
  const promise = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  return {
    promise,
    stop: () => {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Caps one tool result for the model: output over 32 KB is saved in full as a session
 * artifact and replaced by its first and last 8 KB plus a pointer to the artifact.
 */
export async function capToolOutput(
  content: string,
  session: Pick<SessionStore, "saveArtifact">,
  maxBytes: number = TOOL_OUTPUT_INLINE_LIMIT,
): Promise<{ content: string; artifactId?: string | undefined }> {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= maxBytes) return { content };
  // Cut by bytes, never inside a character, so head + tail stay within the cap.
  const keep = Math.max(1, Math.floor(Math.min(TOOL_OUTPUT_KEEP_BYTES, maxBytes / 4)));
  const buf = Buffer.from(content, "utf8");
  const head = buf
    .subarray(0, keep)
    .toString("utf8")
    .replace(/\uFFFD+$/u, "");
  const tail = buf
    .subarray(buf.length - keep)
    .toString("utf8")
    .replace(/^\uFFFD+/u, "");
  let artifactId: string | undefined;
  let where: string;
  try {
    artifactId = await session.saveArtifact(content);
    where = `Full output saved as artifact ${artifactId}; use read_artifact to view it`;
  } catch (err) {
    where = `The full output could not be saved (${(err as Error).message})`;
  }
  return {
    artifactId,
    content: `${head}\n…[${bytes} bytes total; middle omitted. ${where}]…\n${tail}`,
  };
}

export interface ToolExecutorOptions {
  maxConcurrency?: number | undefined;
  /** Largest tool result kept inline, in bytes (settings.tools.maxOutputBytes). */
  maxOutputBytes?: number | undefined;
  /** Recall index handed to tools as ctx.sessionIndex. */
  sessionIndex?: SqliteSessionIndex | undefined;
  /** Orchestrator handed to tools as ctx.orchestrator. */
  orchestrator?: Orchestrator | undefined;
}

function cancelledResult(call: ScheduledToolCall): ExecutedToolResult {
  return {
    callId: call.callId,
    name: call.name,
    ok: false,
    content: "Tool execution cancelled",
    error: "Tool execution cancelled",
    cancelled: true,
  };
}

export class ToolExecutor {
  private readonly registry: ToolRegistry;
  private readonly maxConcurrency: number;
  private readonly maxOutputBytes: number;
  private readonly sessionIndex: SqliteSessionIndex | undefined;
  private readonly orchestrator: Orchestrator | undefined;

  constructor(registry: ToolRegistry, options?: ToolExecutorOptions) {
    this.registry = registry;
    this.sessionIndex = options?.sessionIndex;
    this.orchestrator = options?.orchestrator;
    this.maxConcurrency = Math.max(1, options?.maxConcurrency ?? DEFAULT_TOOL_CONCURRENCY);
    this.maxOutputBytes = Math.max(1024, options?.maxOutputBytes ?? TOOL_OUTPUT_INLINE_LIMIT);
  }

  /**
   * Executes a list of tool calls adhering to R0 parallel and R1+ barrier scheduling.
   * Results are always returned in the original call order.
   */
  async executeAll(
    calls: ScheduledToolCall[],
    session: SessionStore,
    projectRoot: string,
    signal: AbortSignal,
    onCallStart?: (call: ScheduledToolCall) => void | Promise<void>,
    onCallComplete?: (result: ExecutedToolResult) => void | Promise<void>,
    onCallOutput?: (callId: string, stream: "stdout" | "stderr", text: string) => void,
    /** Checked before each group starts; true skips the rest of the batch (recorded as cancelled). */
    shouldSkip?: () => boolean,
  ): Promise<ExecutedToolResult[]> {
    if (calls.length === 0) return [];

    const resultsMap = new Map<string, ExecutedToolResult>();
    const groups = scheduleCalls(calls);

    const cancelCall = async (call: ScheduledToolCall, why: string) => {
      const cancelledResult: ExecutedToolResult = {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: why,
        error: why,
        cancelled: true,
      };
      resultsMap.set(call.callId, cancelledResult);
      await onCallComplete?.(cancelledResult);
    };

    for (const group of groups) {
      if (signal.aborted || shouldSkip?.()) {
        const why = signal.aborted
          ? "Tool execution cancelled"
          : "Skipped: the loop guard stopped this run";
        for (const call of group) await cancelCall(call, why);
        continue;
      }

      // Execute this group (a concurrent R0 batch or a single barrier call) with
      // at most maxConcurrency calls in flight. Callbacks are awaited so their
      // failures propagate instead of becoming unhandled rejections.
      let next = 0;
      let failure: { error: unknown } | undefined;
      const worker = async (): Promise<void> => {
        while (next < group.length && !failure) {
          const call = group[next++] as ScheduledToolCall;
          try {
            if (signal.aborted) {
              await cancelCall(call, "Tool execution cancelled");
              continue;
            }
            await onCallStart?.(call);
            const result = await this.executeSingle(
              call,
              session,
              projectRoot,
              signal,
              onCallOutput,
            );
            resultsMap.set(call.callId, result);
            await onCallComplete?.(result);
          } catch (error) {
            // A failing callback stops the group: no new calls start after it.
            failure ??= { error };
          }
        }
      };
      const workerCount = Math.min(this.maxConcurrency, group.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (failure) throw failure.error;
    }

    // Return in original call order
    return calls.map((c) => {
      const res = resultsMap.get(c.callId);
      if (res) return res;
      return {
        callId: c.callId,
        name: c.name,
        ok: false,
        content: "Tool execution missing",
        error: "Tool execution missing",
      };
    });
  }

  private async executeSingle(
    call: ScheduledToolCall,
    session: SessionStore,
    projectRoot: string,
    signal: AbortSignal,
    onCallOutput?: (callId: string, stream: "stdout" | "stderr", text: string) => void,
  ): Promise<ExecutedToolResult> {
    if (signal.aborted) {
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: "Tool execution cancelled",
        error: "Tool execution cancelled",
        cancelled: true,
      };
    }

    const registered = this.registry.get(call.name);
    if (!registered) {
      const nearest = this.registry.findNearestNames(call.name);
      const hint = nearest.length > 0 ? ` Did you mean: ${nearest.join(", ")}?` : "";
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: `TOOL_UNKNOWN: Unknown tool "${call.name}".${hint}`,
        error: `Unknown tool "${call.name}"`,
        code: "TOOL_UNKNOWN",
      };
    }

    // Validate input schema with Zod
    const parsed = registered.contract.inputSchema.safeParse(call.args);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
        .join("; ");
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: `TOOL_INVALID_INPUT: ${issues}`,
        error: `Invalid input for ${call.name}: ${issues}`,
        code: "TOOL_INVALID_INPUT",
      };
    }

    const raced = abortRace(signal);
    try {
      const run: Promise<ToolExecutionResult> = registered.execute(parsed.data, {
        session,
        signal,
        callId: call.callId,
        projectRoot,
        sessionIndex: this.sessionIndex,
        orchestrator: this.orchestrator,
        onOutput: onCallOutput
          ? (stream, text) => onCallOutput(call.callId, stream, text)
          : undefined,
      });
      // A tool that ignores the signal keeps running, but the run no longer waits for it.
      run.catch(() => undefined);
      const res = await Promise.race([run, raced.promise]);
      if (res === undefined) return cancelledResult(call);

      const contentStr =
        typeof res.data === "string"
          ? res.data
          : res.data !== undefined
            ? JSON.stringify(res.data)
            : (res.error ?? "");
      let capped = await capToolOutput(contentStr, session, this.maxOutputBytes);
      if (res.ok && SYNTAX_CHECKED_TOOLS.has(call.name)) {
        // A broken file is reported in the same result, so the model fixes it in its next step.
        const problems = await syntaxProblems(projectRoot, call.name, call.args);
        if (problems.length > 0) {
          capped = {
            ...capped,
            content: [
              capped.content,
              "",
              "SYNTAX_CHECK: the file you wrote has a problem. Fix it now.",
              ...problems,
            ].join("\n"),
          };
        }
      }

      return {
        callId: call.callId,
        name: call.name,
        ok: res.ok,
        content: capped.content,
        error: res.error,
        code: res.code,
        artifactId: capped.artifactId ?? res.artifactId,
      };
    } catch (err: unknown) {
      if (signal.aborted) return cancelledResult(call);
      const errorMsg = (err as Error | null | undefined)?.message || String(err);
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: `TOOL_FAILED: ${errorMsg}`,
        error: errorMsg,
        code: "TOOL_FAILED",
      };
    } finally {
      raced.stop();
    }
  }
}
