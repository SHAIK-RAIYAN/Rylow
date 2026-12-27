import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureModelList, installedModels, isInstalled } from "../src/download.js";
import type { ModelEntry } from "../src/manifest.js";
import { modelsDir } from "../src/paths.js";
import type { DownloadProgress } from "../src/types.js";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let server: http.Server;
let base = "";
let tmp = "";
const files = new Map<string, Buffer>();
const hits: { url: string; range: string | undefined }[] = [];
let dropFirstAt: number | null = null; // bytes sent before the first connection dies
let ignoreRange = false;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-dl-"));
  server = http.createServer((req, res) => {
    const body = files.get(req.url ?? "");
    hits.push({ url: req.url ?? "", range: req.headers.range });
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    let start = 0;
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? "");
    if (m && !ignoreRange) start = Number(m[1]);
    if (m && !ignoreRange) {
      res.writeHead(206, {
        "content-range": `bytes ${start}-${body.length - 1}/${body.length}`,
        "content-length": body.length - start,
      });
    } else {
      res.writeHead(200, { "content-length": body.length });
    }
    if (dropFirstAt !== null && start === 0) {
      const cut = dropFirstAt;
      dropFirstAt = null;
      res.write(body.subarray(0, cut));
      setTimeout(() => req.socket.destroy(), 20);
      return;
    }
    res.end(body.subarray(start));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function entry(id: string, body: Buffer, over: Partial<ModelEntry> = {}): ModelEntry {
  files.set(`/${id}.bin`, body);
  return {
    id,
    label: id,
    role: "vad",
    kind: "file",
    url: `${base}/${id}.bin`,
    sizeBytes: body.length,
    sha256: sha(body),
    license: "MIT",
    licenseNote: "test",
    keep: [`${id}.onnx`],
    enabled: true,
    ramMb: 1,
    ...over,
  };
}

describe("ensureModels", () => {
  it("downloads, verifies, installs atomically and reports progress", async () => {
    const root = path.join(tmp, "a");
    const m = entry("alpha", Buffer.alloc(300_000, 7));
    const events: DownloadProgress[] = [];
    const res = await ensureModelList([m], root, (p) => events.push(p), {});
    expect(fs.readFileSync(path.join(res.dirs.alpha as string, "alpha.onnx")).length).toBe(300_000);
    expect(isInstalled(root, m)).toBe(true);
    expect(events.at(-1)?.phase).toBe("done");
    expect(events.some((e) => e.phase === "verify")).toBe(true);
    expect(fs.readdirSync(root).filter((n) => n.startsWith(".stage"))).toEqual([]);
    // second run is a no-op skip
    hits.length = 0;
    const again: DownloadProgress[] = [];
    await ensureModelList([m], root, (p) => again.push(p), {});
    expect(hits).toEqual([]);
    expect(again[0]?.phase).toBe("skip");
  });

  it("resumes a partial file with a Range request", async () => {
    const root = path.join(tmp, "b");
    const body = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));
    const m = entry("beta", body);
    fs.mkdirSync(path.join(root, ".partial"), { recursive: true });
    fs.writeFileSync(path.join(root, ".partial", "beta.onnx.part"), body.subarray(0, 120_000));
    hits.length = 0;
    await ensureModelList([m], root, undefined, {});
    expect(hits[0]?.range).toBe("bytes=120000-");
    expect(sha(fs.readFileSync(path.join(root, "beta", "beta.onnx")))).toBe(m.sha256);
  });

  it("retries after a dropped connection and resumes", async () => {
    const root = path.join(tmp, "c");
    const m = entry("gamma", Buffer.alloc(500_000, 3));
    dropFirstAt = 100_000;
    hits.length = 0;
    await ensureModelList([m], root, undefined, { retryDelayMs: 1 });
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[1]?.range).toMatch(/^bytes=\d+-$/);
    expect(isInstalled(root, m)).toBe(true);
  });

  it("restarts when the server ignores Range", async () => {
    const root = path.join(tmp, "d");
    const body = Buffer.alloc(150_000, 9);
    const m = entry("delta", body);
    fs.mkdirSync(path.join(root, ".partial"), { recursive: true });
    fs.writeFileSync(path.join(root, ".partial", "delta.onnx.part"), body.subarray(0, 50_000));
    ignoreRange = true;
    try {
      await ensureModelList([m], root, undefined, {});
    } finally {
      ignoreRange = false;
    }
    expect(isInstalled(root, m)).toBe(true);
  });

  it("rejects a checksum mismatch with MODEL_DOWNLOAD_FAILED and removes the file", async () => {
    const root = path.join(tmp, "e");
    const m = entry("eps", Buffer.alloc(10_000, 1), { sha256: "0".repeat(64) });
    await expect(ensureModelList([m], root, undefined, {})).rejects.toMatchObject({
      code: "MODEL_DOWNLOAD_FAILED",
    });
    expect(isInstalled(root, m)).toBe(false);
    expect(fs.existsSync(path.join(root, ".partial", "eps.onnx.part"))).toBe(false);
  });

  it("maps a 404 to MODEL_DOWNLOAD_FAILED without retrying", async () => {
    const root = path.join(tmp, "f");
    const m = entry("zeta", Buffer.alloc(10, 1), { url: `${base}/nope.bin` });
    hits.length = 0;
    await expect(ensureModelList([m], root, undefined, {})).rejects.toMatchObject({
      code: "MODEL_DOWNLOAD_FAILED",
    });
    expect(hits.length).toBe(1);
  });

  it("can be cancelled and leaves the partial file", async () => {
    const root = path.join(tmp, "g");
    const m = entry("eta", Buffer.alloc(400_000, 5));
    const ac = new AbortController();
    const p = ensureModelList(
      [m],
      root,
      (e) => {
        if (e.phase === "download") ac.abort();
      },
      { signal: ac.signal },
    );
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(isInstalled(root, m)).toBe(false);
  });

  it("installs an archive: extracts, keeps listed files, strips the top folder", async () => {
    const root = path.join(tmp, "h");
    const src = path.join(tmp, "h-src", "model-top");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "tokens.txt"), "a 1\n");
    fs.writeFileSync(path.join(src, "model.int8.onnx"), "weights");
    fs.writeFileSync(path.join(src, "extra-fp32.onnx"), "big");
    const tgz = path.join(tmp, "h-src", "m.tar.gz");
    execFileSync("tar", ["-czf", "m.tar.gz", "model-top"], { cwd: path.join(tmp, "h-src") });
    const m = entry("theta", fs.readFileSync(tgz), {
      kind: "archive",
      url: `${base}/theta.tar.gz`,
      keep: ["tokens.txt", "model.int8.onnx"],
    });
    files.set("/theta.tar.gz", fs.readFileSync(tgz));
    await ensureModelList([m], root, undefined, {});
    expect(fs.readdirSync(path.join(root, "theta")).sort()).toEqual([
      ".rylow-model.json",
      "model.int8.onnx",
      "tokens.txt",
    ]);
  });

  it("a failed write rejects the download instead of crashing the process", async () => {
    const root = path.join(tmp, "w");
    const m = entry("omega", Buffer.alloc(120_000, 5));
    // A directory where the partial file belongs: opening it for writing fails.
    fs.mkdirSync(path.join(root, ".partial", "omega.onnx.part"), { recursive: true });
    await expect(ensureModelList([m], root, undefined, { retries: 0 })).rejects.toMatchObject({
      code: "MODEL_DOWNLOAD_FAILED",
    });
    expect(isInstalled(root, m)).toBe(false);
  });

  it("installedModels reports per-profile state", () => {
    const rows = installedModels("standard", { dir: path.join(tmp, "empty") });
    expect(rows.map((r) => r.id)).toEqual([
      "silero-vad",
      "stream-zipformer-en",
      "punct-en",
      "moonshine-base-en",
    ]);
    expect(rows.every((r) => !r.installed)).toBe(true);
  });
});

describe("modelsDir", () => {
  it("picks the OS cache dir", () => {
    expect(
      modelsDir({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a"),
    ).toBe("C:\\Users\\a\\AppData\\Local\\rylow\\models");
    expect(modelsDir({}, "darwin", "/Users/a")).toBe("/Users/a/Library/Caches/rylow/models");
    expect(modelsDir({ XDG_CACHE_HOME: "/x/cache" }, "linux", "/home/a")).toBe(
      "/x/cache/rylow/models",
    );
    expect(modelsDir({}, "linux", "/home/a")).toBe("/home/a/.cache/rylow/models");
    expect(modelsDir({ RYLOW_VOICE_MODELS_DIR: path.resolve("/m") }, "linux", "/h")).toBe(
      path.resolve("/m"),
    );
  });
});
