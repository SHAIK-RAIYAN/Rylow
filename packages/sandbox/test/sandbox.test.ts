import { describe, expect, it } from "vitest";
import {
  BwrapSandboxProvider,
  buildBwrapArgs,
  buildDefaultSandboxPolicy,
  createSandboxProvider,
  DEFAULT_ALLOW_DOMAINS,
  generateSeatbeltProfile,
  NoneSandboxProvider,
  type SandboxPolicy,
  SeatbeltSandboxProvider,
} from "../src/index.js";

function createDummyPolicy(overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    mode: "workspace-write",
    readRoots: ["/usr", "/lib", "/app"],
    denyRead: ["/app/.env", "/home/user/.ssh"],
    writeRoots: ["/app"],
    denyWrite: ["/app/.git", "/etc"],
    network: {
      mode: "off",
      allowDomains: [],
      denyDomains: [],
    },
    env: { PATH: "/bin:/usr/bin" },
    limits: {
      timeoutMs: 30000,
      maxOutputBytes: 1048576,
    },
    ...overrides,
  };
}

describe("Sandbox Execution Framework (M0-T13 Spike S3)", () => {
  describe("createSandboxProvider factory", () => {
    it("selects Seatbelt for darwin (macOS)", () => {
      const provider = createSandboxProvider("auto", "darwin");
      expect(provider).toBeInstanceOf(SeatbeltSandboxProvider);
      expect(provider.kind).toBe("seatbelt");
    });

    it("selects Bwrap for linux", () => {
      const provider = createSandboxProvider("auto", "linux");
      expect(provider).toBeInstanceOf(BwrapSandboxProvider);
      expect(provider.kind).toBe("bwrap");
    });

    it("selects None (passthrough) for win32", () => {
      const provider = createSandboxProvider("auto", "win32");
      expect(provider).toBeInstanceOf(NoneSandboxProvider);
      expect(provider.kind).toBe("none");
    });
  });

  describe("macOS Seatbelt Profile Generator", () => {
    it("generates sandbox profile with path jails and network isolation", () => {
      const policy = createDummyPolicy();
      const profile = generateSeatbeltProfile(policy);

      expect(profile).toContain("(deny default)");
      expect(profile).toContain('(allow file-read* (subpath "/app"))');
      expect(profile).toContain('(allow file-write* (subpath "/app"))');
      expect(profile).toContain('(deny file-read* (subpath "/app/.env"))');
      expect(profile).toContain('(deny file-write* (subpath "/app/.git"))');
      expect(profile).toContain("(deny network*)");
    });

    it("restricts write in read-only mode", () => {
      const policy = createDummyPolicy({ mode: "read-only" });
      const profile = generateSeatbeltProfile(policy);

      expect(profile).not.toContain('(allow file-write* (subpath "/app"))');
    });

    it("wraps command using sandbox-exec", async () => {
      const provider = new SeatbeltSandboxProvider();
      const policy = createDummyPolicy();
      const wrapped = await provider.wrap({ file: "node", argv: ["--test"], cwd: "/app" }, policy);

      expect(wrapped.file).toBe("sandbox-exec");
      expect(wrapped.argv[0]).toBe("-p");
      expect(wrapped.argv[2]).toBe("node");
      expect(wrapped.argv[3]).toBe("--test");
    });
  });

  describe("Linux Bubblewrap Argument Builder", () => {
    it("generates bwrap arguments with bind mounts and unshared network", () => {
      const policy = createDummyPolicy();
      // Mask targets must exist (bwrap cannot mount under a read-only root), so the dummy
      // paths are reported as existing directories here (P08-T07).
      const args = buildBwrapArgs(
        { file: "npm", argv: ["test"], cwd: "/app" },
        policy,
        () => "dir",
      );

      expect(args).toContain("--die-with-parent");
      expect(args).toContain("--ro-bind");
      expect(args).toContain("/usr");
      expect(args).toContain("--bind");
      expect(args).toContain("/app");
      expect(args).toContain("--tmpfs");
      expect(args).toContain("/app/.env");
      expect(args).toContain("--unshare-net");
      expect(args).toContain("--chdir");
      expect(args).toContain("/app");
      expect(args).toContain("--");
      expect(args).toContain("npm");
    });

    it("omits --bind in read-only mode", () => {
      const policy = createDummyPolicy({ mode: "read-only" });
      const args = buildBwrapArgs({ file: "npm", argv: ["test"], cwd: "/app" }, policy);

      expect(args).not.toContain("--bind");
    });

    it("wraps command with bwrap binary", async () => {
      const provider = new BwrapSandboxProvider();
      const policy = createDummyPolicy();
      const wrapped = await provider.wrap({ file: "npm", argv: ["test"], cwd: "/app" }, policy);

      expect(wrapped.file).toBe("bwrap");
      expect(wrapped.argv).toContain("--die-with-parent");
    });
  });

  describe("NoneSandboxProvider (Windows & Passthrough)", () => {
    it("reports unavailable probe with approval notice", async () => {
      const provider = new NoneSandboxProvider();
      const probe = await provider.probe();

      expect(probe.available).toBe(false);
      expect(probe.reason).toContain("passthrough");
    });

    it("passes command through unmodified", async () => {
      const provider = new NoneSandboxProvider();
      const policy = createDummyPolicy();
      const wrapped = await provider.wrap({ file: "node", argv: ["app.js"], cwd: "/app" }, policy);

      expect(wrapped.file).toBe("node");
      expect(wrapped.argv).toEqual(["app.js"]);
    });
  });

  describe("buildDefaultSandboxPolicy", () => {
    it("populates default domains, secret masks, and workspace roots", () => {
      const policy = buildDefaultSandboxPolicy("/workspace/myproject");

      expect(policy.mode).toBe("workspace-write");
      expect(policy.network.mode).toBe("allowlist");
      expect(policy.network.allowDomains).toEqual(
        expect.arrayContaining([...DEFAULT_ALLOW_DOMAINS]),
      );
      expect(policy.denyRead.some((p) => p.includes(".ssh"))).toBe(true);
      expect(policy.denyRead.some((p) => p.includes(".env"))).toBe(true);
      expect(policy.denyWrite.some((p) => p.includes(".git"))).toBe(true);
      expect(policy.limits.timeoutMs).toBe(120_000);
      expect(policy.limits.maxOutputBytes).toBe(30 * 1024);
    });
  });
});
