import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeRepoMap, repoMapContract } from "../src/search/repo-map.js";

describe("repo_map Tool Contract and Execution", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-repomap-tool-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("defines contract adhering to specification", () => {
    expect(repoMapContract.name).toBe("repo_map");
    expect(repoMapContract.risk).toBe("R0");
    expect(repoMapContract.concurrencySafe).toBe(true);
    expect(repoMapContract.inputSchema).toBeDefined();
    expect(repoMapContract.outputSchema).toBeDefined();
  });

  it("rejects path traversal escaping jail with PATH_OUTSIDE_WORKSPACE", async () => {
    const res = await executeRepoMap({ path: "../outside-jail", maxTokens: 2000 }, tmpDir);

    expect(res.ok).toBe(false);
    expect(res.code).toBe("PATH_OUTSIDE_WORKSPACE");
  });

  it("executes injected buildRepoMap handler seamlessly", async () => {
    let capturedOptions: unknown = null;

    const mockBuild = async (opts: {
      targetPath: string;
      query?: string | undefined;
      maxTokens?: number | undefined;
    }) => {
      capturedOptions = opts;
      return {
        map: "src/auth.ts\n  class AuthService\nsrc/api.ts\n  function handle()",
        files: 2,
        engine: "regex" as const,
        stale: false,
      };
    };

    const res = await executeRepoMap(
      { path: ".", query: "auth service", maxTokens: 1500 },
      tmpDir,
      { buildRepoMap: mockBuild },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.files).toBe(2);
    expect(res.data.engine).toBe("regex");
    expect(res.data.map).toContain("src/auth.ts");
    expect(res.data.map).toContain("AuthService");
    expect(capturedOptions).toEqual({
      targetPath: path.resolve(tmpDir, "."),
      query: "auth service",
      maxTokens: 1500,
    });
  });

  it("runs standalone fallback mode when no build service is injected", async () => {
    const srcDir = path.join(tmpDir, "src");
    await fs.mkdir(srcDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, "index.ts"), "export const ok = true;");
    await fs.writeFile(path.join(srcDir, "util.ts"), "export function util() {}");

    // Hidden or secret file should be ignored
    await fs.writeFile(path.join(tmpDir, ".env"), "SECRET=true");

    const res = await executeRepoMap({ path: ".", maxTokens: 2000 }, tmpDir);

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.files).toBe(2);
    expect(res.data.map).toContain("src/index.ts");
    expect(res.data.map).toContain("src/util.ts");
    expect(res.data.map).not.toContain(".env");
  });
});
