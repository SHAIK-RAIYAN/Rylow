import { describe, expect, it } from "vitest";
import {
  arecordSpec,
  ffmpegSpec,
  parseArecordDevices,
  parseAvfoundationDevices,
  parseDshowDevices,
  soxSpec,
} from "../src/capture/commands.js";
import {
  installHint,
  isSshSession,
  mapRecorderFailure,
  noRecorder,
  sshNoMic,
} from "../src/capture/errors.js";
import { FileRecorder } from "../src/capture/file.js";
import { pickRecorderKinds, probeRecorders, startRecorder } from "../src/capture/probe.js";
import { FrameChunker, ProcessRecorder } from "../src/capture/process-recorder.js";
import { FRAME_SAMPLES, type Recorder } from "../src/capture/types.js";
import { encodeWav, parseWav, toMono16k } from "../src/capture/wav.js";
import { VoiceError } from "../src/types.js";

describe("device parsing", () => {
  it("parses dshow audio devices (new and old ffmpeg formats)", () => {
    const newer = [
      '[dshow @ 000] "Integrated Camera" (video)',
      '[dshow @ 000] "Microphone Array (Realtek)" (audio)',
      '[dshow @ 000]   Alternative name "@device_cm_{x}"',
    ].join("\n");
    expect(parseDshowDevices(newer).map((d) => d.name)).toEqual(["Microphone Array (Realtek)"]);
    const older = [
      "[dshow @ 0] DirectShow video devices",
      '[dshow @ 0]  "Cam"',
      "[dshow @ 0] DirectShow audio devices",
      '[dshow @ 0]  "Mic One"',
      '[dshow @ 0]  "Mic Two"',
    ].join("\n");
    expect(parseDshowDevices(older).map((d) => d.id)).toEqual(["Mic One", "Mic Two"]);
    expect(parseDshowDevices(older)[0]?.isDefault).toBe(true);
  });

  it("parses avfoundation and arecord", () => {
    const mac = [
      "[AVFoundation indev @ 0x1] AVFoundation video devices:",
      "[AVFoundation indev @ 0x1] [0] FaceTime HD Camera",
      "[AVFoundation indev @ 0x1] AVFoundation audio devices:",
      "[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone",
      "[AVFoundation indev @ 0x1] [1] AirPods",
    ].join("\n");
    expect(parseAvfoundationDevices(mac)).toEqual([
      { id: "0", name: "MacBook Pro Microphone", isDefault: true },
      { id: "1", name: "AirPods", isDefault: false },
    ]);
    const ar =
      "**** List of CAPTURE Hardware Devices ****\ncard 1: PCH [HDA Intel PCH], device 0: ALC3246 Analog [ALC3246 Analog]";
    expect(parseArecordDevices(ar)[0]?.id).toBe("plughw:1,0");
  });

  it("builds recorder commands per OS: 16 kHz mono s16le to stdout", () => {
    const w = ffmpegSpec("win32", "Mic");
    expect(w.args).toContain("dshow");
    expect(w.args).toContain("audio=Mic");
    expect(w.args.slice(-7)).toEqual(["-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"]);
    expect(ffmpegSpec("darwin", "1").args).toContain(":1");
    expect(ffmpegSpec("linux", undefined).args).toContain("pulse");
    expect(soxSpec("linux", undefined).command).toBe("rec");
    expect(arecordSpec("plughw:1,0").args).toContain("plughw:1,0");
  });
});

describe("error mapping", () => {
  it("maps stderr to codes with per-OS hints", () => {
    const perm = mapRecorderFailure("ffmpeg", "Could not run graph: Permission denied", {
      started: false,
      os: "win32",
      wsl: false,
    });
    expect(perm.code).toBe("MIC_PERMISSION");
    expect(perm.hint).toMatch(/Privacy & security > Microphone/);
    expect(
      mapRecorderFailure("ffmpeg", "x: Operation not permitted", {
        started: false,
        os: "darwin",
        wsl: false,
      }).hint,
    ).toMatch(/System Settings > Privacy & Security > Microphone/);
    const busy = mapRecorderFailure("arecord", "audio open error: Device or resource busy", {
      started: false,
      os: "linux",
      wsl: false,
    });
    expect(busy.code).toBe("MIC_BUSY");
    const none = mapRecorderFailure("arecord", "audio open error: No such device", {
      started: false,
      os: "linux",
      wsl: false,
    });
    expect(none.code).toBe("NO_MIC");
    const wsl = mapRecorderFailure("sox", "can't open input: no default audio device", {
      started: false,
      os: "linux",
      wsl: true,
    });
    expect(wsl.code).toBe("NO_MIC");
    expect(wsl.hint).toMatch(/libsox-fmt-pulse/);
  });

  it("an exit after audio flowed is DEVICE_CHANGED", () => {
    expect(mapRecorderFailure("ffmpeg", "", { started: true }).code).toBe("DEVICE_CHANGED");
  });

  it("gives install hints and an SSH error", () => {
    expect(noRecorder("win32", false).hint).toMatch(/winget install Gyan.FFmpeg/);
    expect(installHint("darwin")).toMatch(/brew install ffmpeg/);
    expect(installHint("linux", true)).toMatch(/libsox-fmt-pulse/);
    expect(sshNoMic().code).toBe("SSH_NO_MIC");
    expect(isSshSession({ SSH_CONNECTION: "1 2 3 4" })).toBe(true);
    expect(isSshSession({ SSH_CONNECTION: "1 2 3 4", PULSE_SERVER: "tcp:host" })).toBe(false);
    expect(isSshSession({ SSH_CONNECTION: "x", RYLOW_VOICE_ALLOW_SSH: "1" })).toBe(false);
    expect(isSshSession({})).toBe(false);
  });
});

describe("frames and files", () => {
  it("chunks arbitrary byte runs into 100 ms frames", () => {
    const frames: Int16Array[] = [];
    const c = new FrameChunker((f) => frames.push(f));
    const bytes = Buffer.alloc(FRAME_SAMPLES * 2 * 2 + 100);
    for (let i = 0; i < bytes.length / 2; i++) bytes.writeInt16LE((i % 1000) - 500, i * 2);
    for (let o = 0; o < bytes.length; o += 777) {
      c.push(bytes.subarray(o, Math.min(o + 777, bytes.length)));
    }
    expect(frames.length).toBe(2);
    expect(frames[0]?.length).toBe(FRAME_SAMPLES);
    expect(frames[1]?.[0]).toBe((FRAME_SAMPLES % 1000) - 500);
  });

  it("round-trips WAV and resamples to 16 kHz mono", () => {
    const s = Int16Array.from({ length: 480 }, (_, i) => Math.round(Math.sin(i / 5) * 8000));
    const wav = parseWav(encodeWav(s, 16000));
    expect(wav.sampleRate).toBe(16000);
    expect(toMono16k(wav)).toEqual(s);
    const stereo48 = parseWav(
      encodeWav(
        Int16Array.from({ length: 960 * 2 }, (_, i) => (i % 2 ? 1000 : -1000)),
        48000,
      ),
    );
    stereo48.channels = 2;
    const mono = toMono16k(stereo48);
    expect(mono.length).toBe(320);
    expect(Math.abs(mono[10] as number)).toBeLessThan(2);
  });

  it("FileRecorder emits whole 100 ms frames then ends", async () => {
    const samples = new Int16Array(FRAME_SAMPLES * 2 + 10).fill(3);
    const rec = new FileRecorder({ samples });
    const frames: Int16Array[] = [];
    await new Promise<void>((resolve) => {
      void rec.start({ onFrame: (f) => frames.push(f), onError: () => {}, onEnd: resolve });
    });
    expect(frames.length).toBe(3);
    expect(frames[2]?.[0]).toBe(3);
    expect(frames[2]?.[20]).toBe(0); // zero padded tail
  });
});

describe("ProcessRecorder with a fake recorder command", () => {
  const node = process.execPath;
  const run = (script: string) =>
    new ProcessRecorder({ kind: "ffmpeg", command: node, args: ["-e", script], os: "linux" });
  const none = { onFrame: () => {}, onError: () => {} };

  it("streams frames from stdout and stops cleanly", async () => {
    const rec = run(
      "const b=Buffer.alloc(3200);for(let i=0;i<1600;i++)b.writeInt16LE(1000,i*2);setInterval(()=>process.stdout.write(b),20)",
    );
    const frames: Int16Array[] = [];
    await rec.start({ onFrame: (f) => frames.push(f), onError: () => {} });
    await new Promise((r) => setTimeout(r, 150));
    await rec.stop();
    expect(frames.length).toBeGreaterThan(2);
    expect(frames[0]?.[0]).toBe(1000);
  });

  it("maps an early permission failure to MIC_PERMISSION", async () => {
    const rec = run("console.error('Could not run graph: Permission denied');process.exit(1)");
    await expect(rec.start(none)).rejects.toMatchObject({ code: "MIC_PERMISSION" });
  });

  it("maps a missing device to NO_MIC and a busy one to MIC_BUSY", async () => {
    await expect(
      run("console.error('Unknown input format');process.exit(1)").start(none),
    ).rejects.toMatchObject({ code: "NO_MIC" });
    await expect(
      run("console.error('Device or resource busy');process.exit(1)").start(none),
    ).rejects.toMatchObject({ code: "MIC_BUSY" });
  });

  it("reports DEVICE_CHANGED when the recorder dies mid-recording", async () => {
    const rec = run("process.stdout.write(Buffer.alloc(3200));setTimeout(()=>process.exit(1),100)");
    const errors: VoiceError[] = [];
    await rec.start({ onFrame: () => {}, onError: (e) => errors.push(e) });
    await new Promise((r) => setTimeout(r, 500));
    expect(errors[0]?.code).toBe("DEVICE_CHANGED");
  });

  it("reports NO_RECORDER when the command does not exist", async () => {
    const rec = new ProcessRecorder({
      kind: "ffmpeg",
      command: "definitely-not-a-recorder-xyz",
      args: [],
      os: "linux",
    });
    await expect(rec.start(none)).rejects.toMatchObject({ code: "NO_RECORDER" });
  });
});

describe("recorder ladder", () => {
  const has = { pvrecorder: false, ffmpeg: true, sox: true, arecord: false };
  const none = { onFrame: () => {}, onError: () => {} };
  const fake = (kind: Recorder["kind"], result: "ok" | VoiceError): Recorder => ({
    kind,
    start: async () => {
      if (result !== "ok") throw result;
    },
    stop: async () => {},
  });

  it("probes and orders the ladder", () => {
    const probes = probeRecorders({ os: "linux", has });
    expect(probes.map((p) => [p.kind, p.available])).toEqual([
      ["pvrecorder", false],
      ["ffmpeg", true],
      ["sox", true],
      ["arecord", false],
    ]);
    expect(pickRecorderKinds({ os: "linux", has })).toEqual(["ffmpeg", "sox"]);
    expect(pickRecorderKinds({ os: "linux", has, prefer: "sox" })).toEqual(["sox", "ffmpeg"]);
  });

  it("falls to the next rung when a back end cannot run", async () => {
    const tried: string[] = [];
    const rec = await startRecorder(none, {
      os: "linux",
      has,
      env: {},
      create: (kind) => {
        tried.push(kind);
        return fake(kind, kind === "ffmpeg" ? new VoiceError("NO_RECORDER", "x") : "ok");
      },
    });
    expect(tried).toEqual(["ffmpeg", "sox"]);
    expect(rec.kind).toBe("sox");
  });

  it("stops at a permission error instead of trying every rung", async () => {
    const tried: string[] = [];
    await expect(
      startRecorder(none, {
        os: "linux",
        has,
        env: {},
        create: (kind) => {
          tried.push(kind);
          return fake(kind, new VoiceError("MIC_PERMISSION", "blocked"));
        },
      }),
    ).rejects.toMatchObject({ code: "MIC_PERMISSION" });
    expect(tried).toEqual(["ffmpeg"]);
  });

  it("reports NO_RECORDER with an install hint when nothing exists", async () => {
    await expect(
      startRecorder(none, {
        os: "win32",
        env: {},
        has: { pvrecorder: false, ffmpeg: false, sox: false, arecord: false },
      }),
    ).rejects.toMatchObject({ code: "NO_RECORDER", hint: expect.stringContaining("winget") });
  });

  it("refuses over SSH", async () => {
    await expect(
      startRecorder(none, { os: "linux", has, env: { SSH_CONNECTION: "a b c d" } }),
    ).rejects.toMatchObject({ code: "SSH_NO_MIC" });
  });
});
