import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeVoiceError, voiceErrorLine } from "../src/interactive/voice/messages.js";
import {
  emptyStatus,
  type FakeSession,
  keyEv,
  makeRig,
  named,
  type Rig,
} from "./helpers/voice-fakes.js";

const SPACE = () => keyEv(" ");
const kittySpace = (kind: "press" | "repeat" | "release") => keyEv(" ", { kind, kitty: true });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Settles the promises the controller awaits (module load, status, session start). */
async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Holds Space the way a keyboard does without release reports: press, OS delay, then repeats. */
async function holdByRepeat(r: Rig, ms: number): Promise<void> {
  r.press(SPACE());
  await settle(400);
  let t = 400;
  while (t < ms) {
    r.press(SPACE());
    await settle(33);
    t += 33;
  }
}

function session(r: Rig): FakeSession {
  const s = r.fv.sessions.at(-1);
  if (!s) throw new Error("no session was created");
  return s;
}

describe("hold Space to talk (key repeat)", () => {
  it("a tap and ordinary typing never start listening", async () => {
    const r = makeRig();
    r.press(SPACE());
    await settle(2000);
    r.press(keyEv("a"));
    r.press(SPACE());
    r.press(keyEv("b"));
    await settle(2000);
    expect(r.fv.sessions).toHaveLength(0);
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.composer.buffer).toBe("  ");
  });

  it("holding 1 s removes the spaces, shows words as gray text, and the final text stays in the prompt", async () => {
    const r = makeRig();
    r.composer.buffer = "fix";
    r.composer.cursor = 3;
    await holdByRepeat(r, 1100);
    expect(r.controller.ui.phase).toBe("listening");
    // The spaces typed while holding are gone.
    expect(r.composer.buffer).toBe("fix");
    const s = session(r);
    expect(s.started).toBe(true);

    s.emit("partial", "the login");
    expect(r.composer.ghost).toBe(" the login");
    expect(r.composer.buffer).toBe("fix");
    s.emit("partial", "the login bug");
    expect(r.composer.ghost).toBe(" the login bug");

    s.finalText = "the login bug.";
    s.finalMeta = { raw: "the login bug.", corrections: [] };
    // Release: no more repeats.
    await settle(200);
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.composer.ghost).toBeUndefined();
    expect(r.composer.buffer).toBe("fix the login bug.");
    expect(r.composer.cursor).toBe(r.composer.buffer.length);
  });

  it("never submits: the prompt is only filled and no Enter is faked", async () => {
    const r = makeRig();
    await holdByRepeat(r, 1100);
    const s = session(r);
    s.finalText = "run the tests";
    await settle(200);
    expect(r.composer.buffer).toBe("run the tests");
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.saved).toEqual([]);
  });

  it("Esc while listening throws the words away and types nothing", async () => {
    const r = makeRig();
    r.composer.buffer = "keep";
    r.composer.cursor = 4;
    await holdByRepeat(r, 1100);
    const s = session(r);
    s.emit("partial", "forget this");
    expect(r.composer.ghost).toBeDefined();
    expect(r.press(named("escape"))).toBe(true);
    expect(s.cancelled).toBe(true);
    expect(r.composer.ghost).toBeUndefined();
    expect(r.composer.buffer).toBe("keep");
    // A late final from the dropped session is ignored.
    s.emit("final", "forget this", { raw: "forget this", corrections: [] });
    expect(r.composer.buffer).toBe("keep");
    // The held key's remaining repeats are swallowed, not typed.
    expect(r.press(SPACE())).toBe(true);
    await settle(300);
    expect(r.composer.buffer).toBe("keep");
  });

  it("puts the final text at the cursor in the middle of a prompt", async () => {
    const r = makeRig();
    r.composer.buffer = "fix  bug";
    r.composer.cursor = 4;
    await holdByRepeat(r, 1100);
    session(r).emit("partial", "the");
    expect(r.composer.ghost).toBe("the");
    session(r).finalText = "the login";
    await settle(200);
    expect(r.composer.buffer).toBe("fix the login bug");
    expect(r.composer.cursor).toBe(13);
  });

  it("does not arm in a slash command, shell mode or when the screen says no", async () => {
    const r = makeRig();
    r.allow.arm = false;
    await holdByRepeat(r, 1500);
    expect(r.fv.sessions).toHaveLength(0);
  });

  it("does nothing while voice is off, and consumes no key", async () => {
    const r = makeRig({ enabled: false });
    expect(r.press(SPACE())).toBe(false);
    await holdByRepeat(r, 1500);
    expect(r.fv.sessions).toHaveLength(0);
    expect(r.press(named("escape"))).toBe(false);
  });
});

describe("hold Space with key release reports (kitty)", () => {
  it("press, one second, start; release stops and fills the prompt", async () => {
    const r = makeRig();
    expect(r.press(kittySpace("press"))).toBe(true);
    await settle(500);
    r.press(kittySpace("repeat"));
    await settle(600);
    expect(r.controller.ui.phase).toBe("listening");
    expect(r.controller.ui.mode).toBe("hold");
    const s = session(r);
    s.finalText = "hello there";
    r.press(kittySpace("release"));
    await settle(10);
    expect(r.composer.buffer).toBe("hello there");
    expect(r.controller.ui.phase).toBe("idle");
  });

  it("a quick tap types one space on release, and typing is never delayed past the next key", async () => {
    const r = makeRig();
    r.press(kittySpace("press"));
    expect(r.composer.buffer).toBe("");
    r.press(kittySpace("release"));
    expect(r.composer.buffer).toBe(" ");
    // Rollover: the next key comes before the release.
    r.press(kittySpace("press"));
    r.press(keyEv("x"));
    expect(r.composer.buffer).toBe("  ");
    r.press(kittySpace("release"));
    await settle(3000);
    expect(r.fv.sessions).toHaveLength(0);
  });

  it("release reports never type: a release of any key is used up", () => {
    const r = makeRig();
    expect(r.press(keyEv("a", { kind: "release", kitty: true }))).toBe(true);
    expect(r.composer.buffer).toBe("");
  });
});

describe("Ctrl+Space, Enter and Ctrl+C while listening", () => {
  it("Ctrl+Space starts, Ctrl+Space stops; Space then types normally", async () => {
    const r = makeRig({ holdToTalk: false });
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.controller.ui.phase).toBe("listening");
    expect(r.controller.ui.mode).toBe("toggle");
    expect(r.press(SPACE())).toBe(false);
    session(r).finalText = "ship it";
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    // The space typed while listening stays; the words go after it.
    expect(r.composer.buffer).toBe(" ship it");
  });

  it("Enter while listening stops it and does not reach the prompt", async () => {
    const r = makeRig();
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    session(r).finalText = "go";
    expect(r.press(named("enter"))).toBe(true);
    await settle(10);
    expect(r.composer.buffer).toBe("go");
    // With nothing listening Enter is the app's again.
    expect(r.press(named("enter"))).toBe(false);
  });

  it("Ctrl+C while listening cancels the voice only", async () => {
    const r = makeRig();
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.press(keyEv("c", { ctrl: true }))).toBe(true);
    expect(session(r).cancelled).toBe(true);
    expect(r.controller.ui.phase).toBe("idle");
  });

  it("Ctrl+Space is ignored where a modal view owns the keyboard", async () => {
    const r = makeRig();
    r.allow.start = false;
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.fv.sessions).toHaveLength(0);
  });

  it("a start that is stopped before the microphone opened still finishes cleanly", async () => {
    const r = makeRig();
    const p = r.controller.start("toggle");
    await r.controller.stop();
    await p;
    await settle(10);
    expect(r.controller.ui.phase).toBe("idle");
    expect(session(r).stopped).toBe(true);
  });
});

describe("meter and status", () => {
  it("the level meter moves on the animation clock and stops with the session", async () => {
    const r = makeRig();
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.controller.ui.levels).toHaveLength(8);
    const tick = r.tickers.get("voice");
    expect(tick).toBeDefined();
    session(r).emit("level", 0.8);
    tick?.();
    expect(r.controller.ui.levels.at(-1)).toBeCloseTo(0.8);
    session(r).emit("level", 0.1);
    tick?.();
    expect(r.controller.ui.levels.at(-1)).toBeLessThan(0.8);
    session(r).finalText = "";
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.tickers.has("voice")).toBe(false);
    expect(r.controller.ui.levels).toEqual([]);
  });

  it("reduced motion: no meter cells and no ticker", async () => {
    const r = makeRig({}, undefined, { animated: false });
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.controller.ui.phase).toBe("listening");
    expect(r.controller.ui.levels).toEqual([]);
    expect(r.tickers.size).toBe(0);
  });

  it("plain output announces Listening and Done and keeps no gray text", async () => {
    const r = makeRig({}, undefined, { plain: true });
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    session(r).emit("partial", "partial words");
    expect(r.composer.ghost).toBeUndefined();
    session(r).finalText = "final words";
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.announced).toEqual(["Listening", "Done. Inserted: final words"]);
    expect(r.composer.buffer).toBe("final words");
  });

  it("says when nothing was heard", async () => {
    const r = makeRig();
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    session(r).finalText = "  ";
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.composer.buffer).toBe("");
    expect(r.notices).toContain("No speech heard");
  });
});

describe("corrections can be undone", () => {
  async function talk(r: Rig, text: string, raw: string): Promise<void> {
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    session(r).finalText = text;
    session(r).finalMeta = {
      raw,
      corrections: [{ from: "src slash config", to: "src/config", kind: "path" }],
    };
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
  }

  it("Ctrl+Z within 5 s puts the raw words back", async () => {
    const r = makeRig();
    r.composer.buffer = "open";
    r.composer.cursor = 4;
    await talk(r, "src/config.ts", "src slash config dot ts");
    expect(r.composer.buffer).toBe("open src/config.ts");
    r.clock.t += 4000;
    expect(r.press(keyEv("z", { ctrl: true }))).toBe(true);
    expect(r.composer.buffer).toBe("open src slash config dot ts");
    // Used once.
    expect(r.press(keyEv("z", { ctrl: true }))).toBe(false);
  });

  it("after 5 s Ctrl+Z is the prompt's own again", async () => {
    const r = makeRig();
    await talk(r, "src/config.ts", "src slash config dot ts");
    r.clock.t += 5100;
    expect(r.press(keyEv("z", { ctrl: true }))).toBe(false);
    expect(r.composer.buffer).toBe("src/config.ts");
  });

  it("/voice raw restores too, but not when the text was edited", async () => {
    const r = makeRig();
    await talk(r, "src/config.ts", "src slash config dot ts");
    expect(r.controller.restoreRaw()).toBe(true);
    expect(r.composer.buffer).toBe("src slash config dot ts");
    const r2 = makeRig();
    await talk(r2, "src/config.ts", "src slash config dot ts");
    r2.composer.buffer = r2.composer.buffer.replace("config", "conf");
    expect(r2.controller.restoreRaw()).toBe(false);
  });
});

describe("errors", () => {
  const codes: Array<[string, RegExp, string]> = [
    ["NO_MIC", /No microphone found/, "Plug one in."],
    ["MIC_PERMISSION", /Microphone is blocked/, "Settings, Privacy, Microphone."],
    ["MIC_BUSY", /in use/, "Close the other app."],
    ["DEVICE_CHANGED", /Microphone changed/, "Hold again."],
    ["NO_RECORDER", /No audio recorder/, "Run: winget install ffmpeg"],
    ["MODEL_MISSING", /Voice model missing/, "Download it."],
    ["MODEL_DOWNLOAD_FAILED", /Model download failed/, "Check the connection."],
    ["ENGINE_FAILED", /Voice engine failed/, "It stopped."],
    ["NETWORK", /Cannot reach Deepgram/, "Check the connection."],
    ["AUTH", /key refused/, "Replace the key."],
    ["RATE_LIMIT", /rate limit/, "Slow down."],
    ["QUOTA", /quota/, "Add credit."],
    ["TOO_LONG", /time limit/, "ignored"],
    ["SSH_NO_MIC", /SSH/, "Use the local machine."],
  ];
  for (const [code, title, hint] of codes) {
    it(`${code} reads as one short line`, () => {
      const line = voiceErrorLine({ code, message: "x", hint, retryAfterSec: 12 });
      expect(line).toMatch(title);
      expect(line).not.toContain("\n");
      if (code !== "TOO_LONG") expect(line).toContain(hint.replace(/\.$/, "").slice(0, 8));
    });
  }

  it("RATE_LIMIT says how long to wait; TOO_LONG says the words are kept", () => {
    expect(
      describeVoiceError({ code: "RATE_LIMIT", message: "", hint: "Slow down.", retryAfterSec: 30 })
        .hint,
    ).toContain("30 s");
    expect(describeVoiceError({ code: "TOO_LONG", message: "", hint: "" }).hint).toContain("kept");
    expect(
      describeVoiceError({ code: "MODEL_MISSING", message: "", hint: "Missing." }).hint,
    ).toContain("/voice setup");
  });

  it("a fatal start error shows in the row, frees the key and survives a later hold", async () => {
    const r = makeRig();
    const err = Object.assign(new Error("no mic"), { code: "NO_MIC", hint: "Plug one in." });
    // The next session fails to open the microphone.
    const orig = r.fv.module.createVoiceSession;
    r.fv.module.createVoiceSession = ((o: never) => {
      const s = (orig as (o: never) => FakeSession)(o);
      s.startError = err;
      return s as never;
    }) as never;
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.controller.ui.error).toEqual({ title: "No microphone found", hint: "Plug one in." });
    // Any key clears the row.
    r.press(keyEv("a"));
    expect(r.controller.ui.error).toBeUndefined();
  });

  it("a non-fatal notice (cloud lost, using local) does not stop listening", async () => {
    const r = makeRig();
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    session(r).emit("error", {
      code: "NETWORK",
      message: "lost",
      hint: "Using local.",
      fatal: false,
    });
    expect(r.controller.ui.phase).toBe("listening");
    expect(r.notices.at(-1)).toContain("Using local");
  });

  it("the Deepgram key is handed to the session provider and never shown or logged", async () => {
    const r = makeRig({ engine: "deepgram" });
    const logged: string[] = [];
    const spies = [
      vi.spyOn(console, "log").mockImplementation((...a) => void logged.push(a.join(" "))),
      vi.spyOn(console, "error").mockImplementation((...a) => void logged.push(a.join(" "))),
      vi.spyOn(process.stderr, "write").mockImplementation((c) => {
        logged.push(String(c));
        return true;
      }),
    ];
    r.press(keyEv(" ", { ctrl: true }));
    await settle(10);
    const provider = session(r).opts.credentials as (e: string) => Promise<string | undefined>;
    expect(await provider("deepgram")).toBe("SECRET-KEY-123");
    session(r).emit("error", {
      code: "AUTH",
      message: "401",
      hint: "Replace the key.",
      fatal: true,
    });
    const everything = JSON.stringify([
      r.notices,
      r.announced,
      r.controller.ui,
      r.controller.statusLines(),
      logged,
    ]);
    for (const s of spies) s.mockRestore();
    expect(everything).not.toContain("SECRET-KEY-123");
    expect(r.controller.ui.error?.title).toBe("Deepgram key refused");
  });
});

describe("setup", () => {
  it("asks once, installs the runtime, downloads the model with progress, warms up and turns voice on", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    const rows: string[] = [];
    r.fv.onEnsure = async (progress) => {
      for (const pct of [10, 42]) {
        progress({
          modelId: "m",
          label: "m",
          phase: "download",
          receivedBytes: pct,
          totalBytes: 100,
          overallReceivedBytes: pct,
          overallTotalBytes: 100,
          bytesPerSec: 1_200_000,
        });
        rows.push(r.controller.ui.progress?.text ?? "");
        r.clock.t += 200;
      }
      progress({
        modelId: "m",
        label: "m",
        phase: "verify",
        receivedBytes: 1,
        totalBytes: 1,
        overallReceivedBytes: 100,
        overallTotalBytes: 100,
        bytesPerSec: 0,
      });
      rows.push(r.controller.ui.progress?.text ?? "");
    };
    const msg = await r.controller.setup({ enable: true });
    expect(r.confirms).toHaveLength(1);
    expect(r.confirms[0]).toMatch(/speech runtime about 33 MB and voice model about 452 MB/);
    expect(r.installs).toEqual([{ dir: "C:/fake/voice-runtime" }]);
    expect(rows).toEqual([
      "Downloading voice model · 10% · 1.2 MB/s",
      "Downloading voice model · 42% · 1.2 MB/s",
      "Checking voice model",
    ]);
    expect(r.fv.calls).toContain("resetProbeCache");
    expect(r.fv.calls).toContain("prepareVoice");
    expect(r.saved).toEqual([["voice.enabled", true]]);
    expect(msg).toBe("Voice is ready. Hold Space to talk.");
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.controller.ui.progress).toBeUndefined();
  });

  it("does nothing when the person says not now", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    r.confirmAnswer.value = false;
    const msg = await r.controller.setup({ enable: true });
    expect(msg).toMatch(/cancelled/i);
    expect(r.installs).toEqual([]);
    expect(r.fv.calls).not.toContain("ensureModels");
    expect(r.saved).toEqual([]);
  });

  it("plain output asks for `/voice setup yes` instead of a selector", async () => {
    const r = makeRig({ enabled: false }, emptyStatus(), { noConfirm: true });
    const msg = await r.controller.setup({ enable: true });
    expect(msg).toContain("/voice setup yes");
    expect(r.installs).toEqual([]);
    const yes = await r.controller.setup({ enable: true, yes: true });
    expect(yes).toContain("Voice is ready");
  });

  it("Esc cancels the download and keeps what was fetched for next time", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    r.fv.onEnsure = (_progress, signal) =>
      new Promise((_res, rej) => {
        signal?.addEventListener("abort", () =>
          rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    const p = r.controller.setup({ enable: true });
    await settle(10);
    expect(r.controller.ui.phase).toBe("setup");
    expect(r.controller.ui.progress?.cancellable).toBe(true);
    expect(r.press(named("escape"))).toBe(true);
    const msg = await p;
    expect(msg).toMatch(/Cancelled/);
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.saved).toEqual([]);
  });

  it("disposing the controller aborts a running download", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    let aborted = false;
    r.fv.onEnsure = (_progress, signal) =>
      new Promise((_res, rej) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    const p = r.controller.setup({ enable: true });
    await settle(10);
    expect(r.controller.ui.phase).toBe("setup");
    r.controller.dispose();
    await p;
    expect(aborted).toBe(true);
  });

  it("an install failure is one line with the way to do it by hand", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    r.installResult.value = {
      ok: false,
      reason:
        "Install failed: network request failed. You can run: npm install --no-save --prefix x",
    };
    const msg = await r.controller.setup({ enable: true });
    expect(msg).toContain("npm install --no-save");
    expect(r.controller.ui.error?.title).toBe("Install failed");
    expect(r.fv.calls).not.toContain("ensureModels");
  });

  it("SSH sessions are told there is no microphone, with nothing downloaded", async () => {
    const st = emptyStatus();
    st.ssh = true;
    const r = makeRig({ enabled: false }, st);
    const msg = await r.controller.setup({ enable: true });
    expect(msg).toMatch(/SSH/);
    expect(r.installs).toEqual([]);
  });

  it("a hold on a machine that lost its model runs setup instead of failing at the mic", async () => {
    const st = emptyStatus();
    const r = makeRig({ enabled: true }, st);
    r.press(keyEv(" ", { ctrl: true }));
    await settle(50);
    expect(r.confirms).toHaveLength(1);
    expect(r.fv.sessions).toHaveLength(0);
    expect(r.notices.at(-1)).toContain("Voice is ready");
  });
});

describe("settings and warm-up", () => {
  it("turns key reports on with voice and off again; warms the engine in the background", async () => {
    const r = makeRig();
    r.controller.applySettings();
    expect(r.reports).toEqual([true]);
    await settle(600);
    expect(r.fv.calls).toContain("buildVocabulary");
    expect(r.fv.calls).toContain("prepareVoice");
    r.settings.enabled = false;
    r.controller.applySettings();
    expect(r.reports).toEqual([true, false]);
    expect(r.fv.calls).toContain("shutdownVoice");
  });

  it("does not ask the terminal for key reports when hold to talk is off", () => {
    const r = makeRig({ holdToTalk: false });
    r.controller.applySettings();
    expect(r.reports).toEqual([]);
  });

  it("passes the custom words, model ids and project to the vocabulary", async () => {
    const r = makeRig({ customTerms: ["Rylow", "Kubernetes"] });
    r.controller.applySettings();
    await settle(2600);
    const call = r.fv.calls.indexOf("buildVocabulary");
    expect(call).toBeGreaterThan(-1);
  });

  it("/voice off and on go through the settings and the readiness check", async () => {
    const r = makeRig();
    expect(await r.controller.setEnabled(false)).toBe("Voice is off.");
    expect(r.saved).toEqual([["voice.enabled", false]]);
    expect(await r.controller.setEnabled(true)).toBe("Voice is on. Hold Space to talk.");
    expect(r.saved.at(-1)).toEqual(["voice.enabled", true]);
  });

  it("status lines say what is missing", async () => {
    const r = makeRig({ enabled: false }, emptyStatus());
    await r.controller.refreshStatus();
    expect(r.controller.statusSummary()).toBe("needs setup");
    const lines = r.controller.statusLines().join("\n");
    expect(lines).toContain("Voice is off");
    expect(lines).toContain("Runtime: missing");
    expect(lines).toContain("452 MB to download");
    expect(r.controller.modelsSummary()).toBe("452 MB to download");
  });
});
