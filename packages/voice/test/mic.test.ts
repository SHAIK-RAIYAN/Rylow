// Real microphone check. Runs only with RYLOW_VOICE_MIC_TEST=1 and a microphone attached.
import { describe, expect, it } from "vitest";
import { listInputDevices, probeRecorders } from "../src/capture/probe.js";
import { PvRecorder } from "../src/capture/pvrecorder.js";

const enabled = process.env.RYLOW_VOICE_MIC_TEST === "1";

describe.skipIf(!enabled)("real microphone through the built-in recorder", () => {
  it("lists devices, delivers 100 ms frames and stops quickly", async () => {
    expect(probeRecorders().find((p) => p.kind === "pvrecorder")?.available).toBe(true);
    const devices = listInputDevices({ prefer: "pvrecorder" });
    expect(devices?.devices.length).toBeGreaterThan(0);
    const rec = new PvRecorder();
    let frames = 0;
    let length = 0;
    await rec.start({
      onFrame: (f) => {
        frames++;
        length = f.length;
      },
      onError: () => {},
    });
    await new Promise((r) => setTimeout(r, 800));
    const t0 = Date.now();
    await rec.stop();
    expect(Date.now() - t0).toBeLessThan(600);
    expect(frames).toBeGreaterThan(3);
    expect(length).toBe(1600);
  }, 20_000);
});
