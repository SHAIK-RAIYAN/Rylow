import type { RenderCtx } from "@rylow/tui";
import { createWave, rylowDarkTheme, waveFeed } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runDoctor } from "../src/commands/doctor.js";
import {
  getHelpAll,
  getHelpSummary,
  HELP_TOPICS,
  renderHelpTopic,
  shortcutsPanelRows,
} from "../src/interactive/help.js";
import { buildFrame } from "../src/interactive/reducer.js";
import type { VoiceUiState } from "../src/interactive/voice/controller.js";
import { voiceDoctorLine } from "../src/interactive/voice/doctor.js";
import { meterText, voiceRows } from "../src/interactive/voice/rows.js";
import { makeState } from "./helpers/state.js";
import { emptyStatus, fakeVoice, readyStatus } from "./helpers/voice-fakes.js";

const ctx = (width: number, unicode: "full" | "ascii" = "full"): RenderCtx => ({
  width,
  rows: 24,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode,
  },
});

const text = (lines: Array<Array<{ text: string }>>) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

const listening = (over: Partial<VoiceUiState> = {}): VoiceUiState => ({
  phase: "listening",
  mode: "hold",
  levels: [0, 0.2, 0.5, 0.9, 0.4, 0.1, 0.6, 1],
  partial: "",
  ...over,
});

describe("voice row above the composer", () => {
  it("listening: dot, label, level meter and the release hint", () => {
    const row = text(voiceRows(listening(), ctx(100), false));
    expect(row).toContain("● Listening");
    expect(row).toMatch(/[▁▂▃▄▅▆▇█]{8}/);
    expect(row).toContain("release to stop");
    expect(row).toContain("Esc cancels");
    expect(row.split("\n")).toHaveLength(1);
  });

  it("narrow window: fewer cells and no long hints, still one row that fits", () => {
    const row = text(voiceRows(listening(), ctx(40), false));
    expect(row).toMatch(/[▁▂▃▄▅▆▇█]{5}/);
    expect(row).not.toMatch(/[▁▂▃▄▅▆▇█]{6}/);
    expect(row).not.toContain("Esc cancels");
    expect(row.length).toBeLessThanOrEqual(40);
  });

  it("toggle mode says Ctrl+Space stops it", () => {
    expect(text(voiceRows(listening({ mode: "toggle" }), ctx(100), false))).toContain(
      "Ctrl+Space to stop",
    );
  });

  it("reduced motion: no meter, same words", () => {
    const row = text(voiceRows(listening({ levels: [] }), ctx(100), false));
    expect(row).toContain("Listening");
    expect(row).not.toMatch(/[▁▂▃▄▅▆▇█]/);
  });

  it("ascii terminals get ascii glyphs only", () => {
    const row = text(voiceRows(listening(), ctx(100, "ascii"), false));
    expect(row).toContain("* Listening");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: checks for any non-ASCII
    expect(row).toMatch(/^[\x00-\x7f]*$/);
  });

  it("transcribing, setup progress and the last problem each take one row", () => {
    expect(text(voiceRows({ ...listening(), phase: "transcribing" }, ctx(80), false))).toContain(
      "Transcribing…",
    );
    const setup = voiceRows(
      {
        ...listening(),
        phase: "setup",
        progress: { text: "Downloading voice model · 42% · 1.2 MB/s", cancellable: true },
      },
      ctx(80),
      false,
    );
    expect(text(setup)).toBe("  Downloading voice model · 42% · 1.2 MB/s · Esc cancels");
    const err = voiceRows(
      {
        ...listening(),
        phase: "idle",
        error: {
          title: "Microphone is blocked",
          hint: "Allow it in Settings, Privacy, Microphone.",
        },
      },
      ctx(100),
      false,
    );
    expect(text(err)).toBe(
      "  ✗ Microphone is blocked · Allow it in Settings, Privacy, Microphone.",
    );
  });

  it("an error longer than the window is cut with an ellipsis, never wrapped", () => {
    const err = voiceRows(
      {
        ...listening(),
        phase: "idle",
        error: { title: "No microphone found", hint: "x".repeat(200) },
      },
      ctx(50),
      false,
    );
    expect(err).toHaveLength(1);
    expect(text(err).length).toBeLessThanOrEqual(50);
  });

  it("plain and screen-reader output draws no row; idle draws none", () => {
    expect(voiceRows(listening(), ctx(80), true)).toEqual([]);
    expect(voiceRows({ ...listening(), phase: "idle" }, ctx(80), false)).toEqual([]);
    expect(voiceRows(undefined, ctx(80), false)).toEqual([]);
  });

  it("the meter maps 0..1 onto eight bar heights", () => {
    expect(meterText([0, 1], 8, false)).toBe("▁█");
    expect(meterText([0, 1], 8, true)).toBe("_#");
    expect(meterText([0.5, 0.5, 0.5], 2, false)).toHaveLength(2);
  });
});

describe("voice in the frame", () => {
  it("shows the row under the composer (before the status line), the gray words in it and the mic in the status line", () => {
    const s = makeState();
    s.isRunning = false;
    s.voice = listening();
    s.composer.buffer = "fix the ";
    s.composer.cursor = 8;
    s.composer.ghost = "login bug";
    const live = buildFrame(s, ctx(100)).live;
    const all = text(live);
    expect(all).toContain("● Listening");
    expect(all).toContain("fix the login bug");
    expect(all).toContain("● mic");
    const rowAt = live.findIndex((l) =>
      l
        .map((x) => x.text)
        .join("")
        .includes("Listening"),
    );
    const composerAt = live.findIndex((l) =>
      l
        .map((x) => x.text)
        .join("")
        .includes("fix the"),
    );
    expect(rowAt).toBeGreaterThanOrEqual(0);
    expect(rowAt).toBeGreaterThan(composerAt);
    const statusAt = live.findIndex((l) =>
      l
        .map((x) => x.text)
        .join("")
        .includes("● mic"),
    );
    expect(statusAt).toBeGreaterThan(rowAt);
  });

  it("no voice state, no row and no mic", () => {
    const s = makeState();
    s.isRunning = false;
    const all = text(buildFrame(s, ctx(100)).live);
    expect(all).not.toContain("Listening");
    expect(all).not.toContain("mic");
  });
});

describe("help lists the voice keys only when voice is on", () => {
  it("the shortcuts panel stays within eight rows and gains the two voice keys", () => {
    for (const w of [40, 80, 160]) {
      const rows = shortcutsPanelRows(w, { voice: true });
      expect(rows.length).toBeLessThanOrEqual(8);
      expect(rows.join("\n")).toContain("Hold Space");
      expect(rows.join("\n")).toContain("Ctrl+Space");
      expect(rows.join("\n")).toContain("Shift+drag");
      expect(shortcutsPanelRows(w).join("\n")).not.toContain("Hold Space");
    }
  });

  it("with voice off the panel points to /voice, so the feature can be found (UX5-D03)", () => {
    for (const w of [40, 80, 160]) {
      const rows = shortcutsPanelRows(w);
      expect(rows.length).toBeLessThanOrEqual(8);
      expect(rows.join("\n")).toContain("/voice");
      expect(shortcutsPanelRows(w, { voice: true }).join("\n")).not.toContain("/voice");
    }
  });

  it("/help keys, /help all and the short help add Hold Space and Ctrl+Space when asked", () => {
    const keys = HELP_TOPICS.keys;
    if (!keys) throw new Error("keys topic");
    expect(renderHelpTopic(keys, 80)).not.toContain("Hold Space");
    expect(renderHelpTopic(keys, 80, { voice: true })).toContain("Hold Space");
    expect(renderHelpTopic(keys, 80, { voice: true })).toContain("Ctrl+Space");
    expect(getHelpAll(80)).not.toContain("Hold Space");
    expect(getHelpAll(80, { voice: true })).toContain("Ctrl+Space");
    expect(getHelpSummary(80, { voice: true })).toContain("Hold Space");
    expect(getHelpSummary(80)).not.toContain("Hold Space");
  });
});

describe("rylow doctor: Voice line", () => {
  const load = (fv: ReturnType<typeof fakeVoice>) => async () => ({
    ok: true as const,
    voice: fv.module,
  });

  it("ready, on and off", async () => {
    const fv = fakeVoice(readyStatus());
    expect(
      await voiceDoctorLine({
        enabled: true,
        engine: "local",
        profile: "standard",
        load: load(fv),
      }),
    ).toEqual({ level: "ok", text: "ready. Hold Space to talk" });
    expect(
      (
        await voiceDoctorLine({
          enabled: false,
          engine: "local",
          profile: "standard",
          load: load(fv),
        })
      ).text,
    ).toContain("ready, off");
  });

  it("not set up, and the one missing piece", async () => {
    const none = fakeVoice(emptyStatus());
    expect(
      (
        await voiceDoctorLine({
          enabled: false,
          engine: "local",
          profile: "standard",
          load: load(none),
        })
      ).text,
    ).toBe("not set up. Run /voice setup in Rylow");
    const half = readyStatus();
    half.models = { allInstalled: false, missingBytes: 111_000_000 };
    half.ready = false;
    const fv = fakeVoice(half);
    const line = await voiceDoctorLine({
      enabled: true,
      engine: "local",
      profile: "standard",
      load: load(fv),
    });
    expect(line.level).toBe("warn");
    expect(line.text).toBe("missing voice model (111 MB). Run /voice setup in Rylow");
    const noRec = readyStatus();
    noRec.recorder = { found: false, candidates: [] };
    noRec.ready = false;
    expect(
      (
        await voiceDoctorLine({
          enabled: true,
          engine: "local",
          profile: "standard",
          load: load(fakeVoice(noRec)),
        })
      ).text,
    ).toBe("missing audio recorder. Run /voice setup in Rylow");
  });

  it("never opens the microphone: only the status is read", async () => {
    const fv = fakeVoice(readyStatus());
    await voiceDoctorLine({ enabled: true, engine: "local", profile: "standard", load: load(fv) });
    expect(fv.calls).toEqual(["voiceStatus"]);
    expect(fv.sessions).toHaveLength(0);
  });

  it("a voice package that cannot load is a warning, not a crash", async () => {
    const line = await voiceDoctorLine({
      enabled: true,
      engine: "local",
      profile: "standard",
      load: async () => ({ ok: false, reason: "boom", hint: "" }),
    });
    expect(line).toEqual({ level: "warn", text: "not available. boom" });
  });

  it("rylow doctor prints a Voice line", async () => {
    let output = "";
    const fv = fakeVoice(emptyStatus());
    const code = await runDoctor(parseArgs(["doctor"]), {
      stdout: {
        write: (s: string) => {
          output += s;
        },
      },
      env: { TERM: "xterm-256color" },
      voiceLoader: load(fv),
    });
    expect(code).toBe(0);
    expect(output).toMatch(/Voice\s+not set up/);
  });
});

describe("voice wave row (UX2-V13)", () => {
  it("replaces the meter: wave rows, then the Listening hint row", () => {
    const wave = createWave(0);
    for (let t = 33; t <= 600; t += 33) waveFeed(wave, 0.5, t);
    const rows = text(voiceRows(listening({ levels: [], wave }), ctx(80), false)).split("\n");
    expect(rows).toHaveLength(3);
    expect(rows.slice(0, 2).join("")).toMatch(/[⠀-⣿]/);
    expect(rows[2]).toBe("  ● Listening · release to stop · Esc cancels");
  });

  it("collapsing after stop: the wave alone, then nothing", () => {
    const wave = createWave(0);
    // Two wave rows and the hint row stay reserved through the whole exit.
    expect(
      voiceRows({ phase: "idle", mode: "hold", levels: [], partial: "", wave }, ctx(80), false),
    ).toHaveLength(3);
    expect(
      voiceRows({ phase: "idle", mode: "hold", levels: [], partial: "" }, ctx(80), false),
    ).toEqual([]);
  });
});
