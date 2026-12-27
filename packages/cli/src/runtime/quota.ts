import {
  type CredentialManager,
  defaultCredentialManager,
  fetchOpenRouterKeyInfo,
  formatKeyQuota,
  providerOfRef,
} from "@rylow/ai";

/**
 * What is left of a free or capped key, for the status line. Only numbers an API returned are
 * shown (OpenRouter GET /api/v1/key); nothing is guessed. The key is asked about at most once
 * per turn (the app calls refresh() when a turn ends or the model changes) and never on render.
 */
export class QuotaTracker {
  private text: string | undefined;
  private inflight: Promise<void> | undefined;
  private lastAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly options: {
      /** The active model ref; the provider decides whether there is anything to ask. */
      getModel: () => string;
      onUpdate: (text: string | undefined) => void;
      fetchFn?: typeof fetch | undefined;
      credentialManager?: CredentialManager | undefined;
      now?: (() => number) | undefined;
      /** Calls closer together than this reuse the last answer (a burst is one refresh). */
      minIntervalMs?: number | undefined;
    },
  ) {}

  /** The text last shown, or undefined. */
  current(): string | undefined {
    return this.text;
  }

  /** Looks the quota up again unless it was looked up a moment ago. Never throws. */
  refresh(): Promise<void> {
    const now = (this.options.now ?? Date.now)();
    const provider = providerOfRef(this.options.getModel());
    if (provider !== "openrouter") {
      this.set(undefined);
      return Promise.resolve();
    }
    if (this.inflight) return this.inflight;
    if (now - this.lastAt < (this.options.minIntervalMs ?? 5000)) return Promise.resolve();
    this.lastAt = now;
    const cm = this.options.credentialManager ?? defaultCredentialManager;
    this.inflight = (async () => {
      try {
        const key = (await cm.resolve("openrouter"))?.value;
        if (!key) return this.set(undefined);
        const info = await fetchOpenRouterKeyInfo({ apiKey: key, fetchFn: this.options.fetchFn });
        // A failed lookup keeps what was shown (stale beats a flicker).
        if (info) this.set(formatKeyQuota(info));
      } catch {
        // Quota is a nicety: a failure must never reach the person.
      } finally {
        this.inflight = undefined;
      }
    })();
    return this.inflight;
  }

  private set(text: string | undefined): void {
    if (text === this.text) return;
    this.text = text;
    this.options.onUpdate(text);
  }
}
