import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { checkForUpdate, detectInstallMethod } from "../src/update/checker.js";

describe("Update Checker Dist-Tags & Install Detection (P01-T02)", () => {
  it("selects next dist-tag when currentVersion is a prerelease", async () => {
    const tmpCache = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-upd-pre-"));
    const mockFetch = async () =>
      ({
        ok: true,
        json: async () => ({ latest: "0.1.0-alpha.1", next: "0.1.0-alpha.5" }),
      }) as unknown as Response;

    try {
      const preRes = await checkForUpdate({
        currentVersion: "0.1.0-alpha.2",
        cacheDir: path.join(tmpCache, "pre"),
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect(preRes.latestVersion).toBe("0.1.0-alpha.5");
      expect(preRes.updateAvailable).toBe(true);

      const stableRes = await checkForUpdate({
        currentVersion: "0.1.0",
        cacheDir: path.join(tmpCache, "stable"),
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect(stableRes.latestVersion).toBe("0.1.0-alpha.1");
      expect(stableRes.updateAvailable).toBe(false);
    } finally {
      await fs.rm(tmpCache, { recursive: true, force: true });
    }
  });

  it("detects bunx execution from bunx- temp cache path", () => {
    const posixBunx = detectInstallMethod("/tmp/bunx-1000-@rylow-ai/cli/node_modules/.bin/rylow");
    expect(posixBunx.method).toBe("bunx");
    expect(posixBunx.command).toContain("bunx @rylow-ai/cli@latest");

    const winBunx = detectInstallMethod(
      "C:\\Users\\dev\\AppData\\Local\\Temp\\bunx-12345-@rylow-ai\\cli\\dist\\cli.mjs",
    );
    expect(winBunx.method).toBe("bunx");
  });
});
