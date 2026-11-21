import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isProtectedPath, isSecretPath, openInJail, resolveInJail } from "../src/path-jail.js";

describe("Path Jail (M1-T07 SEC-PATH-*)", () => {
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-jail-ws-"));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-jail-out-"));

    // Create some sample workspace files
    await fs.writeFile(path.join(workspaceDir, "index.ts"), "console.log(1);");
    await fs.mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, "src", "app.ts"), "export const app = 1;");

    // Outside file
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "super-secret");
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it("SEC-PATH-01: permits valid paths inside the workspace", () => {
    const res = resolveInJail("src/app.ts", { workspaceRoot: workspaceDir });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
    expect(res.resolvedPath).toContain("app.ts");
  });

  it("SEC-PATH-02: detects and rejects traversal with '../' escaping root", () => {
    const res = resolveInJail("../../etc/passwd", { workspaceRoot: workspaceDir });
    expect(res.valid).toBe(false);
    expect(res.inJail).toBe(false);
    expect(res.error).toContain("escapes the workspace jail");
  });

  it("SEC-PATH-03: rejects absolute paths outside the workspace root", () => {
    const outsideFile = path.join(outsideDir, "secret.txt");
    const res = resolveInJail(outsideFile, { workspaceRoot: workspaceDir });
    expect(res.valid).toBe(false);
    expect(res.inJail).toBe(false);
  });

  it("SEC-PATH-04: rejects null byte injection", () => {
    const res = resolveInJail("src/app.ts\0../../secret.txt", {
      workspaceRoot: workspaceDir,
    });
    expect(res.valid).toBe(false);
    expect(res.error).toContain("null byte");
  });

  it("SEC-PATH-05: rejects NTFS Alternate Data Streams (ADS) on Windows", () => {
    if (process.platform === "win32") {
      const res1 = resolveInJail("src/app.ts::$DATA", {
        workspaceRoot: workspaceDir,
      });
      expect(res1.valid).toBe(false);
      expect(res1.error).toContain("Alternate Data Streams");

      const res2 = resolveInJail("src/app.ts:stream", {
        workspaceRoot: workspaceDir,
      });
      expect(res2.valid).toBe(false);
      expect(res2.error).toContain("Alternate Data Streams");
    }
  });

  it("SEC-PATH-06: normalizes trailing dots and spaces on Windows", () => {
    const res = resolveInJail("src/app.ts. ", { workspaceRoot: workspaceDir });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("SEC-PATH-07: detects symlinks pointing outside workspace (file + dir)", async () => {
    // Symlink file pointing outside
    const outsideFile = path.join(outsideDir, "secret.txt");
    const symlinkFile = path.join(workspaceDir, "symlink-outside.txt");

    try {
      await fs.symlink(outsideFile, symlinkFile);
      const res = resolveInJail("symlink-outside.txt", {
        workspaceRoot: workspaceDir,
      });
      expect(res.valid).toBe(false);
      expect(res.inJail).toBe(false);
      expect(res.error).toContain("escapes the workspace jail");
    } catch (err: unknown) {
      // Windows non-admin without Developer Mode might skip symlink creation
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    }

    // Symlink directory pointing outside
    const symlinkDir = path.join(workspaceDir, "symlink-dir");
    try {
      await fs.symlink(outsideDir, symlinkDir, "dir");
      const resDir = resolveInJail("symlink-dir/secret.txt", {
        workspaceRoot: workspaceDir,
      });
      expect(resDir.valid).toBe(false);
      expect(resDir.inJail).toBe(false);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    }
  });

  it("SEC-PATH-08: identifies protected paths (.git, .rylow/settings.json)", () => {
    const gitPath = path.join(workspaceDir, ".git", "config");
    expect(isProtectedPath(gitPath, workspaceDir)).toBe(true);

    const rylowSettings = path.join(workspaceDir, ".rylow", "settings.json");
    expect(isProtectedPath(rylowSettings, workspaceDir)).toBe(true);

    const normalFile = path.join(workspaceDir, "src", "index.ts");
    expect(isProtectedPath(normalFile, workspaceDir)).toBe(false);
  });

  it("SEC-PATH-09: identifies secret files (.env, keys, ssh)", () => {
    expect(isSecretPath(path.join(workspaceDir, ".env"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, ".env.production"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, ".env.example"))).toBe(false); // example is NOT a secret
    expect(isSecretPath(path.join(workspaceDir, ".env.sample"))).toBe(false);

    expect(isSecretPath(path.join(workspaceDir, "server.key"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, "cert.pem"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, "id_rsa"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, "id_ed25519"))).toBe(true);
    expect(isSecretPath(path.join(workspaceDir, ".npmrc"))).toBe(true);

    expect(isSecretPath(path.join(workspaceDir, "normal.txt"))).toBe(false);
  });

  it("SEC-PATH-10: supports additional allowed directories (e.g. temp directories)", () => {
    const res = resolveInJail(path.join(outsideDir, "secret.txt"), {
      workspaceRoot: workspaceDir,
      additionalDirectories: [outsideDir],
    });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("SEC-PATH-11: openInJail opens files safely and rejects jail breakouts", async () => {
    const handle = await openInJail("src/app.ts", "r", {
      workspaceRoot: workspaceDir,
    });
    const buf = await handle.readFile();
    expect(buf.toString()).toContain("export const app = 1;");
    await handle.close();

    await expect(
      openInJail("../../outside.txt", "r", { workspaceRoot: workspaceDir }),
    ).rejects.toThrow("escapes the workspace jail");
  });
});
