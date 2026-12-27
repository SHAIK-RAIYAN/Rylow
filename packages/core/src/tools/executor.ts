import type { RiskLevel, ToolContract, ToolExecutionResult, ToolImagePart } from "@rylow/protocol";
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
  /** Images from the tool (read_file). Attach as image parts only for vision models. */
  images?: ToolImagePart[] | undefined;
  /** One-line summary from the tool's render(), for the UI card. */
  summary?: string | undefined;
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

/** The single budget for one tool result: output above this many bytes is spilled. */
export const TOOL_OUTPUT_INLINE_LIMIT = 32 * 1024;
/** How much of a spilled result stays in context (the rest is paged with read_artifact). */
export const TOOL_OUTPUT_SHOWN_BYTES = 16 * 1024;
/** Share of the budget kept from the start; the rest is kept from the end (errors land last). */
const TOOL_OUTPUT_HEAD_SHARE = 0.3;
/** Room for the omission marker so head + marker + tail stays inside the budget. */
const TOOL_OUTPUT_MARKER_BYTES = 400;

/** Largest prefix of `buf` that is at most `n` bytes and ends on a whole UTF-8 character. */
function safeHead(buf: Buffer, n: number): string {
  let end = Math.min(n, buf.length);
  while (end > 0 && end < buf.length && ((buf[end] as number) & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

/** Largest suffix of `buf` that is at most `n` bytes and starts on a whole UTF-8 character. */
function safeTail(buf: Buffer, n: number): string {
  let start = Math.max(0, buf.length - n);
  while (start < buf.length && ((buf[start] as number) & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

/**
 * Caps one tool result for the model with one budget: output over 32 KB is saved in full as a
 * session artifact and replaced by 16 KB: the first 30% and last 70% (cut at line
 * boundaries) plus a pointer that says how to page the rest.
 */
export async function capToolOutput(
  content: string,
  session: Pick<SessionStore, "saveArtifact">,
): Promise<{ content: string; artifactId?: string | undefined }> {
  const buf = Buffer.from(content, "utf8");
  const bytes = buf.length;
  if (bytes <= TOOL_OUTPUT_INLINE_LIMIT) return { content };
  const room = TOOL_OUTPUT_SHOWN_BYTES - TOOL_OUTPUT_MARKER_BYTES;
  let head = safeHead(buf, Math.floor(room * TOOL_OUTPUT_HEAD_SHARE));
  let tail = safeTail(buf, Math.floor(room * (1 - TOOL_OUTPUT_HEAD_SHARE)));
  const headNl = head.lastIndexOf("\n");
  if (headNl > head.length / 2) head = head.slice(0, headNl);
  const tailNl = tail.indexOf("\n");
  if (tailNl !== -1 && tailNl < tail.length / 2) tail = tail.slice(tailNl + 1);
  const totalLines = content.split("\n").length;
  const headLines = head.split("\n").length;
  const tailLines = tail.split("\n").length;
  let artifactId: string | undefined;
  let where: string;
  try {
    artifactId = await session.saveArtifact(content);
    where = `Full output (${totalLines} lines) saved as artifact ${artifactId}; read_artifact with offset ${headLines + 1} pages the omitted part (lines ${headLines + 1}-${totalLines - tailLines})`;
  } catch (err) {
    where = `The full output could not be saved (${(err as Error).message})`;
  }
  return {
    artifactId,
    content: `${head}\n…[${bytes} bytes total; middle omitted. ${where}]…\n${tail}`,
  };
}

/** Runs the tool's render(); a render bug falls back to the JSON form instead of failing the call. */
function renderResult(
  contract: ToolContract,
  res: ToolExecutionResult,
): { modelText: string; summary?: string | undefined } | undefined {
  if (!contract.render || res.data === undefined || typeof res.data === "string") return undefined;
  try {
    return contract.render(res.data, { ok: res.ok, error: res.error });
  } catch {
    return undefined;
  }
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

      const rendered = renderResult(registered.contract, res);
      const contentStr =
        rendered?.modelText ??
        (typeof res.data === "string"
          ? res.data
          : res.data !== undefined
            ? JSON.stringify(res.data)
            : (res.error ?? ""));
      const capped = await capToolOutput(contentStr, session);

      return {
        callId: call.callId,
        name: call.name,
        ok: res.ok,
        content: capped.content,
        error: res.error,
        code: res.code,
        artifactId: capped.artifactId ?? res.artifactId,
        ...(rendered?.summary ? { summary: rendered.summary } : {}),
        ...(res.images && res.images.length > 0 ? { images: res.images } : {}),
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
