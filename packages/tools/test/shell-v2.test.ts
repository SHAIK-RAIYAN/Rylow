import * as os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  executeShellKill,
  executeShellOutput,
  executeShellStatus,
} from "../src/shell/job-tools.js";
import { ShellJobs } from "../src/shell/jobs.js";
import {
  executeShell,
  interactiveAdvice,
  renderShell,
  type ShellInput,
  setShellRiskClassifier,
  shellContract,
} from "../src/shell/shell.js";

const root = os.tmpdir();
const node = process.execPath;
const base = (command: ShellInput["command"], extra: Partial<ShellInput> = {}): ShellInput => ({
  command,
  description: "test",
  ...extra,
});

afterEach(() => setShellRiskClassifier(undefined));

describe("shell risk with env (CROSS-CUTTING-04)", () => {
  it("passes {command, env, cwd} to an installed classifier", () => {
    const seen: unknown[] = [];
    setShellRiskClassifier((req) => {
      seen.push(req);
      return "R1";
    });
    const risk = shellContract.riskOf?.(base("ls", { env: { A: "1" }, cwd: "sub" }), {
      workspaceRoot: "/w",
    });
    expect(risk).toBe("R1");
    expect(seen).toEqual([{ command: "ls", env: { A: "1" }, cwd: "sub", workspaceRoot: "/w" }]);
  });

  it("an R0 command with a code-executing env key is R3", () => {
    for (const key of [
      "BASH_ENV",
      "PATH",
      "LD_PRELOAD",
      "NODE_OPTIONS",
      "GIT_EXTERNAL_DIFF",
      "ZDOTDIR",
    ]) {
      expect(shellContract.riskOf?.(base("ls", { env: { [key]: "x" } }))).toBe("R3");
    }
  });

  it("any other env key is at least R2, and no env keeps the command's own risk", () => {
    expect(shellContract.riskOf?.(base("ls", { env: { FOO: "1" } }))).toBe("R2");
    expect(shellContract.riskOf?.(base("ls"))).toBe("R0");
  });
});

describe("interactive pre-flight (G4)", () => {
  it("flags terminal programs and gives the alternative", () => {
    expect(interactiveAdvice("vim file.txt")).toBeDefined();
    expect(interactiveAdvice("git commit")).toContain("-m");
    expect(interactiveAdvice("git rebase -i HEAD~3")).toBeDefined();
    expect(interactiveAdvice("python")).toBeDefined();
  });

  it("leaves normal commands alone", () => {
    expect(interactiveAdvice('git commit -m "x"')).toBeUndefined();
    expect(interactiveAdvice("git commit -am fix")).toBeUndefined();
    expect(interactiveAdvice("python script.py")).toBeUndefined();
    expect(interactiveAdvice("npm init -y")).toBeUndefined();
    expect(interactiveAdvice("vim x | cat")).toBeUndefined();
    expect(interactiveAdvice(["vim", "x"])).toBeUndefined();
  });

  it("executeShell refuses an interactive command without running it", async () => {
    const res = await executeShell(base("nano notes.txt"), root);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("INTERACTIVE_COMMAND");
  });
});

describe("shell render (G1)", () => {
  const data = {
    exitCode: 1,
    signal: null,
    timedOut: false,
    stdout: "out\n",
    stderr: "boom\n",
    truncated: false,
    durationMs: 3200,
    sandboxed: false,
  };

  it("renders a header, stdout and stderr as plain text", () => {
    const { modelText, summary } = renderShell(data);
    expect(modelText).toBe("exit 1 | 3.2s | unsandboxed\nout\n[stderr]\nboom");
    expect(summary).toBe("exit 1 | 3.2s | unsandboxed");
  });

  it("says so when there is no output", () => {
    expect(renderShell({ ...data, exitCode: 0, stdout: "", stderr: "" }).modelText).toContain(
      "(no output)",
    );
  });

  it("shellContract.render is wired", () => {
    expect(shellContract.render?.(data, { ok: true }).modelText).toContain("exit 1");
  });
});

describe("foreground run and inactivity timeout", () => {
  it("runs a command and reports its exit code", async () => {
    const res = await executeShell(base([node, "-e", "console.log('hi'); process.exit(3)"]), root);
    expect(res.ok).toBe(true);
    expect(res.data?.exitCode).toBe(3);
    expect(res.data?.stdout).toContain("hi");
  });

  it("stops a command that prints nothing for too long", async () => {
    const res = await executeShell(
      base([node, "-e", "console.log('start'); setTimeout(()=>{}, 20000)"], {
        inactivityTimeoutMs: 1500,
      }),
      root,
    );
    expect(res.ok).toBe(true);
    expect(res.data?.timedOut).toBe(true);
    expect(res.data?.stdout).toContain("start");
    expect(res.data?.hint).toContain("No output");
  }, 20_000);
});

describe("background jobs (G3)", () => {
  it("starts, reads, and finishes a background command", async () => {
    const jobs = new ShellJobs();
    const started = await executeShell(
      base([node, "-e", "console.log('ready'); setTimeout(()=>console.log('done'), 300)"], {
        background: true,
      }),
      root,
      { jobs },
    );
    expect(started.ok).toBe(true);
    const id = started.data?.jobId as string;
    expect(id).toMatch(/^sh_\d+$/);
    expect(renderShell(started.data as never).modelText).toContain(id);

    // wait for the job to end
    for (let i = 0; i < 100 && jobs.get(id)?.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const status = executeShellStatus({ id }, jobs);
    expect(status.data?.jobs[0]?.state).toBe("exited");
    expect(status.data?.jobs[0]?.exitCode).toBe(0);
    expect(status.data?.output).toContain("ready");
    expect(status.data?.output).toContain("done");
    // only new output on the next status call
    expect(executeShellStatus({ id }, jobs).data?.output).toBe("");
    const all = executeShellOutput({ id, sinceOffset: 0 }, jobs);
    expect(all.data?.output).toContain("ready");
  }, 20_000);

  it("kills a long-running job", async () => {
    const jobs = new ShellJobs();
    const started = await executeShell(
      base([node, "-e", "console.log('up'); setInterval(()=>{}, 1000)"], { background: true }),
      root,
      { jobs },
    );
    const id = started.data?.jobId as string;
    expect(jobs.get(id)?.state).toBe("running");
    const killed = await executeShellKill({ id }, jobs);
    expect(killed.data?.job.state).toBe("killed");
  }, 20_000);

  it("reports an unknown job id", () => {
    const res = executeShellStatus({ id: "sh_99" }, new ShellJobs());
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NOT_FOUND");
  });

  it("refuses more than the running-job limit", async () => {
    const jobs = new ShellJobs();
    const run = () => new Promise<never>(() => {});
    for (let i = 0; i < 8; i++) expect(jobs.start(`c${i}`, run).ok).toBe(true);
    expect(jobs.start("one more", run).ok).toBe(false);
    jobs.killAll();
  });
});

describe("shell.safeCommands / dangerousCommands reach the classifier (SANDBOX-CLS-21)", () => {
  it("a command marked dangerous is R3 and one marked safe is R0", async () => {
    const { setShellClassifierOptions } = await import("../src/shell/shell.js");
    try {
      const before = shellContract.riskOf?.(base("frobnicate --all"));
      expect(before).not.toBe("R3");
      setShellClassifierOptions({ dangerousCommands: ["frobnicate"] });
      expect(shellContract.riskOf?.(base("frobnicate --all"))).toBe("R3");
      setShellClassifierOptions({ safeCommands: ["frobnicate"] });
      expect(shellContract.riskOf?.(base("frobnicate --all"))).toBe("R0");
    } finally {
      setShellClassifierOptions({});
    }
  });
});
