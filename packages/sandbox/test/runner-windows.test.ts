import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getShellInfo, quoteCmdArgs, runProcess } from "../src/runner.js";

const isWin = process.platform === "win32";

describe("runProcess shell selection (P02-T01)", () => {
  let workspaceRoot: string;

  beforeAll(() => {
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-runner-shell-"));
  });

  afterAll(() => {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it("describes the host shell", () => {
    const info = getShellInfo();
    if (isWin) {
      expect(["pwsh", "powershell"]).toContain(info.name);
      expect(info.supportsAndAnd).toBe(info.name === "pwsh");
    } else {
      expect(info.name).toBe(path.basename(process.env.SHELL || "/bin/sh"));
      expect(info.supportsAndAnd).toBe(true);
    }
  });

  it.runIf(isWin && getShellInfo().name === "pwsh")("runs `&&` chains under pwsh", async () => {
    const res = await runProcess({ command: "echo a && echo b", workspaceRoot });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("a");
    expect(res.stdout).toContain("b");
  });

  it.runIf(isWin)("decodes non-ASCII PowerShell output as UTF-8", async () => {
    const res = await runProcess({ command: "Write-Output 'héllo ✓'", workspaceRoot });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("héllo ✓");
  });

  it.runIf(isWin)("propagates the exit code of the last native command", async () => {
    const res = await runProcess({ command: "cmd /c exit 3", workspaceRoot });
    expect(res.exitCode).toBe(3);
  });

  it.runIf(isWin)("reports a failed cmdlet as exit code 1", async () => {
    const res = await runProcess({
      command: "Get-Item ./definitely-missing-rylow-file",
      workspaceRoot,
    });
    expect(res.exitCode).toBe(1);
  });

  it.runIf(isWin)("is not fooled by a trailing comment", async () => {
    const res = await runProcess({ command: "cmd /c exit 5 # trailing", workspaceRoot });
    expect(res.exitCode).toBe(5);
  });

  it.skipIf(isWin)("propagates `exit 4` on POSIX shells", async () => {
    const res = await runProcess({ command: "exit 4", workspaceRoot });
    expect(res.exitCode).toBe(4);
  });
});

describe("argv commands and .cmd shims (P02-T03)", () => {
  const workspaceRoot = os.tmpdir();

  it("quotes cmd.exe lines and refuses metacharacters", () => {
    expect(quoteCmdArgs(["C:/Program Files/nodejs/npm.cmd", "run", "a b", ""])).toBe(
      '""C:/Program Files/nodejs/npm.cmd" run "a b" """',
    );
    for (const bad of ['a"b', "a&b", "a|b", "a<b", "a>b", "a^b", "%PATH%", "a\nb"]) {
      expect(() => quoteCmdArgs(["x.cmd", bad])).toThrow(/metacharacter/);
    }
  });

  it.runIf(isWin)("runs npm (a .cmd shim) from an argv command", async () => {
    const res = await runProcess({ command: ["npm", "--version"], workspaceRoot });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toMatch(/\d+\.\d+/);
  });

  it.runIf(isWin)("rejects cmd metacharacters on the .cmd path", async () => {
    const res = await runProcess({
      command: ["npm", "--version", "x & whoami"],
      workspaceRoot,
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("UNSAFE_CMD_ARGUMENT");
  });

  it.runIf(isWin)("still runs real executables directly", async () => {
    const res = await runProcess({
      command: ["node", "-e", "console.log(process.argv[1])", "a & b"],
      workspaceRoot,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("a & b");
  });
});
