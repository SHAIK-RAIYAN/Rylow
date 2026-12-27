import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeGlob, globContract } from "../src/fs/glob.js";
import { executeReadFile, readFileContract } from "../src/fs/read-file.js";
import { executeReadMany, readManyContract } from "../src/fs/read-many.js";
import { executeReadArtifact } from "../src/meta/read-artifact.js";
import { executeGrep, executeJsGrep, grepContract } from "../src/search/grep.js";

let root: string;
const AWS = "AKIAIOSFODNN7EXAMPLE";

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-read-hard-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
const write = async (rel: string, content: string | Buffer) => {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
};

describe("read_file budget and paging (TOOLS-READ-02/04)", () => {
  it("caps one read near 25 KB and says where to continue", async () => {
    const lines = Array.from(
      { length: 1500 },
      (_, i) => `const value${i} = ${i}; // padding padding`,
    );
    await write("big.ts", `${lines.join("\n")}\n`);
    const res = await executeReadFile({ path: "big.ts", limit: 1500 }, root);
    expect(res.ok).toBe(true);
    const bytes = Buffer.byteLength(res.data?.content ?? "", "utf8");
    expect(bytes).toBeLessThan(26_000);
    expect(res.data?.endLine).toBeLessThan(1500);
    expect(res.data?.content).toContain(`more: offset=${(res.data?.endLine ?? 0) + 1}`);
    const rendered = readFileContract.render?.(res.data as never, { ok: true });
    expect(rendered?.modelText).toContain("big.ts lines 1-");
    expect(rendered?.modelText).not.toContain("{");
  });

  it("counts lines without a phantom empty last line and rejects an offset past the end", async () => {
    await write("a.txt", "a\nb\n");
    const res = await executeReadFile({ path: "a.txt" }, root);
    expect(res.data?.totalLines).toBe(2);
    expect(res.data?.endLine).toBe(2);
    const past = await executeReadFile({ path: "a.txt", offset: 9 }, root);
    expect(past.ok).toBe(false);
    expect(past.code).toBe("OFFSET_PAST_END");
  });

  it("reads UTF-16 and Latin-1 text instead of calling it binary (G11)", async () => {
    await write(
      "u16.txt",
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hello\n", "utf16le")]),
    );
    const u = await executeReadFile({ path: "u16.txt" }, root);
    expect(u.ok).toBe(true);
    expect(u.data?.encoding).toBe("utf16le");
    expect(u.data?.content).toContain("hello");
    await write("l1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    const l = await executeReadFile({ path: "l1.txt" }, root);
    expect(l.data?.encoding).toBe("latin1");
    expect(l.data?.content).toContain("café");
  });

  it("image render carries no base64 (TOOLS-READ-01)", async () => {
    await write("p.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
    const res = await executeReadFile({ path: "p.png" }, root);
    expect(res.data?.image).toBeDefined();
    const text = readFileContract.render?.(res.data as never, { ok: true }).modelText ?? "";
    expect(text).toContain("Image file");
    expect(text).not.toContain(res.data?.image?.base64 ?? "zzz");
  });
});

describe("read_many (GAP-WINDOWS-PATHS-UNICODE-SWEEP-22)", () => {
  it("never inlines base64 and stays under one byte budget", async () => {
    const png = Buffer.alloc(200_000, 7);
    for (let i = 0; i < 5; i++) await write(`img${i}.png`, png);
    for (let i = 0; i < 6; i++) await write(`f${i}.txt`, `${"x".repeat(9000)}\n`);
    const res = await executeReadMany(
      {
        items: [
          ...Array.from({ length: 5 }, (_, i) => ({ path: `img${i}.png` })),
          ...Array.from({ length: 6 }, (_, i) => ({ path: `f${i}.txt` })),
        ],
        maxTotalLines: 3000,
      },
      root,
    );
    const json = JSON.stringify(res.data);
    expect(json).not.toContain(png.toString("base64").slice(0, 100));
    const rendered = readManyContract.render?.(res.data as never, { ok: true }).modelText ?? "";
    expect(Buffer.byteLength(rendered, "utf8")).toBeLessThan(32 * 1024);
  });

  it("rejects maxTotalLines below 1", () => {
    expect(
      readManyContract.inputSchema.safeParse({ items: [{ path: "a" }], maxTotalLines: 0 }).success,
    ).toBe(false);
  });
});

describe("grep (TOOLS-GREP-01..06)", () => {
  it("redacts secrets in content results on both engines", async () => {
    await write("src/config.ts", `export const key = "${AWS}";\n`);
    const input = grepContract.inputSchema.parse({ pattern: "AKIA", mode: "content" });
    const js = await executeGrep(input, root, { forceEngine: "js" });
    expect(JSON.stringify(js.data)).not.toContain(AWS);
    expect(js.data?.results[0]?.text).toContain("[REDACTED");
    if (js.data) {
      const { isRipgrepAvailable } = await import("../src/search/grep.js");
      if (await isRipgrepAvailable()) {
        const rg = await executeGrep(input, root, { forceEngine: "ripgrep" });
        expect(JSON.stringify(rg.data)).not.toContain(AWS);
      }
    }
  });

  it("searches hidden directories and skips nested node_modules on both engines", async () => {
    await write(".github/workflows/ci.yml", "needle: yes\n");
    await write("packages/a/node_modules/dep/index.js", "needle in dep\n");
    await write("packages/a/dist/out.js", "needle in dist\n");
    await write("src/a.ts", "needle in src\n");
    const input = grepContract.inputSchema.parse({ pattern: "needle", mode: "files" });
    const engines: Array<"js" | "ripgrep"> = ["js"];
    const { isRipgrepAvailable } = await import("../src/search/grep.js");
    if (await isRipgrepAvailable()) engines.push("ripgrep");
    for (const forceEngine of engines) {
      const res = await executeGrep(input, root, { forceEngine });
      const files = res.data?.results.map((r) => r.path).sort();
      expect(files, forceEngine).toEqual([".github/workflows/ci.yml", "src/a.ts"]);
    }
  });

  it("count mode is not capped by maxResults and a workspace-relative glob works", async () => {
    await write("packages/core/src/a.ts", `${"hit\n".repeat(30)}`);
    const input = grepContract.inputSchema.parse({
      pattern: "hit",
      mode: "count",
      maxResults: 5,
      path: "packages/core",
      glob: "packages/core/src/**/*.ts",
    });
    const engines: Array<"js" | "ripgrep"> = ["js"];
    const { isRipgrepAvailable } = await import("../src/search/grep.js");
    if (await isRipgrepAvailable()) engines.push("ripgrep");
    for (const forceEngine of engines) {
      const res = await executeGrep(input, root, { forceEngine });
      expect(res.data?.results, forceEngine).toEqual([
        { path: "packages/core/src/a.ts", count: 30 },
      ]);
    }
  });

  it("an aborted signal stops the JS walk early", async () => {
    for (let i = 0; i < 40; i++) await write(`d/f${i}.txt`, "needle\n");
    const ac = new AbortController();
    ac.abort();
    const out = await executeJsGrep(
      grepContract.inputSchema.parse({ pattern: "needle" }),
      root,
      root,
      ac.signal,
    );
    expect(out.results.length).toBe(0);
  });
});

describe("glob (GAP-...-23/24)", () => {
  it("rejects limits below 1 and a file as search path", async () => {
    expect(globContract.inputSchema.safeParse({ pattern: "*", maxResults: 0 }).success).toBe(false);
    await write("f.txt", "x");
    const res = await executeGlob(
      globContract.inputSchema.parse({ pattern: "*", path: "f.txt" }),
      root,
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NOT_A_DIRECTORY");
  });

  it("matches case-insensitively on Windows and macOS", async () => {
    await write("README.MD", "x");
    const res = await executeGlob(globContract.inputSchema.parse({ pattern: "**/*.md" }), root);
    const insensitive = process.platform === "win32" || process.platform === "darwin";
    expect(res.data?.matches.includes("README.MD")).toBe(insensitive);
  });
});

describe("read_artifact pages stay inside the budget", () => {
  it("cuts a page by bytes and renders a continue hint", async () => {
    const text = Array.from({ length: 2000 }, (_, i) => `${i} ${"y".repeat(60)}`).join("\n");
    const res = await executeReadArtifact(
      { id: `sha256:${"a".repeat(64)}`, limit: 2000 },
      { readArtifact: async () => Buffer.from(text) },
    );
    expect(Buffer.byteLength(res.data?.content ?? "", "utf8")).toBeLessThan(29_000);
    expect(res.data?.endLine).toBeLessThan(2000);
  });
});
