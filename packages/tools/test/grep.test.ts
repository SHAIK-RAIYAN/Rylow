import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeGrep,
  executeJsGrep,
  executeRipgrep,
  grepContract,
  isRipgrepAvailable,
} from "../src/search/grep.js";

describe("grep tool (M1-T09)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-grep-test-"));
    // Create directory structure
    await fs.mkdir(path.join(tmpDir, "src", "nested"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "docs"), { recursive: true });

    // Populate files
    await fs.writeFile(
      path.join(tmpDir, "src", "index.ts"),
      [
        'import { helper } from "./nested/util.js";',
        "",
        "export function main(): void {",
        '  console.log("hello world from Rylow!");',
        "  helper();",
        "}",
      ].join("\n"),
    );

    await fs.writeFile(
      path.join(tmpDir, "src", "nested", "util.ts"),
      ["export function helper(): string {", '  return "helper function inside nested";', "}"].join(
        "\n",
      ),
    );

    await fs.writeFile(
      path.join(tmpDir, "docs", "guide.md"),
      ["# Rylow User Guide", "", "Welcome to the Rylow CLI.", "Fast, reliable coding agent."].join(
        "\n",
      ),
    );

    // Secret file - MUST be ignored by grep
    await fs.writeFile(path.join(tmpDir, ".env"), "SECRET_KEY=super_secret_token_12345\n");

    // Binary file - null bytes should be skipped
    const binaryBuf = Buffer.from([0x00, 0x01, 0x02, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
    await fs.writeFile(path.join(tmpDir, "src", "sample.bin"), binaryBuf);
  });

  afterEach(async () => {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("satisfies tool contract specification", () => {
    expect(grepContract.name).toBe("grep");
    expect(grepContract.risk).toBe("R0");
    expect(grepContract.concurrencySafe).toBe(true);
  });

  it("enforces path jail boundaries", async () => {
    const resOutside = await executeGrep(
      {
        pattern: "Rylow",
        path: "../outside",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
    );
    expect(resOutside.ok).toBe(false);
    expect(resOutside.code).toBe("PATH_OUTSIDE_WORKSPACE");

    const resNotFound = await executeGrep(
      {
        pattern: "Rylow",
        path: "non-existent-folder",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
    );
    expect(resNotFound.ok).toBe(false);
    expect(resNotFound.code).toBe("NOT_FOUND");
  });

  it("JS fallback finds files, counts, and content correctly", async () => {
    // Mode files
    const resFiles = await executeJsGrep(
      {
        pattern: "Rylow",
        path: ".",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
      tmpDir,
    );
    expect(resFiles.engine).toBe("js");
    expect(resFiles.truncated).toBe(false);
    const files = resFiles.results.map((r) => r.path).sort();
    expect(files).toEqual(["docs/guide.md", "src/index.ts"]);

    // Mode count
    const resCount = await executeJsGrep(
      {
        pattern: "Rylow",
        path: ".",
        regex: true,
        caseInsensitive: false,
        mode: "count",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
      tmpDir,
    );
    const countGuide = resCount.results.find((r) => r.path === "docs/guide.md");
    expect(countGuide?.count).toBe(2);

    // Mode content
    const resContent = await executeJsGrep(
      {
        pattern: "export function",
        path: "src",
        regex: true,
        caseInsensitive: false,
        mode: "content",
        context: 0,
        maxResults: 100,
      },
      path.join(tmpDir, "src"),
      tmpDir,
    );
    expect(resContent.results.length).toBe(2);
    expect(resContent.results[0]?.text).toContain("export function main(): void {");
    expect(resContent.results[1]?.text).toContain("export function helper(): string {");
  });

  it("omits secret files (.env) in both JS and ripgrep engines", async () => {
    // JS engine
    const jsRes = await executeJsGrep(
      {
        pattern: "SECRET_KEY",
        path: ".",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
      tmpDir,
    );
    expect(jsRes.results).toHaveLength(0);

    // Ripgrep engine (if available)
    const hasRg = await isRipgrepAvailable();
    if (hasRg) {
      const rgRes = await executeRipgrep(
        {
          pattern: "SECRET_KEY",
          path: ".",
          regex: true,
          caseInsensitive: false,
          mode: "files",
          context: 0,
          maxResults: 100,
        },
        tmpDir,
        tmpDir,
      );
      expect(rgRes.results).toHaveLength(0);
    }
  });

  it("verifies parity between ripgrep and JS engines on search modes and options", async () => {
    const hasRg = await isRipgrepAvailable();
    if (!hasRg) {
      // If rg is not installed in the environment, skip ripgrep parity
      return;
    }

    // 1. Fixed string search case-insensitive
    const input1 = {
      pattern: "rylow",
      path: ".",
      regex: false,
      caseInsensitive: true,
      mode: "files" as const,
      context: 0,
      maxResults: 100,
    };
    const rg1 = await executeRipgrep(input1, tmpDir, tmpDir);
    const js1 = await executeJsGrep(input1, tmpDir, tmpDir);

    const rgFiles1 = rg1.results.map((r) => r.path).sort();
    const jsFiles1 = js1.results.map((r) => r.path).sort();
    expect(rgFiles1).toEqual(jsFiles1);

    // 2. Count mode parity
    const input2 = {
      pattern: "Rylow",
      path: ".",
      regex: true,
      caseInsensitive: false,
      mode: "count" as const,
      context: 0,
      maxResults: 100,
    };
    const rg2 = await executeRipgrep(input2, tmpDir, tmpDir);
    const js2 = await executeJsGrep(input2, tmpDir, tmpDir);

    const rgCounts = new Map(rg2.results.map((r) => [r.path, r.count]));
    const jsCounts = new Map(js2.results.map((r) => [r.path, r.count]));
    expect(rgCounts).toEqual(jsCounts);

    // 3. Glob filtering parity
    const input3 = {
      pattern: "function",
      path: ".",
      glob: "*.ts",
      regex: true,
      caseInsensitive: false,
      mode: "files" as const,
      context: 0,
      maxResults: 100,
    };
    const rg3 = await executeRipgrep(input3, tmpDir, tmpDir);
    const js3 = await executeJsGrep(input3, tmpDir, tmpDir);

    const rgFiles3 = rg3.results.map((r) => r.path).sort();
    const jsFiles3 = js3.results.map((r) => r.path).sort();
    expect(rgFiles3).toEqual(jsFiles3);
    expect(rgFiles3).toEqual(["src/index.ts", "src/nested/util.ts"]);
  });

  it("handles truncation properly when maxResults is exceeded", async () => {
    const res = await executeGrep(
      {
        pattern: "Rylow",
        path: ".",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 1,
      },
      tmpDir,
      { forceEngine: "js" },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.truncated).toBe(true);
      expect(res.data.results.length).toBe(1);
    }
  });

  it("skips binary files in JS fallback", async () => {
    const res = await executeJsGrep(
      {
        pattern: "Hello",
        path: ".",
        regex: true,
        caseInsensitive: false,
        mode: "files",
        context: 0,
        maxResults: 100,
      },
      tmpDir,
      tmpDir,
    );
    const paths = res.results.map((r) => r.path);
    expect(paths).not.toContain("src/sample.bin");
  });
});
