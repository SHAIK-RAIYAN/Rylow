import process from "node:process";

export type PerfValue = string | number | boolean;

export interface PerfStage {
  name: string;
  durationMs: number;
  startOffsetMs: number;
  meta?: Record<string, PerfValue> | undefined;
}

export interface PerfSummary {
  totalMs: number;
  stages: PerfStage[];
  marks: Record<string, number>;
  counters: Record<string, number>;
  meta: Record<string, PerfValue>;
  slowestStages: PerfStage[];
}

const FORBIDDEN_KEY_RE =
  /(secret|token|key|password|auth|header|prompt|content|body|cookie|credential)/i;
const SAFE_META_KEYS = new Set([
  "provider",
  "model",
  "mode",
  "cacheUsed",
  "cachedInputTokens",
  "inputTokens",
  "outputTokens",
  "systemTokens",
  "toolTokens",
  "toolBytes",
  "toolCount",
  "repoMapFiles",
  "repoMapStale",
  "repoMapTimedOut",
  "repoMapSkipped",
  "fastPath",
  "retryCount",
  "retryWaitMs",
  "chunkCount",
  "maxStreamGapMs",
  "httpHeadersMs",
  "firstBodyChunkMs",
  "firstEventMs",
  "firstReasoningMs",
  "firstTextDeltaMs",
  "firstRenderMs",
  "status",
]);

function round2(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function sanitizeValue(v: PerfValue): PerfValue {
  if (typeof v === "number") return Number.isFinite(v) ? round2(v) : 0;
  if (typeof v === "boolean") return v;
  // Cap string metadata length and drop whitespace-heavy payloads so no prompt/file leaks.
  return String(v)
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 80);
}

function sanitizeMeta(
  meta: Record<string, PerfValue> | undefined,
): Record<string, PerfValue> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, PerfValue> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(meta)) {
    if (!SAFE_META_KEYS.has(k) && FORBIDDEN_KEY_RE.test(k)) continue;
    clean[k] = sanitizeValue(v);
    hasAny = true;
  }
  return hasAny ? clean : undefined;
}

/** True when opt-in monotonic performance diagnostics should be collected/printed. */
export function isPerfDebugEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RYLOW_DEBUG_PERF === "1";
}

/**
 * Lightweight monotonic performance tracer using performance.now().
 * When disabled, recording operations return immediately with negligible overhead.
 * Strictly forbids recording secrets, prompts, file contents, or request headers.
 */
export class PerfTrace {
  readonly enabled: boolean;
  readonly originMs: number;
  private readonly stages: PerfStage[] = [];
  private readonly marks: Record<string, number> = {};
  private readonly counters: Record<string, number> = {};
  private readonly meta: Record<string, PerfValue> = {};

  constructor(enabled: boolean = isPerfDebugEnabled()) {
    this.enabled = enabled;
    this.originMs = performance.now();
  }

  mark(name: string): number {
    if (!this.enabled) return 0;
    const offset = round2(performance.now() - this.originMs);
    this.marks[name] = offset;
    return offset;
  }

  startTimer(name: string, meta?: Record<string, PerfValue>): () => number {
    if (!this.enabled) return () => 0;
    const t0 = performance.now();
    const startOffsetMs = round2(t0 - this.originMs);
    return () => {
      const durationMs = round2(performance.now() - t0);
      const clean = sanitizeMeta(meta);
      this.stages.push({
        name,
        durationMs,
        startOffsetMs,
        ...(clean ? { meta: clean } : {}),
      });
      return durationMs;
    };
  }

  async measure<T>(
    name: string,
    fn: () => T | Promise<T>,
    meta?: Record<string, PerfValue>,
  ): Promise<T> {
    if (!this.enabled) return fn();
    const stop = this.startTimer(name, meta);
    try {
      return await fn();
    } finally {
      stop();
    }
  }

  recordDuration(
    name: string,
    durationMs: number,
    meta?: Record<string, PerfValue>,
    startOffsetMs?: number,
  ): void {
    if (!this.enabled) return;
    const clean = sanitizeMeta(meta);
    this.stages.push({
      name,
      durationMs: round2(durationMs),
      startOffsetMs: round2(startOffsetMs ?? performance.now() - this.originMs),
      ...(clean ? { meta: clean } : {}),
    });
  }

  setCounter(name: string, value: number): void {
    if (!this.enabled) return;
    this.counters[name] = Number.isFinite(value) ? round2(value) : 0;
  }

  incCounter(name: string, delta = 1): void {
    if (!this.enabled) return;
    this.counters[name] = round2((this.counters[name] ?? 0) + delta);
  }

  setMeta(key: string, value: PerfValue): void {
    if (!this.enabled) return;
    if (!SAFE_META_KEYS.has(key) && FORBIDDEN_KEY_RE.test(key)) return;
    this.meta[key] = sanitizeValue(value);
  }

  summary(slowestLimit = 5): PerfSummary {
    const totalMs = round2(performance.now() - this.originMs);
    const slowestStages = [...this.stages]
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, slowestLimit);
    return {
      totalMs,
      stages: [...this.stages],
      marks: { ...this.marks },
      counters: { ...this.counters },
      meta: { ...this.meta },
      slowestStages,
    };
  }

  formatReport(label: string): string {
    const s = this.summary();
    const metaParts = Object.entries(s.meta).map(([k, v]) => `${k}=${String(v)}`);
    const counterParts = Object.entries(s.counters).map(([k, v]) => `${k}=${String(v)}`);
    const slowParts = s.slowestStages.map((st) => `${st.name}:${st.durationMs}ms`);
    const lines = [`[perf:${label}] total=${s.totalMs}ms`];
    if (metaParts.length > 0) lines.push(`  meta: ${metaParts.join(" ")}`);
    if (counterParts.length > 0) lines.push(`  metrics: ${counterParts.join(" ")}`);
    if (slowParts.length > 0) lines.push(`  slowest: ${slowParts.join(", ")}`);
    const stageParts = s.stages.map((st) => `${st.name}=${st.durationMs}ms`);
    if (stageParts.length > 0) lines.push(`  stages: ${stageParts.join(" ")}`);
    return `${lines.join("\n")}\n`;
  }
}
