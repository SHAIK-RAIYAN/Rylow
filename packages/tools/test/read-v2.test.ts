import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeEditFile } from "../src/fs/edit-file.js";
import { executeReadFile, IMAGE_PART_MAX_BYTES, readFileContract } from "../src/fs/read-file.js";
import { executeReadMany } from "../src/fs/read-many.js";
import { ReadTracker } from "../src/fs/read-tracker.js";
import { executeWriteFile } from "../src/fs/write-file.js";

let root: string;
let tracker: ReadTracker;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-readv2-")));
  tracker = new ReadTracker();
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
const p = (rel: string) => path.join(root, rel);
const read = (input: Parameters<typeof executeReadFile>[0], extra = {}) =>
  executeReadFile(input, root, { readTracker: tracker, ...extra });

describe("read_file default window and hint", () => {
  it("returns 400 lines by default and says how to continue", async () => {
    await fs.writeFile(
      p("long.txt"),
      `${Array.from({ length: 1000 }, (_, i) => `l${i + 1}`).join("\n")}\n`,
    );
    const res = await read({ path: "long.txt" });
    expect(res.data?.endLine).toBe(400);
    expect(res.data?.totalLines).toBe(1000);
    expect(res.data?.content).toContain("more: offset=401");
    const next = await read({ path: "long.txt", offset: 401 });
    expect(next.data?.startLine).toBe(401);
    expect(next.data?.endLine).toBe(800);
  });
});

describe("repeated reads (dedup)", () => {
  it("answers an identical repeat with a short note, and refresh forces the text", async () => {
    await fs.writeFile(p("a.ts"), "one\ntwo\n");
    const first = await read({ path: "a.ts" });
    expect(first.data?.content).toContain("1\tone");
    const again = await read({ path: "a.ts" });
    expect(again.data?.unchanged).toBe(true);
    expect(again.data?.content).toContain("unchanged since your last read (read #1)");
    expect(again.data?.content).not.toContain("one");
    expect(again.data?.sha256).toBe(first.data?.sha256);
    const forced = await read({ path: "a.ts", refresh: true });
    expect(forced.data?.unchanged).toBeUndefined();
    expect(forced.data?.content).toContain("1\tone");
  });

  it("a different range is a new read", async () => {
    await fs.writeFile(p("b.ts"), "1\n2\n3\n4\n");
    await read({ path: "b.ts", offset: 1, limit: 2 });
    const other = await read({ path: "b.ts", offset: 3, limit: 2 });
    expect(other.data?.unchanged).toBeUndefined();
    expect(other.data?.content).toContain("3\t3");
  });

  it("an edit, a write or an outside change invalidates it", async () => {
    await fs.writeFile(p("c.ts"), "alpha\nbeta\n");
    await read({ path: "c.ts" });
    const edit = await executeEditFile(
      { path: "c.ts", edits: [{ old: "alpha", new: "ALPHA", replaceAll: false }] },
      root,
      { readTracker: tracker },
    );
    expect(edit.ok).toBe(true);
    const afterEdit = await read({ path: "c.ts" });
    expect(afterEdit.data?.unchanged).toBeUndefined();
    expect(afterEdit.data?.content).toContain("ALPHA");

    await read({ path: "c.ts" });
    await executeWriteFile({ path: "c.ts", content: "new body\n", createDirs: true }, root, {
      readTracker: tracker,
    });
    expect((await read({ path: "c.ts" })).data?.content).toContain("new body");

    await fs.writeFile(p("c.ts"), "changed outside\n");
    const outside = await read({ path: "c.ts" });
    expect(outside.data?.unchanged).toBeUndefined();
    expect(outside.data?.content).toContain("changed outside");
  });

  it("read_many does not dedup into notes it cannot explain (still returns text)", async () => {
    await fs.writeFile(p("d.ts"), "x\n");
    const res = await executeReadMany({ items: [{ path: "d.ts" }], maxTotalLines: 100 }, root, {
      readTracker: tracker,
    });
    expect(JSON.stringify(res.data)).toContain("1\\tx");
  });
});

describe("nested instructions injection", () => {
  it("read_file and edit_file append what the injected function returns", async () => {
    await fs.mkdir(p("pkg"), { recursive: true });
    await fs.writeFile(p("pkg/f.ts"), "const a = 1;\n");
    const seen: string[] = [];
    const nestedInstructions = async (abs: string) => {
      seen.push(abs);
      return seen.length === 1 ? "[Instructions for pkg/]\nUse tabs." : undefined;
    };
    const r = await read({ path: "pkg/f.ts" }, { nestedInstructions });
    expect(r.data?.instructions).toContain("Use tabs.");
    expect(readFileContract.render?.(r.data as never, { ok: true }).modelText).toContain(
      "Use tabs.",
    );
    expect(seen[0]).toBe(path.join(root, "pkg", "f.ts"));
    const e = await executeEditFile(
      { path: "pkg/f.ts", edits: [{ old: "1", new: "2", replaceAll: false }] },
      root,
      { readTracker: tracker, nestedInstructions },
    );
    expect(e.ok).toBe(true);
    expect(e.data?.instructions).toBeUndefined();
    expect(seen).toHaveLength(2);
  });
});

describe("images", () => {
  const png = (n: number) =>
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(n, 1)]);

  it("small image is attached as an image part for a vision model", async () => {
    await fs.writeFile(p("s.png"), png(100));
    const res = await read({ path: "s.png" }, { allowImages: true });
    expect(res.images).toHaveLength(1);
    expect(res.images?.[0]?.mediaType).toBe("image/png");
    expect(res.data?.content).toContain("Attached as an image");
    const text = readFileContract.render?.(res.data as never, { ok: true }).modelText ?? "";
    expect(text).not.toContain(res.images?.[0]?.base64 ?? "zzz");
  });

  it("degrades to size and type when the model cannot see, or the image is over 4 MB", async () => {
    await fs.writeFile(p("s.png"), png(100));
    const blind = await read({ path: "s.png" }, { allowImages: false });
    expect(blind.images).toBeUndefined();
    expect(blind.data?.image).toBeUndefined();
    expect(blind.data?.content).toContain("cannot view images");
    await fs.writeFile(p("big.png"), png(IMAGE_PART_MAX_BYTES + 10));
    const big = await read({ path: "big.png" }, { allowImages: true });
    expect(big.ok).toBe(true);
    expect(big.images).toBeUndefined();
    expect(big.data?.content).toContain("Not attached");
  });

  it("read_many never attaches images", async () => {
    await fs.writeFile(p("s.png"), png(100));
    const res = await executeReadMany({ items: [{ path: "s.png" }], maxTotalLines: 100 }, root, {
      readTracker: tracker,
    });
    expect(res.images).toBeUndefined();
    expect(JSON.stringify(res.data)).toContain("Not attached");
  });
});
