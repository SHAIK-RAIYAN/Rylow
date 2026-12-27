import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runUninstallCommand } from "../src/commands/uninstall.js";

describe("Uninstall Command & Data Purge (M6-T06)", () => {
  it("prints package-manager removal command and preserves credentials when run without --purge", async () => {
    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
    };

    const code = await runUninstallCommand(parseArgs(["uninstall"]), io);
    expect(code).toBe(0);
    expect(out).toContain("Rylow Uninstall Cleanup");
    expect(out).toContain("Global configuration and credentials preserved");
    expect(out).toContain("npm uninstall -g @rylow-ai/cli");
    expect(out).toContain("remove the @rylow-ai/cli binary");
    expect(out).not.toContain("@rylow/cli");
  });

  it("handles --dry-run without modifying files", async () => {
    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
    };

    const code = await runUninstallCommand(parseArgs(["uninstall", "--purge", "--dry-run"]), io);
    expect(code).toBe(0);
    expect(out).toContain("[DRY RUN]");
  });

  it("purges global cache and credentials while preserving project files", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-uninstall-home-"));
    const cacheDir = path.join(tmpHome, "cache");
    const credFile = path.join(tmpHome, "credentials.json");

    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(path.join(cacheDir, "temp.json"), "{}", "utf-8");
    await fs.writeFile(credFile, JSON.stringify({ version: 1, entries: { test: {} } }), "utf-8");

    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
      env: { RYLOW_HOME: tmpHome },
    };

    try {
      const code = await runUninstallCommand(parseArgs(["uninstall", "--purge", "--yes"]), io);
      expect(code).toBe(0);
      expect(out).toContain("Purged saved credentials and API keys");
      expect(out).toContain("Preserved project directories");

      // Verify global cache and credentials removed
      const cacheExists = await fs
        .stat(cacheDir)
        .then(() => true)
        .catch(() => false);
      expect(cacheExists).toBe(false);

      const credExists = await fs
        .stat(credFile)
        .then(() => true)
        .catch(() => false);
      expect(credExists).toBe(false);
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true });
    }
  });

  it("supports rylow uninstall --json formatting", async () => {
    let out = "";
    const io = {
      stdout: {
        write: (str: string) => {
          out += str;
        },
      },
    };

    const code = await runUninstallCommand(parseArgs(["uninstall", "--json"]), io);
    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.packageManagerCommand).toBeDefined();
    expect(parsed.preservedPaths).toBeDefined();
    expect(Array.isArray(parsed.preservedPaths)).toBe(true);
  });
});
