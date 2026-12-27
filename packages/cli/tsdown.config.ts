import { readFileSync } from "node:fs";
import { defineConfig } from "tsdown";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    index: "src/index.ts",
    // Voice workers run in their own process/thread, so they are separate files next to
    // the lazily loaded voice chunk (see packages/voice/src/workers.ts).
    "voice-engine-worker": "../voice/src/engine/worker.ts",
    "voice-capture-worker": "../voice/src/capture/pv-worker.ts",
  },
  format: ["esm"],
  // Smaller install: about half the size. Error names checked at runtime are set explicitly, not class names.
  minify: true,
  clean: true,
  define: {
    __RYLOW_VERSION__: JSON.stringify(pkg.version),
  },
  dts: false,
  deps: {
    alwaysBundle: [/^@rylow\//],
    // Optional native module, loaded lazily; the CLI falls back to the
    // credentials file when it is missing (DECISIONS.md DEC-0099).
    neverBundle: ["@napi-rs/keyring", "sherpa-onnx-node", "@picovoice/pvrecorder-node"],
  },
  banner: {
    js: "#!/usr/bin/env node",
  },
});
