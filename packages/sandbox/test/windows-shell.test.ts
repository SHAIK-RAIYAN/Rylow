import { describe, expect, it } from "vitest";
import { resolveWindowsShellChoice } from "../src/index.js";

/** Test paths are written with "/" and turned into Windows paths here. */
const w = (p: string): string => p.replace(/\//g, "\\");

describe("windowsShell option (KI-032)", () => {
  const env = {
    SystemRoot: w("C:/Windows"),
    ProgramFiles: w("C:/Program Files"),
    Path: `"${w("C:/tools/ps7")}";relative`,
  };
  const present = new Set(
    ["C:/tools/ps7/pwsh.exe", "C:/Program Files/Git/bin/bash.exe", "D:/x/sh.exe"].map(w),
  );
  const exists = (p: string): boolean => present.has(p);

  it("resolves each shell to an absolute path", () => {
    const pw = resolveWindowsShellChoice("pwsh", { env, exists });
    expect("file" in pw && pw.file).toBe(w("C:/tools/ps7/pwsh.exe"));
    const ps = resolveWindowsShellChoice("powershell", { env, exists });
    expect("file" in ps && ps.file).toBe(
      w("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    const noPwsh = resolveWindowsShellChoice(undefined, {
      env: { SystemRoot: w("C:/Windows") },
      exists,
    });
    expect("kind" in noPwsh && noPwsh.kind).toBe("powershell");
    const cmd = resolveWindowsShellChoice("cmd", { env, exists });
    expect("file" in cmd && cmd.file).toBe(w("C:/Windows/System32/cmd.exe"));
    expect("args" in cmd && cmd.args("dir")).toEqual(["/d", "/s", "/c", "dir"]);
    const gb = resolveWindowsShellChoice("gitbash", { env, exists });
    expect("file" in gb && gb.file).toBe(w("C:/Program Files/Git/bin/bash.exe"));
    expect("args" in gb && gb.args("ls")).toEqual(["-c", "ls"]);
    const custom = resolveWindowsShellChoice(w("D:/x/sh.exe"), { env, exists });
    expect("file" in custom && custom.file).toBe(w("D:/x/sh.exe"));
  });

  it("reports a missing Git Bash and rejects invalid values", () => {
    expect(resolveWindowsShellChoice("gitbash", { env: {}, exists })).toHaveProperty("error");
    for (const bad of ["bash", "powershell.exe", "..\\evil.exe", w("C:/nope.exe"), "cmd /c x"]) {
      expect(resolveWindowsShellChoice(bad, { env, exists }), bad).toHaveProperty("error");
    }
  });
});
