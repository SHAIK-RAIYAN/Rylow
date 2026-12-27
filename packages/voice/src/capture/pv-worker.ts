// Capture thread for @picovoice/pvrecorder-node. Its read call blocks until a frame is
// ready, so it must never run on the app's main thread. Plain Node worker_threads:
// keep this file free of TypeScript-only runtime syntax (it runs under type stripping).

import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);
const port = parentPort;
const { deviceIndex, frameLength } = workerData as { deviceIndex: number; frameLength: number };
let stopping = false;

port?.on("message", (m: unknown) => {
  if (m === "stop") stopping = true;
});

function fail(code: string, message: string): void {
  port?.postMessage({ type: "error", code, message });
}

let recorder: { start(): void; stop(): void; release(): void; readSync(): Int16Array } | undefined;
try {
  const mod = require("@picovoice/pvrecorder-node") as {
    PvRecorder: new (
      frame: number,
      device: number,
      buffered?: number,
    ) => NonNullable<typeof recorder>;
  };
  recorder = new mod.PvRecorder(frameLength, deviceIndex, 20);
  recorder.start();
} catch (e) {
  const err = e as Error;
  const missing =
    /Cannot find (module|package)|ERR_DLOPEN|invalid ELF|not a valid Win32|dlopen/i.test(
      err.message,
    );
  fail(missing ? "MODULE" : "OPEN", err.message);
  process.exit(0);
}

port?.postMessage({ type: "started" });
try {
  while (!stopping) {
    // Yield first so a "stop" message is seen between the (blocking) reads.
    await new Promise<void>((r) => setImmediate(r));
    if (stopping) break;
    const pcm = (recorder as NonNullable<typeof recorder>).readSync();
    // copy: the library reuses nothing, but the buffer must be transferable
    const copy = new Int16Array(pcm);
    port?.postMessage({ type: "frame", buf: copy.buffer }, [copy.buffer]);
  }
} catch (e) {
  fail("READ", (e as Error).message);
} finally {
  try {
    recorder?.stop();
  } catch {
    /* already stopped */
  }
  try {
    recorder?.release();
  } catch {
    /* already released */
  }
  port?.postMessage({ type: "stopped" });
  // An open message port keeps a worker thread alive: close it so the thread can exit.
  port?.close();
}
