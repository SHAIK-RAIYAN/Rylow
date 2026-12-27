import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest } from "./types.js";

/** Same bounds and smoothing as the context estimator (core/context/estimator.ts). */
const MIN_FACTOR = 0.6;
const MAX_FACTOR = 2.0;

function defaultFile(): string {
  const home = process.env.RYLOW_HOME
    ? path.resolve(process.env.RYLOW_HOME)
    : path.join(os.homedir(), ".rylow");
  return path.join(home, "cache", "calibration.json");
}

/**
 * Per-model factor that turns the offline token estimate into the provider's real count.
 * Learned from real usage (`update`), kept across sessions in `$RYLOW_HOME/cache/calibration.json`.
 * Read it with `get(ref)` and pass it as `calibration` to the context estimator / budgeter.
 * File problems never throw: a missing or unreadable file means factor 1.0.
 */
export class CalibrationStore {
  private factors: Record<string, number> | undefined;
  private dirty = false;

  constructor(private readonly filePath: string = defaultFile()) {}

  private load(): Record<string, number> {
    if (this.factors) return this.factors;
    this.factors = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { factors?: unknown };
      if (raw && typeof raw.factors === "object" && raw.factors !== null) {
        for (const [k, v] of Object.entries(raw.factors as Record<string, unknown>)) {
          if (typeof v === "number" && Number.isFinite(v)) {
            this.factors[k] = Math.min(Math.max(v, MIN_FACTOR), MAX_FACTOR);
          }
        }
      }
    } catch {
      // No file yet, or unreadable: start at 1.0.
    }
    return this.factors;
  }

  /** Current factor for a model ref (1.0 when nothing was learned yet). */
  get(modelRef: string): number {
    return this.load()[modelRef] ?? 1;
  }

  /**
   * Folds one observation in: `actualTokens` is the provider's count for a prompt the
   * estimator (run with factor 1.0) put at `rawEstimate`. Returns the new factor.
   */
  update(modelRef: string, rawEstimate: number, actualTokens: number): number {
    const factors = this.load();
    if (rawEstimate <= 0 || actualTokens <= 0) return factors[modelRef] ?? 1;
    const current = factors[modelRef] ?? 1;
    const next = Math.min(
      Math.max(0.8 * current + 0.2 * (actualTokens / rawEstimate), MIN_FACTOR),
      MAX_FACTOR,
    );
    factors[modelRef] = next;
    this.dirty = true;
    return next;
  }

  /** Writes changes to disk (atomic rename). Failures are ignored: calibration is a hint. */
  save(): void {
    if (!this.dirty || !this.factors) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, factors: this.factors }, null, 2), "utf8");
      fs.renameSync(tmp, this.filePath);
      this.dirty = false;
    } catch {
      // Not writable: keep the in-memory value for this process.
    }
  }
}

/** Offline estimate of a request's prompt tokens (factor 1.0), supplied by the context layer. */
export type PromptEstimator = (req: NormalizedRequest) => number;

export interface TokenCountResult {
  tokens: number;
  /** True when the provider counted; false when this is the calibrated estimate. */
  exact: boolean;
}

/**
 * Prompt size of a request: the provider's own count when the client has one (Anthropic,
 * Gemini), otherwise `estimate(req)` scaled by the model's learned factor. A failing
 * provider call falls back to the estimate. An exact count also feeds the calibration.
 */
export async function countPromptTokens(
  client: ModelClient,
  req: NormalizedRequest,
  estimate: PromptEstimator,
  calibration?: CalibrationStore | undefined,
): Promise<TokenCountResult> {
  const ref = req.model.ref ?? req.model.id;
  const raw = estimate(req);
  if (client.countTokens) {
    try {
      const tokens = await client.countTokens(req);
      calibration?.update(ref, raw, tokens);
      return { tokens, exact: true };
    } catch {
      // Endpoint down or rate limited: use the estimate.
    }
  }
  return { tokens: Math.ceil(raw * (calibration?.get(ref) ?? 1)), exact: false };
}
