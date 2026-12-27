import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cwdAfterCommand, ShellCwdStore } from "../src/shell/cwd.js";
import { ShellJobs } from "../src/shell/jobs.js";
import { executeShell, looksLikeServer, type ShellInput } from "../src/shell/shell.js";

const node = process.execPath;
const base = (command: ShellInput["command"], extra: Partial<ShellInput> = {}): ShellInput => ({
  command,
  description: "test",
  ...extra,
});

describe("cwdAfterCommand", () => {
  const start = path.resolve("/w");
  it("follows plain cd statements", () => {
    expect(cwdAfterCommand("cd src", start)).toBe(path.resolve(start, "src"));
    expect(cwdAfterCommand("cd src && cd app; ls", start)).toBe(path.resolve(start, "src/app"));
    expect(cwdAfterCommand('cd "my dir" && npm test', start)).toBe(path.resolve(start, "my dir"));
    expect(cwdAfterCommand("Set-Location -Path sub", start)).toBe(path.resolve(start, "sub"));
    expect(cwdAfterCommand("cd ..", start)).toBe(path.resolve("/"));
  });
  it("ignores what it cannot know", () => {
    for (const c of ["ls", "cd -", "cd ~", "cd $HOME", "cd", "(cd src && ls)", "echo x | cd y"]) {
      expect(cwdAfterCommand(c, start), c).toBeUndefined();
    }
  });
});

describe("shell cwd carry-over", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-shcwd-")));
    await fs.mkdir(path.join(root, "sub", "deep"), { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("keeps the directory of a session, shows it, and an explicit cwd opts out", async () => {
    const store = new ShellCwdStore();
    const opts = { sessionId: "s1", cwdStore: store };
    const first = await executeShell(base("cd sub"), root, opts);
    expect(first.ok).toBe(true);
    expect(first.data?.cwd).toBe("sub");
    const pwd = await executeShell(base('node -p "process.cwd()"'), root, opts);
    expect(await fs.realpath(pwd.data?.stdout.trim() ?? "")).toBe(path.join(root, "sub"));
    expect(pwd.data?.cwd).toBe("sub");
    // explicit cwd wins and leaves the session directory alone
    const explicit = await executeShell(base('node -p "process.cwd()"', { cwd: "." }), root, opts);
    expect(await fs.realpath(explicit.data?.stdout.trim() ?? "")).toBe(root);
    expect(store.get("s1", root)).toBe("sub");
    // another session starts at the root
    const other = await executeShell(base('node -p "process.cwd()"'), root, {
      sessionId: "s2",
      cwdStore: store,
    });
    expect(await fs.realpath(other.data?.stdout.trim() ?? "")).toBe(root);
  }, 30_000);

  it("does not move the shell when the cd fails, leaves the jail, or the command fails", async () => {
    const store = new ShellCwdStore();
    const opts = { sessionId: "s1", cwdStore: store };
    await executeShell(base("cd nope"), root, opts);
    await executeShell(base("cd .."), root, opts);
    await executeShell(base('cd sub; node -e "process.exit(3)"'), root, opts);
    expect(store.get("s1", root)).toBe("");
  }, 30_000);
});

describe("auto-background", () => {
  it("recognises servers and watchers", () => {
    for (const c of [
      "npm run dev",
      "pnpm dev",
      "vite",
      "next dev",
      "node x.js --watch",
      "npm start",
    ]) {
      expect(looksLikeServer(c), c).toBe(true);
    }
    for (const c of ["npm test", "vite build", "ls", "npm run build"]) {
      expect(looksLikeServer(c), c).toBe(false);
    }
  });

  it("moves a long command to a job, returns its tail, and queues a notice when it ends", async () => {
    const jobs = new ShellJobs();
    const res = await executeShell(
      base([node, "-e", "console.log('listening'); setTimeout(()=>process.exit(2), 1200)"], {
        background: "auto",
        timeoutMs: 400,
      }),
      os.tmpdir(),
      { jobs, sessionId: "sA" },
    );
    expect(res.ok).toBe(true);
    const id = res.data?.jobId as string;
    expect(id).toBeDefined();
    expect(res.data?.stdout).toContain("listening");
    expect(res.data?.hint).toContain("moved to the background");
    expect(jobs.drainNotices("sA")).toEqual([]);
    for (let i = 0; i < 100 && jobs.get(id)?.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const notices = jobs.drainNotices("sA");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(id);
    expect(notices[0]).toContain("exited with code 2");
    expect(jobs.drainNotices("sA")).toEqual([]);
    expect(jobs.drainNotices("other")).toEqual([]);
  }, 20_000);

  it("a command that ends inside the wait returns like a normal foreground run, no notice", async () => {
    const jobs = new ShellJobs();
    const res = await executeShell(
      base([node, "-e", "console.log('quick')"], { background: "auto", timeoutMs: 10_000 }),
      os.tmpdir(),
      { jobs, sessionId: "sB" },
    );
    expect(res.data?.exitCode).toBe(0);
    expect(res.data?.jobId).toBeUndefined();
    expect(res.data?.stdout).toContain("quick");
    expect(jobs.drainNotices("sB")).toEqual([]);
  }, 20_000);

  it("killing a job does not queue a notice", async () => {
    const jobs = new ShellJobs();
    const started = jobs.start(
      "x",
      (signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () =>
            resolve({
              ok: true,
              exitCode: null,
              signal: "SIGTERM",
              timedOut: false,
              stdout: "",
              stderr: "",
              truncated: false,
              durationMs: 1,
              sandboxed: false,
            }),
          ),
        ),
      { sessionId: "sC" },
    );
    expect(started.ok).toBe(true);
    await jobs.kill("sh_1");
    expect(jobs.drainNotices("sC")).toEqual([]);
  });
});
