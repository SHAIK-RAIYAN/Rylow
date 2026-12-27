import { isScopeForbidden } from "@rylow/core";
import { DEFAULT_SETTINGS, settingsSchema } from "@rylow/protocol";
import { describe, expect, it, vi } from "vitest";
import { createSettingsService, optionsOf } from "../src/interactive/settings/index.js";
import { modelDenial } from "../src/interactive/settings/service.js";
import { parseTerms } from "../src/interactive/voice/settings.js";
import { readUserSettings } from "../src/runtime/settings-io.js";
import { useHarness } from "./commands/harness.js";
import { makeRig } from "./helpers/voice-fakes.js";

const h = useHarness();

async function setup() {
  const rt = await h.boot();
  const st = h.stateFor(rt, []);
  const service = createSettingsService({
    state: st,
    settings: rt.settings,
    workspaceRoot: rt.workspaceRoot,
    rylowHome: h.home(),
    runCommand: async () => undefined,
    openFile: async () => undefined,
    readText: async () => null,
    readSecret: async () => null,
    invalidate: () => undefined,
  });
  return { rt, st, settings: rt.settings, service };
}

describe("voice settings schema", () => {
  it("defaults: off until setup, hold to talk, local engine, standard, English, correction on", () => {
    expect(DEFAULT_SETTINGS.voice).toEqual({
      enabled: false,
      holdToTalk: true,
      engine: "local",
      profile: "standard",
      language: "en",
      device: "",
      correction: true,
      customTerms: [],
    });
  });

  it("rejects values outside the choices", () => {
    expect(settingsSchema.safeParse({ voice: { engine: "whisper" } }).success).toBe(false);
    expect(settingsSchema.safeParse({ voice: { profile: "huge" } }).success).toBe(false);
    expect(settingsSchema.safeParse({ voice: { language: "fr" } }).success).toBe(false);
    expect(settingsSchema.safeParse({ voice: { customTerms: [""] } }).success).toBe(false);
  });
});

describe("voice rows in /settings", () => {
  it("validate and save like any other option", async () => {
    const { service, settings } = await setup();
    const ok = await service.apply(
      [
        { key: "voice.profile", value: "quality" },
        { key: "voice.holdToTalk", value: "off" },
        { key: "voice.correction", value: false },
        { key: "voice.language", value: "en-IN" },
      ],
      "user",
      "user",
    );
    expect(ok.ok).toBe(true);
    expect(settings.voice.profile).toBe("quality");
    expect(settings.voice.holdToTalk).toBe(false);
    expect((await readUserSettings(h.home())).voice).toEqual({
      profile: "quality",
      holdToTalk: false,
      correction: false,
      language: "en-IN",
    });
    const bad = await service.apply([{ key: "voice.profile", value: "huge" }], "user", "user");
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("Quality");
    expect(bad.message).not.toContain("\n");
  });

  it("My words turns typed text into a clean list", async () => {
    const { service, settings } = await setup();
    const res = await service.apply(
      [{ key: "voice.customTerms", value: "Rylow, Kubernetes ,, rylow,  my-project " }],
      "user",
      "user",
    );
    expect(res.ok).toBe(true);
    expect(settings.voice.customTerms).toEqual(["Rylow", "Kubernetes", "my-project"]);
    expect(parseTerms("a\nb, a")).toEqual(["a", "b"]);
    expect(parseTerms("x".repeat(100))[0]).toHaveLength(60);
  });

  it("Deepgram needs a key first, and voice cannot be turned on before setup", async () => {
    const { service, st, settings } = await setup();
    const rig = makeRig({ enabled: false });
    st.voiceController = rig.controller;
    const noKey = await service.apply([{ key: "voice.engine", value: "deepgram" }], "user", "user");
    expect(noKey.ok).toBe(false);
    expect(noKey.message).toContain("Deepgram key");
    expect(settings.voice.engine).toBe("local");

    rig.fv.status = { ...rig.fv.status, runtime: { sherpa: false } };
    await rig.controller.refreshStatus();
    const early = await service.apply([{ key: "voice.enabled", value: true }], "user", "user");
    expect(early.ok).toBe(false);
    expect(early.message).toContain("/voice setup");
    expect(settings.voice.enabled).toBe(false);
  });

  it("once a key exists the engine can change, and the change applies live", async () => {
    const { service, st, settings } = await setup();
    const rig = makeRig({ enabled: true });
    rig.fv.status.engines.deepgram.configured = true;
    st.voiceController = rig.controller;
    const spy = vi.spyOn(rig.controller, "applySettings");
    await rig.controller.refreshStatus();
    const res = await service.apply([{ key: "voice.engine", value: "deepgram" }], "user", "user");
    expect(res.ok).toBe(true);
    expect(settings.voice.engine).toBe("deepgram");
    expect(spy).toHaveBeenCalled();
  });

  it("the microphone list comes from this machine, default first", async () => {
    const { service, st } = await setup();
    const rig = makeRig();
    st.voiceController = rig.controller;
    await rig.controller.refreshStatus();
    const mic = optionsOf("voice", service.env()).find((o) => o.id === "voice.device");
    const choices = typeof mic?.choices === "function" ? mic.choices(service.env()) : [];
    expect(choices.map((c) => c.label)).toEqual(["System default", "Built-in mic"]);
    const res = await service.apply([{ key: "voice.device", value: "0" }], "user", "user");
    expect(res.ok).toBe(true);
  });

  it("a folder settings file can never turn on the microphone or pick the cloud engine", async () => {
    for (const key of ["voice.enabled", "voice.engine", "voice.device"]) {
      expect(isScopeForbidden(key, "project")).toBe(true);
    }
    expect(isScopeForbidden("voice.customTerms", "project")).toBe(false);
    const { service } = await setup();
    const res = await service.apply([{ key: "voice.engine", value: "local" }], "project", "user");
    expect(res.ok).toBe(false);
  });

  it("the model may not change voice settings (microphone and audio leaving the machine)", () => {
    for (const key of ["voice.enabled", "voice.engine", "voice.profile", "voice.customTerms"]) {
      const opt = optionsOf("voice", { settings: DEFAULT_SETTINGS } as never).find(
        (o) => o.key === key,
      );
      expect(modelDenial(key, opt)).toBeTruthy();
    }
  });

  it("the Deepgram key row shows a status, never a key", async () => {
    const { service } = await setup();
    const env = service.env(new Map([["voice-deepgram", "connected"]]));
    const row = optionsOf("voice", env).find((o) => o.id === "voice.deepgramKey");
    expect(row?.value?.(env)).toBe("connected");
    expect(row?.kind).toBe("action");
    const text = JSON.stringify(
      optionsOf("voice", env).map((o) => [o.label, o.hint, o.value?.(env)]),
    );
    expect(text).not.toMatch(/sk-|SECRET/);
  });
});
