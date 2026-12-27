import type { PerfTrace } from "@rylow/protocol";
import type { NormalizedRequest } from "./types.js";

const requestPerfMap = new WeakMap<NormalizedRequest, PerfTrace>();

/** Associates an opt-in PerfTrace collector with a request without mutating wire JSON. */
export function attachRequestPerf(req: NormalizedRequest, perf: PerfTrace | undefined): void {
  if (perf?.enabled) {
    requestPerfMap.set(req, perf);
  }
}

/** Returns the PerfTrace attached to a request, if enabled. */
export function getRequestPerf(req: NormalizedRequest): PerfTrace | undefined {
  return requestPerfMap.get(req);
}
