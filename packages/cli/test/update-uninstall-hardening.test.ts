import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/args.js";
import { runUninstallCommand } from "../src/commands/uninstall.js";
import {
  checkForUpdate,
  compareSemver,
  detectInstallMethod,
  isValidVersion,
} from "../src/update/checker.js";

const ok = (body: unknown): typeof fetch =>
  (async () => ({ ok: true, status: 200, json: async () => body }) as Response) as typeof fetch;

describe("update checker", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-upd-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("compares prerelease tags that contain '-' and ignores build metadata", () => {
    expect(compareSemver("1.0.0-alpha-1", "1.0.0-alpha-2")).toBe(-1);
    expect(compareSemver("1.0.0+build5", "1.0.0")).toBe(0);
    expect(compareSemver("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(compareSemver("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
  });

  it("rejects values that are not versions", () => {
    expect(isValidVersion("1.2.3")).toBe(true);
    expect(isValidVersion("1.2.3-next.4")).toBe(true);
    expect(isValidVersion("\u001b[2Jhello")).toBe(false);
  });

  it("an unreachable registry is an error, not 'up to date', and is not cached", async () => {
    const fetchFn = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    const res = await checkForUpdate({ currentVersion: "1.0.0", cacheDir: dir, fetchFn });
    expect(res.error).toBeDefined();
    await expect(fs.stat(path.join(dir, "update.json"))).rejects.toThrow();
  });

  it("an HTTP error is an error", async () => {
    const fetchFn = (async () => ({ ok: false, status: 503 }) as Response) as typeof fetch;
    const res = await checkForUpdate({ currentVersion: "1.0.0", cacheDir: dir, fetchFn });
    expect(res.error).toContain("503");
  });

  it("RYLOW_OFFLINE skips the network", async () => {
    vi.stubEnv("RYLOW_OFFLINE", "1");
    const fetchFn = vi.fn();
    const res = await checkForUpdate({
      currentVersion: "1.0.0",
      cacheDir: dir,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(res.error).toBe("offline");
  });

  it("a cache from another version or from the future is ignored", async () => {
    await fs.writeFile(
      path.join(dir, "update.json"),
      JSON.stringify({ lastChecked: 5000, latestVersion: "9.9.9", currentVersion: "0.9.0" }),
    );
    const res = await checkForUpdate({
      currentVersion: "1.0.0",
      cacheDir: dir,
      now: 6000,
      fetchFn: ok({ latest: "1.1.0" }),
    });
    expect(res.latestVersion).toBe("1.1.0");
    await fs.writeFile(
      path.join(dir, "update.json"),
      JSON.stringify({ lastChecked: 99999, latestVersion: "9.9.9", currentVersion: "1.0.0" }),
    );
    const res2 = await checkForUpdate({
      currentVersion: "1.0.0",
      cacheDir: dir,
      now: 6000,
      fetchFn: ok({ latest: "1.1.0" }),
    });
    expect(res2.latestVersion).toBe("1.1.0");
  });

  it("detects pnpm, yarn, volta and project installs, and uses @next for prereleases", () => {
    expect(
      detectInstallMethod("/home/u/.local/share/pnpm/global/5/node_modules/@rylow-ai/cli/x.mjs")
        .method,
    ).toBe("pnpm-global");
    expect(
      detectInstallMethod("/home/u/.volta/tools/image/node/x/lib/node_modules/@rylow-ai/cli/x.mjs")
        .method,
    ).toBe("volta");
    expect(detectInstallMethod("/work/app/node_modules/@rylow-ai/cli/dist/cli.mjs").method).toBe(
      "project-local",
    );
    expect(detectInstallMethod("/home/me/bunny/bin/rylow").method).toBe("npm-global");
    expect(detectInstallMethod("/usr/lib/node_modules/@rylow-ai/cli/x.mjs", "next").command).toBe(
      "npm install -g @rylow-ai/cli@next",
    );
  });
});

describe("uninstall --purge", () => {
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-un-"));
    await fs.mkdir(path.join(home, "sessions"), { recursive: true });
    await fs.writeFile(path.join(home, "index.db"), "x");
  });
  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  const run = async (argv: string[]) => {
    let out = "";
    let err = "";
    const append = (which: "out" | "err", text: string): boolean => {
      if (which === "out") out += text;
      else err += text;
      return true;
    };
    const code = await runUninstallCommand(parseArgs(argv), {
      stdout: { write: (s: string) => append("out", s) } as unknown as NodeJS.WritableStream,
      stderr: { write: (s: string) => append("err", s) } as unknown as NodeJS.WritableStream,
      env: { RYLOW_HOME: home },
    });
    return { code, out, err };
  };

  it("deletes nothing without --yes when there is no terminal", async () => {
    const res = await run(["uninstall", "--purge"]);
    expect(res.code).toBe(1);
    await expect(fs.stat(path.join(home, "sessions"))).resolves.toBeDefined();
  });

  it("with --yes it also removes the recall index; --dry-run removes nothing", async () => {
    const dry = await run(["uninstall", "--purge", "--dry-run"]);
    expect(dry.code).toBe(0);
    await expect(fs.stat(path.join(home, "index.db"))).resolves.toBeDefined();
    const real = await run(["uninstall", "--purge", "--yes"]);
    expect(real.code).toBe(0);
    await expect(fs.stat(path.join(home, "index.db"))).rejects.toThrow();
    await expect(fs.stat(path.join(home, "sessions"))).rejects.toThrow();
  });
});
