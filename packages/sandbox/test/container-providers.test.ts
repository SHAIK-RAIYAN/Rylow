import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDefaultSandboxPolicy,
  createSandboxProvider,
  DockerSandboxProvider,
  passableEnv,
  resolveOnPath,
  resolveSandbox,
  toWslPath,
  WslSandboxProvider,
} from "../src/index.js";

describe("docker provider", () => {
  it("probes docker, then podman, and skips gracefully when neither works", async () => {
    const calls: string[] = [];
    const ok = new DockerSandboxProvider({
      resolve: (n) => (n === "podman" ? "/usr/bin/podman" : undefined),
      execFn: async (file) => {
        calls.push(file);
        return { code: 0 };
      },
    });
    expect((await ok.probe()).available).toBe(true);
    expect(calls).toEqual(["/usr/bin/podman"]);

    const none = new DockerSandboxProvider({ resolve: () => undefined });
    const res = await none.probe();
    expect(res.available).toBe(false);
    expect(res.reason).toContain("docker");
    expect(res.fixHint).toBeTruthy();

    const down = new DockerSandboxProvider({
      resolve: (n) => `/bin/${n}`,
      execFn: async () => ({ code: 1 }),
    });
    expect((await down.probe()).available).toBe(false);
  });

  it("mounts the workspace read-write, honours network off, hides secrets, passes no secrets", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-docker-"));
    await fs.mkdir(path.join(ws, ".git"));
    await fs.writeFile(path.join(ws, ".env"), "SECRET=1");
    const policy = buildDefaultSandboxPolicy(ws, {
      network: { mode: "off", allowDomains: [], denyDomains: [] },
      env: {
        PATH: "C:\\Windows",
        LANG: "en_US.UTF-8",
        OPENAI_API_KEY: "sk-x",
        HTTPS_PROXY: "http://127.0.0.1:1",
      },
    });
    const provider = new DockerSandboxProvider({
      resolve: () => "/usr/bin/docker",
      execFn: async () => ({ code: 0 }),
      image: "img:1",
    });
    await provider.probe();
    const w = await provider.wrap(
      { file: "/bin/sh", argv: ["-c", "ls"], cwd: path.join(ws, "sub") },
      policy,
    );
    expect(w.file).toBe("/usr/bin/docker");
    const joined = w.argv.join(" ");
    expect(w.argv.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(joined).toContain(`-v ${path.resolve(ws)}:/workspace:rw`);
    expect(joined).toContain("--workdir=/workspace/sub");
    expect(joined).toContain("--network=none");
    expect(joined).toContain("/dev/null:/workspace/.env:ro");
    expect(joined).toContain(":/workspace/.git:ro");
    expect(joined).toContain("-e LANG=en_US.UTF-8");
    expect(joined).toContain("-e HTTPS_PROXY=http://127.0.0.1:1");
    expect(joined).not.toContain("OPENAI_API_KEY");
    expect(joined).not.toContain("PATH=");
    expect(w.argv.slice(-4)).toEqual(["img:1", "/bin/sh", "-c", "ls"]);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it("allows the network when the setting is on", async () => {
    const provider = new DockerSandboxProvider({ resolve: () => "docker" });
    const policy = buildDefaultSandboxPolicy("/ws", {
      network: { mode: "on", allowDomains: [], denyDomains: [] },
    });
    const w = await provider.wrap({ file: "ls", argv: [], cwd: "/ws" }, policy);
    expect(w.argv.join(" ")).not.toContain("--network=none");
  });
});

describe("wsl provider", () => {
  it("translates Windows paths", () => {
    expect(toWslPath("C:\\Users\\me\\ws")).toBe("/mnt/c/Users/me/ws");
    expect(toWslPath("D:\\x")).toBe("/mnt/d/x");
    expect(toWslPath("/already/posix")).toBe("/already/posix");
  });

  it("is available only when bwrap exists in the distro", async () => {
    const yes = new WslSandboxProvider({
      wslPath: "wsl.exe",
      execFn: async () => ({ code: 0, stdout: "/usr/bin/bwrap\n" }),
    });
    expect((await yes.probe()).available).toBe(true);
    const noBwrap = new WslSandboxProvider({
      wslPath: "wsl.exe",
      execFn: async () => ({ code: 1, stdout: "" }),
    });
    const r = await noBwrap.probe();
    expect(r.available).toBe(false);
    expect(r.reason).toContain("bwrap");
    const noWsl = new WslSandboxProvider({
      wslPath: "wsl.exe",
      execFn: async () => ({ code: null, error: "spawn wsl.exe ENOENT" }),
    });
    expect((await noWsl.probe()).reason).toContain("WSL is not installed");
  });

  it("runs the command through wsl.exe inside bwrap with translated paths", async () => {
    const provider = new WslSandboxProvider({ wslPath: "C:\\Windows\\System32\\wsl.exe" });
    const built = buildDefaultSandboxPolicy("C:\\ws", {
      network: { mode: "off", allowDomains: [], denyDomains: [] },
      env: { LANG: "C", OPENAI_API_KEY: "x" },
    });
    // The policy builder resolves with the test host's path rules; WSL hosts are always Windows.
    const policy = { ...built, writeRoots: ["C:\\ws"] };
    const w = await provider.wrap(
      { file: "/bin/sh", argv: ["-c", "echo hi"], cwd: "C:\\ws\\sub" },
      policy,
    );
    expect(w.file).toBe("C:\\Windows\\System32\\wsl.exe");
    expect(w.argv.slice(0, 5)).toEqual([
      "--cd",
      "/mnt/c/ws/sub",
      "-e",
      "bwrap",
      "--die-with-parent",
    ]);
    const joined = w.argv.join(" ");
    expect(joined).toContain("--unshare-net");
    expect(joined).toContain("--setenv LANG C");
    expect(joined).not.toContain("OPENAI_API_KEY");
    expect(w.argv.slice(-4)).toEqual(["--", "/bin/sh", "-c", "echo hi"]);
    const bindIdx = w.argv.indexOf("--bind");
    expect(w.argv[bindIdx + 1]).toBe("/mnt/c/ws");
  });
});

describe("provider selection", () => {
  it("passes only locale, terminal and proxy variables", () => {
    expect(passableEnv({ LANG: "C", TERM: "x", GITHUB_TOKEN: "t", http_proxy: "p" })).toEqual({
      LANG: "C",
      TERM: "x",
      http_proxy: "p",
    });
  });

  it("finds executables as absolute paths", () => {
    const found = resolveOnPath("docker", { PATH: "/a:rel:/b" }, (p) => p === "/b/docker", false);
    expect(found).toBe("/b/docker");
    expect(resolveOnPath("docker", { PATH: "/a" }, () => false, false)).toBeUndefined();
  });

  it("sandbox.provider opts Windows into a provider and 'none' disables it", async () => {
    const fake = (available: boolean) => () => ({
      kind: "container" as const,
      probe: async () => ({ available, reason: available ? undefined : "no engine" }),
      wrap: async () => ({ file: "x", argv: [], env: {}, cleanup: async () => {} }),
      dispose: async () => {},
      innerShell: { file: "/bin/sh", args: (c: string) => ["-c", c] },
    });
    const on = await resolveSandbox({
      platform: "win32",
      provider: "docker",
      createProvider: fake(true),
    });
    expect(on.active).toBe(true);
    expect(on.provider.innerShell).toBeDefined();
    const missing = await resolveSandbox({
      platform: "win32",
      provider: "docker",
      createProvider: fake(false),
    });
    expect(missing.active).toBe(false);
    expect(missing.notes.join(" ")).toContain("no engine");
    const win = await resolveSandbox({ platform: "win32", createProvider: fake(true) });
    expect(win.active).toBe(false);
    expect(win.notes.join(" ")).toContain("sandbox.provider");
    const none = await resolveSandbox({
      platform: "linux",
      provider: "none",
      createProvider: fake(true),
    });
    expect(none.active).toBe(false);
    expect(createSandboxProvider("docker").kind).toBe("container");
    expect(createSandboxProvider("wsl").kind).toBe("wsl");
  });
});
