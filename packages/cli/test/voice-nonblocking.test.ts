import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const spawnSyncMock = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("spawnSync on the interactive voice path blocks the UI (UX2-V12)");
  }),
);
vi.mock("node:child_process", async (orig) => {
  const actual = await orig<typeof import("node:child_process")>();
  return { ...actual, spawnSync: spawnSyncMock, execFileSync: spawnSyncMock };
});

const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

describe("voice status never blocks the UI (UX2-V12)", () => {
  it("the real status probe resolves without spawnSync/execFileSync", async () => {
    const { loadVoice } = await import("../src/runtime/voice-loader.js");
    const r = await loadVoice();
    if (!r.ok) throw new Error("voice should load");
    r.voice.resetProbeCache();
    const st = await r.voice.voiceStatusAsync({ modelsDir: "Z:/definitely/not/here" });
    expect(st.recorder.candidates.length).toBeGreaterThan(0);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it("controller and doctor call only the async status", () => {
    for (const f of ["controller.ts", "doctor.ts"]) {
      const text = src(`../src/interactive/voice/${f}`);
      expect(text).not.toMatch(/\.voiceStatus\(/);
      expect(text).not.toMatch(/spawnSync|execFileSync|probeRecorders\(|listInputDevices\(/);
    }
  });
});
