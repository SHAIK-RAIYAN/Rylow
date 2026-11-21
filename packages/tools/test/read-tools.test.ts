import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeGlob,
  executeListDir,
  executeReadFile,
  executeReadMany,
  type ReadFileOutput,
} from "../src/index.js";
import { executeBatch } from "../src/meta/batch.js";

describe("Read Tools (M1-T08)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-read-tools-"));

    // Set up test workspace structure
    await fs.writeFile(path.join(tempDir, "file1.txt"), "line 1\nline 2\nline 3\nline 4\nline 5\n");
    await fs.mkdir(path.join(tempDir, "src", "nested"), { recursive: true });
    await fs.writeFile(path.join(tempDir, "src", "main.ts"), "console.log('hello world');\n");
    await fs.writeFile(path.join(tempDir, "src", "nested", "util.ts"), "export const util = 42;\n");

    // Create a long line
    const longLine = "a".repeat(2500);
    await fs.writeFile(path.join(tempDir, "long.txt"), `${longLine}\nsecond line\n`);

    // Create a binary file
    const binaryBuf = Buffer.from([0, 1, 2, 3, 4, 0, 5, 6]);
    await fs.writeFile(path.join(tempDir, "binary.bin"), binaryBuf);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe("read_file", () => {
    it("reads file with cat -n line numbering, totalLines and sha256", async () => {
      const res = await executeReadFile({ path: "file1.txt" }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data).toBeDefined();
      expect(res.data?.totalLines).toBe(6);
      expect(res.data?.content).toContain("1\tline 1");
      expect(res.data?.content).toContain("5\tline 5");
      expect(res.data?.sha256).toHaveLength(64);
    });

    it("respects offset and limit pagination", async () => {
      const res = await executeReadFile({ path: "file1.txt", offset: 2, limit: 3 }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data?.startLine).toBe(2);
      expect(res.data?.endLine).toBe(4);
      expect(res.data?.content).toContain("2\tline 2");
      expect(res.data?.content).not.toContain("1\tline 1");
      expect(res.data?.content).not.toContain("5\tline 5");
    });

    it("truncates lines exceeding 2000 characters with an explicit marker", async () => {
      const res = await executeReadFile({ path: "long.txt" }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data?.content).toContain("⟦truncated line: 2500 chars⟧");
    });

    it("returns NOT_FOUND for non-existent file", async () => {
      const res = await executeReadFile({ path: "does-not-exist.txt" }, tempDir);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("NOT_FOUND");
    });

    it("returns IS_DIRECTORY when path points to a directory", async () => {
      const res = await executeReadFile({ path: "src" }, tempDir);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("IS_DIRECTORY");
    });

    it("returns BINARY_FILE when reading binary content", async () => {
      const res = await executeReadFile({ path: "binary.bin" }, tempDir);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("BINARY_FILE");
    });

    it("returns PATH_OUTSIDE_WORKSPACE when path escapes jail", async () => {
      const res = await executeReadFile({ path: "../outside.txt" }, tempDir);
      expect(res.ok).toBe(false);
      expect(res.code).toBe("PATH_OUTSIDE_WORKSPACE");
    });
  });

  describe("read_many", () => {
    it("reads multiple files and isolates individual errors", async () => {
      const res = await executeReadMany(
        {
          items: [
            { path: "file1.txt", limit: 2 },
            { path: "missing.txt" },
            { path: "src/main.ts" },
          ],
          maxTotalLines: 100,
        },
        tempDir,
      );

      expect(res.ok).toBe(true);
      expect(res.data?.files).toHaveLength(3);

      const file1 = res.data?.files[0] as ReadFileOutput;
      expect(file1.content).toContain("1\tline 1");

      const fileMissing = res.data?.files[1] as { path: string; error: string };
      expect(fileMissing.error).toContain("NOT_FOUND");

      const fileMain = res.data?.files[2] as ReadFileOutput;
      expect(fileMain.content).toContain("console.log");
    });

    it("enforces shared line budget across items", async () => {
      const res = await executeReadMany(
        {
          items: [
            { path: "file1.txt" }, // has 6 lines
            { path: "src/main.ts" },
          ],
          maxTotalLines: 4, // budget is only 4 lines!
        },
        tempDir,
      );

      expect(res.ok).toBe(true);
      const file1 = res.data?.files[0] as ReadFileOutput;
      expect(file1.endLine).toBe(4);

      const file2 = res.data?.files[1] as { path: string; error: string };
      expect(file2.error).toContain("Budget exceeded");
    });
  });

  describe("list_dir", () => {
    it("formats an indented ASCII tree with directory slashes", async () => {
      const res = await executeListDir({ path: "." }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data?.tree).toContain("file1.txt");
      expect(res.data?.tree).toContain("src/");
      expect(res.data?.tree).toContain("  main.ts");
    });

    it("respects max depth limitation", async () => {
      const res = await executeListDir({ path: ".", depth: 1 }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data?.tree).toContain("src/");
      // Should not contain nested util.ts at depth 1
      expect(res.data?.tree).not.toContain("util.ts");
    });
  });

  describe("glob", () => {
    it("finds matching files matching glob pattern sorted by mtime", async () => {
      const res = await executeGlob({ pattern: "**/*.ts" }, tempDir);
      expect(res.ok).toBe(true);
      expect(res.data?.matches).toContain("src/main.ts");
      expect(res.data?.matches).toContain("src/nested/util.ts");
      expect(res.data?.matches).not.toContain("file1.txt");
    });
  });

  describe("batch", () => {
    it("executes valid R0 concurrencySafe tools in parallel", async () => {
      const mockCtx = {
        getToolRisk: (name: string) => {
          if (name === "read_file" || name === "glob") {
            return { risk: "R0", concurrencySafe: true };
          }
          if (name === "write_file") {
            return { risk: "R1", concurrencySafe: false };
          }
          return undefined;
        },
        executeTool: async (name: string, input: Record<string, unknown>) => ({
          ok: true,
          data: { echoedTool: name, input },
        }),
      };

      const res = await executeBatch(
        {
          calls: [
            { tool: "read_file", input: { path: "file1.txt" } },
            { tool: "glob", input: { pattern: "*.ts" } },
          ],
        },
        mockCtx,
      );

      expect(res.ok).toBe(true);
      expect(res.data?.results).toHaveLength(2);
      expect(res.data?.results[0]?.tool).toBe("read_file");
      expect(res.data?.results[1]?.tool).toBe("glob");
    });

    it("rejects nested batch calls with POLICY_DENIED", async () => {
      const mockCtx = {
        getToolRisk: (_name: string) => ({ risk: "R0", concurrencySafe: true }),
        executeTool: async () => ({ ok: true }),
      };

      const res = await executeBatch(
        {
          calls: [{ tool: "batch", input: {} }],
        },
        mockCtx,
      );

      expect(res.ok).toBe(false);
      expect(res.code).toBe("POLICY_DENIED");
      expect(res.error).toContain("Nested batch calls are not permitted");
    });

    it("rejects modifying or R1+ tools inside batch with POLICY_DENIED", async () => {
      const mockCtx = {
        getToolRisk: (name: string) => {
          if (name === "write_file") {
            return { risk: "R1", concurrencySafe: false };
          }
          return { risk: "R0", concurrencySafe: true };
        },
        executeTool: async () => ({ ok: true }),
      };

      const res = await executeBatch(
        {
          calls: [
            { tool: "read_file", input: {} },
            { tool: "write_file", input: {} },
          ],
        },
        mockCtx,
      );

      expect(res.ok).toBe(false);
      expect(res.code).toBe("POLICY_DENIED");
      expect(res.error).toContain("Only R0 concurrency-safe tools are permitted");
    });
  });
});
