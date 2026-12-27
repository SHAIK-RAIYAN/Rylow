import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The caller's abort signal for the tool call in progress. Backends read it where they
 * start a process or a request, so Ctrl+C reaches them without changing every signature.
 */
const store = new AsyncLocalStorage<AbortSignal | undefined>();

export function withSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  return store.run(signal, fn);
}

export function currentSignal(): AbortSignal | undefined {
  return store.getStore();
}

/** Caller signal plus a timeout, whichever comes first. */
export function signalWithTimeout(timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  const caller = currentSignal();
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}
