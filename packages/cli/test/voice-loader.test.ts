import { afterEach, describe, expect, it } from "vitest";
import { loadVoice, resetVoiceLoaderForTests } from "../src/runtime/voice-loader.js";

afterEach(() => resetVoiceLoaderForTests());

describe("voice loader", () => {
  it("returns a plain unavailable result when the voice module cannot be loaded", async () => {
    const r = await loadVoice(async () => {
      throw Object.assign(new Error("Cannot find module '@rylow/voice'\nRequire stack: ..."), {
        code: "ERR_MODULE_NOT_FOUND",
      });
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("Voice input could not be loaded: Cannot find module '@rylow/voice'");
      expect(r.hint).toMatch(/optional/);
    }
  });

  it("loads the real module without touching native code, and caches it", async () => {
    const a = await loadVoice();
    expect(a.ok).toBe(true);
    if (a.ok) {
      expect(typeof a.voice.createVoiceSession).toBe("function");
      expect(typeof a.voice.voiceStatusAsync).toBe("function");
      expect(typeof a.voice.ensureModels).toBe("function");
    }
    expect(await loadVoice()).toBe(a);
  });

  it("voiceStatus reports (not throws) when native pieces are missing", async () => {
    const r = await loadVoice();
    if (!r.ok) throw new Error("voice should load");
    const st = await r.voice.voiceStatusAsync({ modelsDir: "Z:/definitely/not/here" });
    expect(st.models.allInstalled).toBe(false);
    expect(st.ready).toBe(false);
    expect(st.reasons.length).toBeGreaterThan(0);
    expect(typeof st.runtime.sherpa).toBe("boolean");
  });
});
