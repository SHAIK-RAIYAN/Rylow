import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { redactSecrets } from "./redact.js";

/**
 * Append-only audit log: one JSON object per line in `<dir>/<YYYY-MM-DD>.jsonl`.
 * It records decisions (approvals, denials, policy asks, sandbox fallbacks, refused env,
 * blocked egress), never file contents. Strings are redacted and cut to 300 chars. A day's
 * file rolls over to `<date>.1.jsonl`, `<date>.2.jsonl` ... at `maxFileBytes`; files older
 * than `retentionDays` are deleted. The library default is OFF; the CLI turns it on from
 * `audit.enabled` (default true).
 */

export interface AuditEvent {
  type: string;
  [key: string]: unknown;
}

export interface AuditOptions {
  enabled: boolean;
  dir?: string | undefined;
  maxFileBytes?: number | undefined;
  retentionDays?: number | undefined;
  /** Test seam. */
  now?: (() => Date) | undefined;
}

const MAX_STRING = 300;

let config: {
  enabled: boolean;
  dir: string;
  maxFileBytes: number;
  retentionDays: number;
  now: () => Date;
} = {
  enabled: false,
  dir: "",
  maxFileBytes: 5 * 1024 * 1024,
  retentionDays: 30,
  now: () => new Date(),
};
let queue: Promise<void> = Promise.resolve();
let pruned = false;

export function configureAudit(options: AuditOptions): void {
  config = {
    enabled: options.enabled,
    dir: options.dir ?? path.join(os.homedir(), ".rylow", "audit"),
    maxFileBytes: options.maxFileBytes ?? 5 * 1024 * 1024,
    retentionDays: options.retentionDays ?? 30,
    now: options.now ?? (() => new Date()),
  };
  pruned = false;
}

function clean(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    const red = redactSecrets(value);
    return red.length > MAX_STRING ? `${red.slice(0, MAX_STRING)}…` : red;
  }
  if (Array.isArray(value))
    return depth > 3 ? [] : value.slice(0, 20).map((v) => clean(v, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 3) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = clean(v, depth + 1);
    }
    return out;
  }
  return value;
}

async function pickFile(dir: string, day: string, maxBytes: number): Promise<string> {
  for (let n = 0; n < 1000; n++) {
    const file = path.join(dir, n === 0 ? `${day}.jsonl` : `${day}.${n}.jsonl`);
    try {
      const st = await fs.stat(file);
      if (st.size < maxBytes) return file;
    } catch {
      return file; // does not exist yet
    }
  }
  return path.join(dir, `${day}.overflow.jsonl`);
}

async function prune(dir: string, retentionDays: number, now: Date): Promise<void> {
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  try {
    for (const name of await fs.readdir(dir)) {
      const m = /^(\d{4}-\d{2}-\d{2})(?:\.\w+)?\.jsonl$/.exec(name);
      if (m?.[1] && Date.parse(`${m[1]}T00:00:00Z`) < cutoff) {
        await fs.rm(path.join(dir, name), { force: true });
      }
    }
  } catch {
    // best effort
  }
}

/** Appends one event. Never throws and never blocks the caller. */
export function auditLog(event: AuditEvent): void {
  if (!config.enabled) return;
  const cfg = config;
  queue = queue
    .then(async () => {
      const now = cfg.now();
      const line = `${JSON.stringify({ ts: now.toISOString(), ...(clean(event) as object) })}\n`;
      await fs.mkdir(cfg.dir, { recursive: true, mode: 0o700 });
      if (!pruned) {
        pruned = true;
        await prune(cfg.dir, cfg.retentionDays, now);
      }
      const file = await pickFile(cfg.dir, now.toISOString().slice(0, 10), cfg.maxFileBytes);
      await fs.appendFile(file, line, { encoding: "utf8", mode: 0o600 });
    })
    .catch(() => {});
}

/** Resolves when every queued event is written (tests, shutdown). */
export function flushAudit(): Promise<void> {
  return queue;
}

/** Deny hook for the egress proxy. */
export function egressDenyHook(host: string, reason: string): void {
  auditLog({ type: "egress_denied", host, reason });
}
