/**
 * In-memory circuit breaker per provider/model. A model that just failed with a
 * rate limit, overload or quota error is skipped for a cooldown, so a dead primary
 * does not cost a full retry ladder on every turn once fallbacks are configured.
 * Shared by every request in the process (subagents run in parallel).
 */

/** Cooldown when the provider gave no hint. */
export const BREAKER_DEFAULT_COOLDOWN_MS = 30_000;
/** Cooldown after a quota / billing failure. */
export const BREAKER_QUOTA_COOLDOWN_MS = 10 * 60_000;
/** Longest cooldown taken from a provider hint. */
export const BREAKER_MAX_COOLDOWN_MS = 10 * 60_000;

export class CircuitBreaker {
  private readonly openUntil = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Opens the breaker for `key` for `cooldownMs` (never shortens an open one). */
  trip(key: string, cooldownMs: number = BREAKER_DEFAULT_COOLDOWN_MS): void {
    const until = this.now() + Math.min(Math.max(cooldownMs, 0), BREAKER_MAX_COOLDOWN_MS);
    const current = this.openUntil.get(key) ?? 0;
    if (until > current) this.openUntil.set(key, until);
  }

  /** True while `key` is cooling down. The first call after the cooldown is the probe. */
  isOpen(key: string): boolean {
    const until = this.openUntil.get(key);
    if (until === undefined) return false;
    if (this.now() >= until) {
      this.openUntil.delete(key);
      return false;
    }
    return true;
  }

  /** A successful request closes the breaker at once. */
  success(key: string): void {
    this.openUntil.delete(key);
  }

  reset(): void {
    this.openUntil.clear();
  }
}

/** Process-wide breaker used when a caller passes none. */
export const sharedBreaker = new CircuitBreaker();
