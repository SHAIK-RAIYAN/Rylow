import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/args.js";
import { runUpdateCommand } from "../src/commands/update.js";
import { checkForUpdate, compareSemver, detectInstallMethod } from "../src/update/checker.js";

describe("Update Checker & CLI Command (M6-T05)", () => {
  it("compares SemVer versions accurately including prereleases", () => {
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0", "0.1.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("1.0.0", "0.9.9")).toBe(1);

    // Prerelease comparisons
    expect(compareSemver("0.1.0-alpha.1", "0.1.0")).toBe(-1);
    expect(compareSemver("0.1.0", "0.1.0-alpha.1")).toBe(1);
    expect(compareSemver("0.1.0-beta.2", "0.1.0-beta.1")).toBe(1);
    expect(compareSemver("0.1.0-alpha.1", "0.1.0-beta.1")).toBe(-1);
  });

  it("detects installation method based on binary invocation path", () => {
    // Bun global install
    const bunRes = detectInstallMethod("/home/user/.bun/bin/rylow");
    expect(bunRes.method).toBe("bun-global");
    expect(bunRes.command).toContain("bun add -g @rylow-ai/cli@latest");

    // npx install
    const npxRes = detectInstallMethod("/home/user/.npm/_npx/12345/bin/rylow");
    expect(npxRes.method).toBe("npx");
    expect(npxRes.command).toContain("npx @rylow-ai/cli@latest");

    // npm global
    const npmRes = detectInstallMethod("/usr/local/lib/node_modules/@rylow-ai/cli/bin/rylow");
    expect(npmRes.method).toBe("npm-global");
    expect(npmRes.command).toContain("npm install -g @rylow-ai/cli@latest");
  });

  it("checks for update, caches result for 24 hours, and reads from cache", async () => {
    const tmpCache = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-update-test-"));
    let fetchCount = 0;

    const mockFetch = async () => {
      fetchCount++;
      return {
        ok: true,
        json: async () => ({ latest: "0.9.0" }),
      } as unknown as Response;
    };

    try {
      // 1. Initial check (cache miss -> fetches)
      const res1 = await checkForUpdate({
        currentVersion: "0.1.0",
        cacheDir: tmpCache,
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      expect(res1.updateAvailable).toBe(true);
      expect(res1.latestVersion).toBe("0.9.0");
      expect(fetchCount).toBe(1);

      // Verify cache file created
      const cacheExists = await fs
        .stat(path.join(tmpCache, "update.json"))
        .then(() => true)
        .catch(() => false);
      expect(cacheExists).toBe(true);

      // 2. Second check within TTL (cache hit -> no fetch)
      const res2 = await checkForUpdate({
        currentVersion: "0.1.0",
        cacheDir: tmpCache,
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      expect(res2.updateAvailable).toBe(true);
      expect(res2.latestVersion).toBe("0.9.0");
      expect(fetchCount).toBe(1); // Still 1, read from cache!

      // 3. Offline mode does not fetch
      const resOffline = await checkForUpdate({
        currentVersion: "0.1.0",
        cacheDir: path.join(tmpCache, "sub-empty"),
        offline: true,
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect(resOffline.updateAvailable).toBe(false);
      expect(fetchCount).toBe(1);
    } finally {
      await fs.rm(tmpCache, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("handles rylow update --check command", async () => {
    vi.stubEnv("RYLOW_OFFLINE", "1"); // no real registry call in a unit test
    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
    };

    const code = await runUpdateCommand(parseArgs(["update", "--check"]), io);
    expect(code).toBe(0);
    expect(out).toContain("Current version:");
    expect(out).toContain("Latest version:");
    expect(out).toContain("Changelog:");
    expect(out).toContain("Status:");
  });

  it("handles rylow update --json formatting", async () => {
    vi.stubEnv("RYLOW_OFFLINE", "1");
    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
    };

    const code = await runUpdateCommand(parseArgs(["update", "--json"]), io);
    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.currentVersion).toBeDefined();
    expect(parsed.installMethod).toBeDefined();
    expect(parsed.installMethod.command).toBeDefined();
  });
});
