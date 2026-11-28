import * as os from "node:os";
import { describe, expect, it } from "vitest";
import { getShellInfo, runProcess } from "../src/index.js";

describe("ProcessRunner Platform Shell Resolution (P02-T01)", () => {
  const workspaceRoot = os.tmpdir();
  const isWindows = process.platform === "win32";
  const shellInfo = getShellInfo();

  it("exposes valid getShellInfo metadata", () => {
    expect(shellInfo.name.length).toBeGreaterThan(0);
    expect(shellInfo.path.length).toBeGreaterThan(0);
    if (isWindows) {
      expect(["pwsh", "powershell"]).toContain(shellInfo.name);
      expect(shellInfo.supportsAndAnd).toBe(shellInfo.name === "pwsh");
    } else {
      expect(shellInfo.supportsAndAnd).toBe(true);
    }
  });

  it.runIf(isWindows && shellInfo.name === "pwsh")(
    "supports && command chaining under pwsh on Windows",
    async () => {
      const res = await runProcess({
        command: "echo a && echo b",
        workspaceRoot,
      });

      expect(res.ok).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain("a");
      expect(res.stdout).toContain("b");
    },
  );

  it.runIf(isWindows)("decodes UTF-8 non-ASCII output cleanly on Windows", async () => {
    const res = await runProcess({
      command: "Write-Output 'héllo ✓'",
      workspaceRoot,
    });

    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("héllo ✓");
  });

  it.runIf(isWindows)("propagates native command exit code via LASTEXITCODE", async () => {
    const res = await runProcess({
      command: "cmd /c exit 3",
      workspaceRoot,
    });

    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(3);
  });

  it.runIf(!isWindows)("propagates exit code cleanly on POSIX", async () => {
    const res = await runProcess({
      command: "exit 4",
      workspaceRoot,
    });

    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(4);
  });

  it.runIf(isWindows)(
    "resolves and executes .cmd shims like npm --version on Windows",
    async () => {
      const res = await runProcess({
        command: ["npm", "--version"],
        workspaceRoot,
      });

      expect(res.ok).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toMatch(/\d+\.\d+/);
    },
  );

  it.runIf(isWindows)("rejects unsafe cmd metacharacters in array-form .cmd args", async () => {
    const res = await runProcess({
      command: ["npm", "run", "build&calc.exe"],
      workspaceRoot,
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe("INVALID_CMD_ARGUMENT");
    expect(res.error).toContain("unsafe cmd metacharacter");
  });
});
