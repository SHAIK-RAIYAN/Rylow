import type { RiskLevel, ToolExecutionResult } from "@rylow/protocol";
import type { Orchestrator } from "../orchestrator/orchestrator.js";
import type { SqliteSessionIndex } from "../session/index-sqlite.js";
import type { SessionStore } from "../session/store.js";
import type { ToolRegistry } from "./registry.js";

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
const TOOL_OUTPUT_KEEP_CHARS = 8 * 1024;

/**
 * Caps one tool result for the model: output over 32 KB is saved in full as a session
 * artifact and replaced by its first and last 8 KB plus a pointer to the artifact.
 */
export async function capToolOutput(
  content: string,
  session: Pick<SessionStore, "saveArtifact">,
): Promise<{ content: string; artifactId?: string | undefined }> {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= TOOL_OUTPUT_INLINE_LIMIT) return { content };
  const head = content.slice(0, TOOL_OUTPUT_KEEP_CHARS);
  const tail = content.slice(-TOOL_OUTPUT_KEEP_CHARS);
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
  /** Recall index handed to tools as ctx.sessionIndex. */
  sessionIndex?: SqliteSessionIndex | undefined;
  /** Orchestrator handed to tools as ctx.orchestrator. */
  orchestrator?: Orchestrator | undefined;
}

export class ToolExecutor {
  private readonly registry: ToolRegistry;
  private readonly maxConcurrency: number;
  private readonly sessionIndex: SqliteSessionIndex | undefined;
  private readonly orchestrator: Orchestrator | undefined;

  constructor(registry: ToolRegistry, options?: ToolExecutorOptions) {
    this.registry = registry;
    this.sessionIndex = options?.sessionIndex;
    this.orchestrator = options?.orchestrator;
    this.maxConcurrency = Math.max(1, options?.maxConcurrency ?? 4);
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
  ): Promise<ExecutedToolResult[]> {
    if (calls.length === 0) return [];

    const resultsMap = new Map<string, ExecutedToolResult>();
    const groups = scheduleCalls(calls);

    for (const group of groups) {
      if (signal.aborted) {
        // Mark remaining calls as cancelled
        for (const call of group) {
          const cancelledResult: ExecutedToolResult = {
            callId: call.callId,
            name: call.name,
            ok: false,
            content: "Tool execution cancelled",
            error: "Tool execution cancelled",
            cancelled: true,
          };
          resultsMap.set(call.callId, cancelledResult);
          await onCallComplete?.(cancelledResult);
        }
        continue;
      }

      // Execute this group (a concurrent R0 batch or a single barrier call) with
      // at most maxConcurrency calls in flight. Callbacks are awaited so their
      // failures propagate instead of becoming unhandled rejections.
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < group.length) {
          const call = group[next++] as ScheduledToolCall;
          await onCallStart?.(call);
          const result = await this.executeSingle(call, session, projectRoot, signal, onCallOutput);
          resultsMap.set(call.callId, result);
          await onCallComplete?.(result);
        }
      };
      const workerCount = Math.min(this.maxConcurrency, group.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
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

    try {
      const res: ToolExecutionResult = await registered.execute(parsed.data, {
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

      const contentStr =
        typeof res.data === "string"
          ? res.data
          : res.data !== undefined
            ? JSON.stringify(res.data)
            : (res.error ?? "");
      const capped = await capToolOutput(contentStr, session);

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
      const errorMsg = (err as Error).message || String(err);
      return {
        callId: call.callId,
        name: call.name,
        ok: false,
        content: `TOOL_FAILED: ${errorMsg}`,
        error: errorMsg,
        code: "TOOL_FAILED",
      };
    }
  }
}
