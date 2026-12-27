import { beforeEach, describe, expect, it, vi } from "vitest";

type Cb = (err: unknown, stdout: string, stderr: string) => void;
const calls: Array<{ cmd: string; args: string[] }> = [];
let handler: (cmd: string, args: string[]) => { err?: unknown; stdout?: string; stderr?: string } =
  () => ({});

vi.mock("node:child_process", async (orig) => {
  const actual = await orig<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: () => {
      throw new Error("spawnSync must not be called on the async path");
    },
    execFile: (cmd: string, args: string[], _o: unknown, cb: Cb) => {
      calls.push({ cmd, args });
      const r = handler(cmd, args);
      setTimeout(() => cb(r.err ?? null, r.stdout ?? "", r.stderr ?? ""), 5);
    },
  };
});

const { commandWorksAsync, listProcessDevicesAsync } = await import("../src/capture/commands.js");
const { listInputDevicesAsync, probeRecordersAsync, resetProbeCache } = await import(
  "../src/capture/probe.js"
);
const { voiceStatusAsync } = await import("../src/status.js");

const exit = (code: number) => Object.assign(new Error("exit"), { code });

beforeEach(() => {
  calls.length = 0;
  handler = () => ({});
  resetProbeCache();
});

describe("async probes (fake commands)", () => {
  it("commandWorksAsync: exit 0 and 1 work; other exits, ENOENT and timeouts do not", async () => {
    handler = (c) =>
      c === "a"
        ? {}
        : c === "b"
          ? { err: exit(1) }
          : c === "c"
            ? { err: exit(2) }
            : c === "d"
              ? { err: Object.assign(new Error("x"), { code: "ENOENT" }) }
              : { err: Object.assign(new Error("t"), { code: null, killed: true }) };
    expect(await commandWorksAsync("a", [])).toBe(true);
    expect(await commandWorksAsync("b", [])).toBe(true);
    expect(await commandWorksAsync("c", [])).toBe(false);
    expect(await commandWorksAsync("d", [])).toBe(false);
    expect(await commandWorksAsync("e", [])).toBe(false);
  });

  it("listProcessDevicesAsync parses dshow stderr even when ffmpeg exits 1", async () => {
    handler = () => ({
      err: exit(1),
      stderr: '[dshow @ 0] "Mic One (Realtek)" (audio)\n[dshow @ 0] "Cam" (video)\n',
    });
    const d = await listProcessDevicesAsync("ffmpeg", "win32");
    expect(d.map((x) => x.id)).toEqual(["Mic One (Realtek)"]);
    expect(calls[0]?.args).toContain("dshow");
  });

  it("listProcessDevicesAsync parses arecord -l", async () => {
    handler = () => ({
      stdout: "card 1: PCH [HDA Intel PCH], device 0: ALC3246 Analog [ALC3246 Analog]\n",
    });
    const d = await listProcessDevicesAsync("arecord", "linux");
    expect(d[0]?.id).toBe("plughw:1,0");
  });

  it("probeRecordersAsync runs probes in parallel and caches; concurrent calls share one run", async () => {
    handler = (c) =>
      c === "ffmpeg" ? {} : { err: Object.assign(new Error("x"), { code: "ENOENT" }) };
    const [a, b] = await Promise.all([
      probeRecordersAsync({ os: "win32" }),
      probeRecordersAsync({ os: "win32" }),
    ]);
    expect(a).toBe(b);
    const n = calls.length;
    expect(a.find((p) => p.kind === "ffmpeg")?.available).toBe(true);
    expect(a.find((p) => p.kind === "sox")?.available).toBe(false);
    expect(n).toBe(2); // ffmpeg + sox once each
    await probeRecordersAsync({ os: "win32" });
    expect(calls.length).toBe(n);
  });

  it("listInputDevicesAsync and voiceStatusAsync work without spawnSync", async () => {
    handler = (c, args) =>
      args.includes("-list_devices")
        ? { err: exit(1), stderr: '[dshow @ 0] "Mic" (audio)\n' }
        : c === "ffmpeg"
          ? {}
          : { err: Object.assign(new Error("x"), { code: "ENOENT" }) };
    const l = await listInputDevicesAsync({ os: "win32", prefer: "ffmpeg" });
    expect(l?.kind).toBe("ffmpeg");
    expect(l?.devices[0]?.name).toBe("Mic");
    resetProbeCache();
    const st = await voiceStatusAsync({ devices: true, modelsDir: "Z:/nope" });
    expect(st.recorder.candidates.length).toBe(4);
  });
});
