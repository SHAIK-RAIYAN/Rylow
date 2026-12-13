import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeGlob,
  executeGrep,
  executeListDir,
  grepInputSchema,
  isRipgrepAvailable,
} from "../src/index.js";

const grepInput = (pattern: string, extra: Record<string, unknown> = {}) =>
  grepInputSchema.parse({ pattern, ...extra });

describe("search tool quality (Phase 07)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-search-"));
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "build"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "logs"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, ".gitignore"), "build/\nlogs/*.log\n!logs/keep.log\n");
    await fs.writeFile(path.join(tmpDir, "src", "a.ts"), "export const needle = 1;\n-foo flag\n");
    await fs.writeFile(path.join(tmpDir, "build", "out.js"), "var needle = 1;\n");
    await fs.writeFile(path.join(tmpDir, "logs", "drop.log"), "needle\n");
    await fs.writeFile(path.join(tmpDir, "logs", "keep.log"), "needle\n");
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("grep (P07-T05)", () => {
    it("JS engine honors .gitignore, including negation", async () => {
      const res = await executeGrep(grepInput("needle"), tmpDir, { forceEngine: "js" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.results.map((r) => r.path)).toEqual(["logs/keep.log", "src/a.ts"]);
    });

    it("JS engine honors a parent .gitignore when searching a subdirectory", async () => {
      const res = await executeGrep(grepInput("needle", { path: "logs" }), tmpDir, {
        forceEngine: "js",
      });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.results.map((r) => r.path)).toEqual(["logs/keep.log"]);
    });

    it("JS engine finds a pattern that starts with '-'", async () => {
      const res = await executeGrep(grepInput("-foo", { mode: "content" }), tmpDir, {
        forceEngine: "js",
      });
      expect(res.ok).toBe(true);
      if (res.ok)
        expect(res.data.results).toEqual([{ path: "src/a.ts", line: 2, text: "-foo flag" }]);
    });

    it("JS engine terminates on a symlink loop", async () => {
      // A junction needs no privileges on Windows; elsewhere this is a plain dir symlink.
      await fs.symlink(tmpDir, path.join(tmpDir, "src", "loop"), "junction");
      const res = await executeGrep(grepInput("needle"), tmpDir, { forceEngine: "js" });
      expect(res.ok).toBe(true);
      if (res.ok)
        expect(res.data.results.map((r) => r.path)).toEqual(["logs/keep.log", "src/a.ts"]);
    });

    it("JS engine searches a single file path", async () => {
      const res = await executeGrep(grepInput("needle", { path: "src/a.ts" }), tmpDir, {
        forceEngine: "js",
      });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.results).toEqual([{ path: "src/a.ts" }]);
    });

    it("truncated is only set when more results exist", async () => {
      const exact = await executeGrep(grepInput("needle", { maxResults: 2 }), tmpDir, {
        forceEngine: "js",
      });
      expect(exact.ok && exact.data.truncated).toBe(false);
      const over = await executeGrep(grepInput("needle", { maxResults: 1 }), tmpDir, {
        forceEngine: "js",
      });
      expect(over.ok && over.data.truncated).toBe(true);
    });

    it("maxResults is bounded to 1..1000", () => {
      expect(grepInputSchema.safeParse({ pattern: "x", maxResults: 0 }).success).toBe(false);
      expect(grepInputSchema.safeParse({ pattern: "x", maxResults: 1001 }).success).toBe(false);
    });

    it("ripgrep engine matches JS: .gitignore outside git, '-foo', counts", async () => {
      if (!(await isRipgrepAvailable())) return;
      const files = await executeGrep(grepInput("needle"), tmpDir, { forceEngine: "ripgrep" });
      expect(files.ok).toBe(true);
      if (files.ok) {
        expect(files.data.engine).toBe("ripgrep");
        expect(files.data.results.map((r) => r.path)).toEqual(["logs/keep.log", "src/a.ts"]);
      }
      const dash = await executeGrep(grepInput("-foo", { mode: "content" }), tmpDir, {
        forceEngine: "ripgrep",
      });
      expect(dash.ok && dash.data.results).toEqual([
        { path: "src/a.ts", line: 2, text: "-foo flag" },
      ]);
      const count = await executeGrep(grepInput("needle", { mode: "count" }), tmpDir, {
        forceEngine: "ripgrep",
      });
      expect(count.ok && count.data.results).toEqual([
        { path: "logs/keep.log", count: 1 },
        { path: "src/a.ts", count: 1 },
      ]);
      const capped = await executeGrep(grepInput("needle", { maxResults: 1 }), tmpDir, {
        forceEngine: "ripgrep",
      });
      expect(capped.ok && capped.data.results.length).toBe(1);
    });
  });

  describe("glob and list_dir honor .gitignore (P07-T05)", () => {
    it("glob skips ignored files", async () => {
      const res = await executeGlob({ pattern: "**/*", path: ".", maxResults: 100 }, tmpDir);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.matches).not.toContain("build/out.js");
      expect(res.data.matches).not.toContain("logs/drop.log");
      expect(res.data.matches).toContain("logs/keep.log");
    });

    it("glob in a subdirectory returns workspace-relative paths (P07-T06)", async () => {
      const res = await executeGlob({ pattern: "*.ts", path: "src", maxResults: 100 }, tmpDir);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.matches).toEqual(["src/a.ts"]);
    });

    it("glob sorts all matches by mtime before applying the limit (P07-T06)", async () => {
      const files = ["z1.md", "z2.md", "z3.md", "z4.md"];
      for (const [i, f] of files.entries()) {
        const full = path.join(tmpDir, f);
        await fs.writeFile(full, f);
        // z1 is newest; walk order (alphabetical) finds it first only by luck otherwise.
        const t = new Date(Date.UTC(2024, 0, 1) + (files.length - i) * 60_000);
        await fs.utimes(full, t, t);
      }
      const newest = path.join(tmpDir, "z4.md");
      const t = new Date(Date.UTC(2025, 0, 1));
      await fs.utimes(newest, t, t);
      const res = await executeGlob({ pattern: "*.md", path: ".", maxResults: 2 }, tmpDir);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.matches).toEqual(["z4.md", "z1.md"]);
      expect(res.data.truncated).toBe(true);
    });

    it("list_dir skips ignored entries and does not follow symlinks", async () => {
      await fs.symlink(tmpDir, path.join(tmpDir, "src", "loop"), "junction");
      const res = await executeListDir(
        { path: ".", depth: 6, includeHidden: false, maxEntries: 500 },
        tmpDir,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.tree).not.toContain("build/");
      expect(res.data.tree).not.toContain("drop.log");
      expect(res.data.tree).toContain("keep.log");
      expect(res.data.tree).toContain("loop@");
      expect(res.data.truncated).toBe(false);
    });
  });
});
