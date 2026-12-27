import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// Plain JavaScript (with native.d.ts): the engine and capture workers import it and run
// straight from source under Node's type stripping, which does not map .js to .ts.

/**
 * Where the native speech modules (sherpa-onnx-node, @picovoice/pvrecorder-node) are installed
 * on demand: `<Rylow home>/voice-runtime/node_modules`. `RYLOW_VOICE_RUNTIME_DIR` overrides it
 * (tests). The child processes inherit the environment, so they resolve the same directory.
 */
export function runtimeDir(env = process.env, home = os.homedir()) {
  if (env.RYLOW_VOICE_RUNTIME_DIR) return path.resolve(env.RYLOW_VOICE_RUNTIME_DIR);
  const rylowHome = env.RYLOW_HOME ? path.resolve(env.RYLOW_HOME) : path.join(home, ".rylow");
  return path.join(rylowHome, "voice-runtime");
}

function runtimeRequire() {
  return createRequire(path.join(runtimeDir(), "package.json"));
}

/** Resolves a native module: the on-demand runtime directory first, then the normal lookup (dev). */
export function resolveNative(name) {
  for (const req of [runtimeRequire(), createRequire(import.meta.url)]) {
    try {
      return req.resolve(name);
    } catch {
      // try the next place
    }
  }
  return undefined;
}

/** Loads a native module from the runtime directory, else from the normal lookup. Throws when neither has it. */
export function loadNative(name) {
  const runtime = runtimeRequire();
  let found = false;
  try {
    runtime.resolve(name);
    found = true;
  } catch {
    // not installed on demand
  }
  // A module that is there but fails to load (wrong binary) must surface its own error.
  return (found ? runtime : createRequire(import.meta.url))(name);
}
