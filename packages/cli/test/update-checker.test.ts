import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { checkForUpdate, detectInstallMethod, selectTargetVersion } from "../src/update/checker.js";

describe("update checker dist-tag selection (P01-T02)", () => {
  it("prerelease current version tracks next, falling back to latest", () => {
    expect(
      selectTargetVersion("0.1.0-alpha.1", { latest: "0.1.0-alpha.1", next: "0.1.0-alpha.3" }),
    ).toBe("0.1.0-alpha.3");
    expect(
      selectTargetVersion("0.1.0-alpha.1", { latest: "0.1.0-alpha.4", next: "0.1.0-alpha.3" }),
    ).toBe("0.1.0-alpha.4");
    expect(selectTargetVersion("0.1.0-alpha.1", { latest: "0.1.0-alpha.2" })).toBe("0.1.0-alpha.2");
  });

  it("stable current version ignores next", () => {
    expect(selectTargetVersion("0.2.0", { latest: "0.2.0", next: "0.3.0-alpha.1" })).toBe("0.2.0");
  });

  it("checkForUpdate compares a prerelease against the next dist-tag", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-update-next-"));
    try {
      const fetchFn = (async () =>
        ({
          ok: true,
          json: async () => ({ latest: "0.1.0-alpha.1", next: "0.1.0-alpha.4" }),
        }) as unknown as Response) as unknown as typeof fetch;
      const res = await checkForUpdate({ currentVersion: "0.1.0-alpha.2", cacheDir, fetchFn });
      expect(res.latestVersion).toBe("0.1.0-alpha.4");
      expect(res.updateAvailable).toBe(true);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("detects bunx temp paths as bunx, not npm-global", () => {
    expect(
      detectInstallMethod(
        "/tmp/bunx-1000-@rylow-ai/cli@latest/node_modules/@rylow-ai/cli/dist/cli.mjs",
      ).method,
    ).toBe("bunx");
    expect(
      detectInstallMethod(
        "C:\\Users\\me\\AppData\\Local\\Temp\\bunx-1234-@rylow-ai\\cli@latest\\node_modules\\@rylow-ai\\cli\\dist\\cli.mjs",
      ).method,
    ).toBe("bunx");
    expect(
      detectInstallMethod("/usr/local/lib/node_modules/@rylow-ai/cli/dist/cli.mjs").method,
    ).toBe("npm-global");
  });
});
