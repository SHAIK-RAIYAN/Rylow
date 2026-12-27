/** Default per-call cap for a tool call (the connect timeout is separate). */
export const DEFAULT_TOOL_TIMEOUT_MS = 120_000;

interface ErrorLike {
  name?: string;
  message?: string;
  code?: unknown;
  data?: { status?: unknown };
}

function asErrorLike(err: unknown): ErrorLike {
  return typeof err === "object" && err !== null ? (err as ErrorLike) : {};
}

export function isTimeoutError(err: unknown): boolean {
  const e = asErrorLike(err);
  return e.name === "TimeoutError" || e.code === "REQUEST_TIMEOUT";
}

/** The transport went away (child died, pipe closed, socket reset). */
export function isConnectionClosedError(err: unknown): boolean {
  const e = asErrorLike(err);
  if (e.code === "CONNECTION_CLOSED" || e.code === "NOT_CONNECTED") return true;
  const msg = e.message ?? "";
  return /connection closed|not connected|EPIPE|ECONNRESET|socket hang up|other side closed/i.test(
    msg,
  );
}

/** HTTP 404 on a request that carried a session id: the session expired. */
export function isSessionExpiredError(err: unknown): boolean {
  return asErrorLike(err).data?.status === 404;
}

export function toolTimeoutMs(config: { toolTimeoutMs?: number | undefined }): number {
  const v = config.toolTimeoutMs;
  return typeof v === "number" && v > 0 ? v : DEFAULT_TOOL_TIMEOUT_MS;
}

export function withTimeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Exponential backoff for reconnects: 1s, 2s, 4s ... capped. */
export class ReconnectBackoff {
  private failures = 0;
  private nextAt = 0;
  constructor(
    private readonly baseMs = 1000,
    private readonly maxMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds to wait before the next attempt is allowed (0 = go now). */
  remaining(): number {
    return Math.max(0, this.nextAt - this.now());
  }

  failed(): void {
    this.failures += 1;
    this.nextAt = this.now() + Math.min(this.maxMs, this.baseMs * 2 ** (this.failures - 1));
  }

  succeeded(): void {
    this.failures = 0;
    this.nextAt = 0;
  }
}

export type RecoveryVerdict = "retry-always" | "retry-if-idempotent" | "none";

export interface RecoverableCall<T> {
  label: string;
  toolName: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  idempotent: boolean;
  /** Makes sure a live connection exists (start or reconnect). */
  ensure: () => Promise<void>;
  /** Drops the dead connection so the next ensure() starts a fresh one. */
  invalidate: () => Promise<void>;
  /** Says whether the error means "connection is gone". */
  classify: (err: unknown) => RecoveryVerdict;
  op: (opts: { signal: AbortSignal; timeout: number }) => Promise<T>;
}

/**
 * Runs one MCP request with a per-call timeout and one reconnect.
 * A caller abort is rethrown untouched. A timeout becomes MCP_TIMEOUT.
 * A lost connection is rebuilt; the call is repeated only when that is safe.
 */
export async function runRecoverable<T>(call: RecoverableCall<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await call.ensure();
    try {
      return await call.op({
        signal: withTimeoutSignal(call.signal, call.timeoutMs),
        timeout: call.timeoutMs,
      });
    } catch (err) {
      if (call.signal?.aborted) throw err;
      if (isTimeoutError(err)) {
        throw new Error(
          `MCP_TIMEOUT: ${call.label} '${call.toolName}' timed out after ${Math.round(call.timeoutMs / 1000)}s`,
        );
      }
      const verdict = call.classify(err);
      if (verdict === "none") throw err;
      await call.invalidate();
      const safe = verdict === "retry-always" || call.idempotent;
      if (attempt === 0 && safe) continue;
      throw new Error(
        `TOOL_INTERRUPTED: connection dropped during '${call.toolName}'. It will reconnect on the next call.`,
      );
    }
  }
}

/** Connects a client and gives up after `message`'s deadline; the timer is always cleared. */
export async function connectWithTimeout(
  connect: Promise<unknown>,
  timeoutMs: number,
  message: string,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  try {
    await Promise.race([connect, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
