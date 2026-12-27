import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBwrapArgs,
  buildDefaultSandboxPolicy,
  generateSeatbeltProfile,
  NoneSandboxProvider,
  resolveSandbox,
  runProcess,
  type SandboxPolicy,
  type SandboxProvider,
} from "../src/index.js";

function policy(overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    mode: "workspace-write",
    readRoots: ["/"],
    denyRead: [],
    writeRoots: ["/work"],
    denyWrite: [],
    network: { mode: "off", allowDomains: [], denyDomains: [] },
    env: {},
    limits: { timeoutMs: 1000, maxOutputBytes: 1000 },
    ...overrides,
  };
}

describe("Seatbelt profile (P08-T07)", () => {
  it("allows what real programs need under deny-default", () => {
    const p = generateSeatbeltProfile(policy());
    expect(p).toContain("(allow mach-lookup)");
    expect(p).toContain("(allow signal (target same-sandbox))");
    expect(p).toContain("(allow ipc-posix-shm)");
    expect(p).toContain("(allow file-ioctl)");
    expect(p).toContain('(allow file-write* (literal "/dev/null") (regex #"^/dev/tty"))');
    expect(p.indexOf("(deny default)")).toBeLessThan(p.indexOf("(allow mach-lookup)"));
  });

  it("escapes quotes and backslashes in paths so they cannot break out of the string", () => {
    const evil = 'x") (allow file-write* (subpath "/';
    const p = generateSeatbeltProfile(policy({ writeRoots: [evil] }));
    expect(p).not.toContain('(subpath "x")');
    expect(p).toContain(String.raw`x\") (allow file-write* (subpath \"/`);
    const q = generateSeatbeltProfile(policy({ denyRead: ["a\\b"] }));
    expect(q).toContain(String.raw`(deny file-read* (subpath "a\\b"))`);

    // Backslash + quote combinations, spaces, newlines, and NUL bytes cannot inject expressions.
    // The roots do not exist anywhere (macOS would resolve /tmp to /private/tmp).
    const combo = '/rylow-nonexistent/my workspace\\"\n(allow file-write* (subpath "/"))';
    const nulInject = '/rylow-nonexistent/ok\0" (allow network*)';
    const baseLines = generateSeatbeltProfile(
      policy({ writeRoots: ["/work"], denyWrite: ["/dw"] }),
    ).split("\n").length;
    const r = generateSeatbeltProfile(
      policy({
        readRoots: ["/my read root"],
        writeRoots: [combo],
        denyWrite: [nulInject],
      }),
    );
    expect(r.split("\n")).toHaveLength(baseLines);
    expect(r).toContain('(allow file-read* (subpath "/my read root"))');
    expect(r).toContain(
      String.raw`(allow file-write* (subpath "/rylow-nonexistent/my workspace\\\"\n(allow file-write* (subpath \"/\"))"))`,
    );
    expect(r).toContain(
      String.raw`(deny file-write* (subpath "/rylow-nonexistent/ok\" (allow network*)"))`,
    );
    expect(r).not.toContain("\0");
  });

  it.skipIf(process.platform === "win32")("resolves symlinked roots to their real path", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-sb-real-"));
    try {
      const real = fs.realpathSync.native(base);
      fs.mkdirSync(path.join(base, "target"));
      fs.symlinkSync(path.join(base, "target"), path.join(base, "link"), "dir");
      const p = generateSeatbeltProfile(policy({ writeRoots: [path.join(base, "link")] }));
      expect(p).toContain(`(allow file-write* (subpath "${path.join(real, "target")}"))`);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("keeps the allowlist network closed to the outside in the profile", () => {
    const p = generateSeatbeltProfile(
      policy({ network: { mode: "allowlist", allowDomains: [], denyDomains: [] } }),
    );
    expect(p).toContain('(allow network* (local ip "localhost:*"))');
  });
});

describe("bwrap arguments (P08-T07)", () => {
  const cmd = { file: "sh", argv: ["-c", "true"], cwd: "/work" };

  it("binds the read-only root before /dev, /proc and /tmp, and those before writable binds", () => {
    const args = buildBwrapArgs(cmd, policy());
    const idx = (a: string, b?: string) =>
      args.findIndex((x, i) => x === a && (b === undefined || args[i + 1] === b));
    const roBind = idx("--ro-bind", "/");
    const dev = idx("--dev");
    const proc = idx("--proc");
    const tmp = idx("--tmpfs", "/tmp");
    const bind = idx("--bind", "/work");
    expect(roBind).toBeGreaterThan(-1);
    expect(roBind).toBeLessThan(dev);
    expect(dev).toBeLessThan(proc);
    expect(proc).toBeLessThan(tmp);
    expect(tmp).toBeLessThan(bind);
  });

  it("unshares the network unless the mode is on (allowlist is not enforceable yet)", () => {
    const net = (mode: "off" | "allowlist" | "on") =>
      buildBwrapArgs(cmd, policy({ network: { mode, allowDomains: [], denyDomains: [] } }));
    expect(net("off")).toContain("--unshare-net");
    expect(net("allowlist")).toContain("--unshare-net");
    expect(net("on")).not.toContain("--unshare-net");
  });

  it("masks existing secret files and dirs, skips missing ones, and re-protects denyWrite", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-bw-"));
    try {
      const envFile = path.join(base, ".env");
      const sshDir = path.join(base, ".ssh");
      const gitDir = path.join(base, ".git");
      fs.writeFileSync(envFile, "X=1");
      fs.mkdirSync(sshDir);
      fs.mkdirSync(gitDir);
      const args = buildBwrapArgs(
        { ...cmd, cwd: base },
        policy({
          writeRoots: [base],
          denyRead: [envFile, sshDir, path.join(base, "missing")],
          denyWrite: [gitDir, path.join(base, "missing-too")],
        }),
      );
      const has = (...seq: string[]) => args.join("|").includes(seq.join("|"));
      expect(has("--ro-bind", "/dev/null", envFile)).toBe(true);
      expect(has("--tmpfs", sshDir)).toBe(true);
      expect(has("--ro-bind", gitDir, gitDir)).toBe(true);
      expect(args).not.toContain(path.join(base, "missing"));
      expect(args).not.toContain(path.join(base, "missing-too"));
      expect(args.indexOf("--bind")).toBeLessThan(args.indexOf(gitDir));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("resolveSandbox (P08-T07)", () => {
  const fake = (available: boolean, kind: SandboxProvider["kind"] = "bwrap"): SandboxProvider => ({
    kind,
    probe: async () => (available ? { available: true } : { available: false, reason: "no bwrap" }),
    wrap: async (c) => ({ file: c.file, argv: c.argv, env: {}, cleanup: async () => {} }),
    dispose: async () => {},
  });

  it("auto: on when the platform backend works, off when it does not", async () => {
    const on = await resolveSandbox({ platform: "linux", createProvider: () => fake(true) });
    expect(on.active).toBe(true);
    const missing = await resolveSandbox({ platform: "linux", createProvider: () => fake(false) });
    expect(missing.active).toBe(false);
    expect(missing.failClosed).toBe(false);
    expect(missing.notes).toContain("no bwrap");
  });

  it("auto is the default setting", async () => {
    const r = await resolveSandbox({
      platform: "darwin",
      createProvider: () => fake(true, "seatbelt"),
    });
    expect(r.setting).toBe("auto");
    expect(r.kind).toBe("seatbelt");
  });

  it("Windows is always off, even when 'on'", async () => {
    for (const setting of ["auto", "on"] as const) {
      const r = await resolveSandbox({
        setting,
        platform: "win32",
        createProvider: () => fake(true),
      });
      expect(r.active).toBe(false);
      expect(r.notes.join(" ")).toContain("Windows");
      expect(r.failClosed).toBe(setting === "on");
    }
  });

  it("off never probes or activates", async () => {
    let probed = false;
    const p = fake(true);
    p.probe = async () => {
      probed = true;
      return { available: true };
    };
    const r = await resolveSandbox({ setting: "off", platform: "linux", createProvider: () => p });
    expect(r.active).toBe(false);
    expect(probed).toBe(false);
  });

  it("on without a working sandbox is fail-closed", async () => {
    const r = await resolveSandbox({
      setting: "on",
      platform: "linux",
      createProvider: () => fake(false),
    });
    expect(r.active).toBe(false);
    expect(r.failClosed).toBe(true);
  });

  it("allowlist network is reported as not enforced and runs as 'on'", async () => {
    const r = await resolveSandbox({
      platform: "linux",
      network: "allowlist",
      createProvider: () => fake(true),
    });
    expect(r.effectiveNetwork).toBe("on");
    expect(r.notes.join(" ")).toContain("not enforced");
    const off = await resolveSandbox({
      platform: "linux",
      network: "off",
      createProvider: () => fake(true),
    });
    expect(off.effectiveNetwork).toBe("off");
  });

  it("caches the probe so each command does not re-probe", async () => {
    let calls = 0;
    const p = fake(true);
    p.probe = async () => {
      calls++;
      return { available: true };
    };
    const r = await resolveSandbox({ platform: "linux", createProvider: () => p });
    await r.provider.probe();
    await r.provider.probe();
    expect(calls).toBe(1);
  });
});

describe("runProcess sandbox wiring (P08-T07)", () => {
  const ws = os.tmpdir();
  const node = process.execPath;

  it("requireSandbox refuses to run unsandboxed when the sandbox is unavailable", async () => {
    const dir = fs.mkdtempSync(path.join(ws, "rylow-req-"));
    const marker = path.join(dir, "ran.txt");
    try {
      const res = await runProcess({
        command: [node, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`],
        workspaceRoot: dir,
        sandboxed: true,
        sandboxProvider: new NoneSandboxProvider(),
        requireSandbox: true,
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe("SANDBOX_UNAVAILABLE");
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without requireSandbox an unavailable sandbox falls back to a normal run", async () => {
    const res = await runProcess({
      command: [node, "-e", "process.stdout.write('hi')"],
      workspaceRoot: ws,
      sandboxed: true,
      sandboxProvider: new NoneSandboxProvider(),
    });
    expect(res.ok).toBe(true);
    expect(res.sandboxed).toBe(false);
  });

  it("applies the requested network mode to the default policy", async () => {
    let seen: SandboxPolicy | undefined;
    const provider: SandboxProvider = {
      kind: "bwrap",
      probe: async () => ({ available: true }),
      wrap: async (c, p) => {
        seen = p;
        return {
          file: c.file,
          argv: c.argv,
          env: process.env as Record<string, string>,
          cleanup: async () => {},
        };
      },
      dispose: async () => {},
    };
    const res = await runProcess({
      command: [node, "-e", "process.exit(0)"],
      workspaceRoot: ws,
      sandboxed: true,
      sandboxProvider: provider,
      sandboxNetwork: "on",
    });
    expect(res.sandboxed).toBe(true);
    expect(seen?.network.mode).toBe("on");
    expect(buildDefaultSandboxPolicy(ws).network.mode).toBe("allowlist");
  });
});

// Real OS sandbox: runs only where sandbox-exec (macOS) or bwrap (Linux) works.
function osSandboxWorks(): boolean {
  if (process.platform === "darwin") {
    return (
      spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0
    );
  }
  if (process.platform === "linux") {
    return spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;
  }
  return false;
}

describe.skipIf(!osSandboxWorks())("real OS sandbox (P08-T07)", () => {
  it("allows writing in the workspace and reading /etc/hosts; blocks writing in $HOME", async () => {
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-sb-real-ws-"));
    const homeProbe = path.join(os.homedir(), "rylow-sb-test");
    try {
      const sb = await resolveSandbox({ setting: "on", network: "off" });
      expect(sb.active).toBe(true);
      const ok = await runProcess({
        command: "echo hi > out.txt && cat /etc/hosts",
        workspaceRoot: wsDir,
        sandboxed: true,
        sandboxProvider: sb.provider,
        requireSandbox: true,
        sandboxNetwork: "off",
      });
      expect(ok.sandboxed).toBe(true);
      expect(ok.exitCode).toBe(0);
      expect(fs.readFileSync(path.join(wsDir, "out.txt"), "utf8").trim()).toBe("hi");

      const blocked = await runProcess({
        command: `echo nope > "${homeProbe}"`,
        workspaceRoot: wsDir,
        sandboxed: true,
        sandboxProvider: sb.provider,
        requireSandbox: true,
        sandboxNetwork: "off",
      });
      expect(blocked.exitCode).not.toBe(0);
      expect(fs.existsSync(homeProbe)).toBe(false);
    } finally {
      fs.rmSync(homeProbe, { force: true });
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });
});
