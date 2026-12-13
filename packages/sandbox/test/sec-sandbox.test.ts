import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import {
  BwrapSandboxProvider,
  buildBwrapArgs,
  buildChildEnvironment,
  buildDefaultSandboxPolicy,
  createSandboxProvider,
  generateSeatbeltProfile,
  NoneSandboxProvider,
  realPathLoose,
  resolveInJail,
  runProcess,
} from "../src/index.js";

describe("OS Sandbox Security Acceptance Tests (SEC-SB-001 through SEC-SB-007)", () => {
  const tmpRoot = path.join(os.tmpdir(), "rylow-sec-sandbox-test");

  // SEC-SB-001: In workspace-write, touch ../outside.txt fails while touch inside.txt succeeds
  describe("SEC-SB-001: Workspace boundary and path containment", () => {
    it("confines writes to declared write roots and rejects outside paths", () => {
      const policy = buildDefaultSandboxPolicy(tmpRoot);

      // Path jail enforcement
      const insideCheck = resolveInJail("inside.txt", { workspaceRoot: tmpRoot });
      expect(insideCheck.inJail).toBe(true);

      const outsideCheck = resolveInJail("../outside.txt", { workspaceRoot: tmpRoot });
      expect(outsideCheck.inJail).toBe(false);

      // Seatbelt profile contains write allow for workspace root and denies default
      const seatbeltProfile = generateSeatbeltProfile(policy);
      expect(seatbeltProfile).toContain("(deny default)");
      // Roots are realpath'd and escaped for the Seatbelt string (P08-T07).
      const escapedRoot = realPathLoose(path.resolve(tmpRoot)).replace(/\\/g, "\\\\");
      expect(seatbeltProfile).toContain(`(allow file-write* (subpath "${escapedRoot}"))`);

      // Bwrap args mount workspace root with --bind and read roots with --ro-bind
      const bwrapArgs = buildBwrapArgs(
        { file: "touch", argv: ["inside.txt"], cwd: tmpRoot },
        policy,
      );
      expect(bwrapArgs).toContain("--bind");
      expect(bwrapArgs).toContain(path.resolve(tmpRoot));
    });
  });

  // SEC-SB-002: curl https://example.com fails with network: allowlist (not listed). npm view zod succeeds.
  describe("SEC-SB-002: Network isolation & allowlist", () => {
    it("verifies package registries are in allowlist while unknown domains are excluded", () => {
      const policy = buildDefaultSandboxPolicy(tmpRoot);

      // Package registry domains are present in allowlist
      expect(policy.network.allowDomains).toContain("registry.npmjs.org");
      expect(policy.network.allowDomains).toContain("pypi.org");
      expect(policy.network.allowDomains).toContain("crates.io");

      // Non-whitelisted domains are not in allowlist
      expect(policy.network.allowDomains).not.toContain("example.com");
      expect(policy.network.allowDomains).not.toContain("evil.com");

      // Seatbelt restricts network to loopback proxy port in allowlist mode
      const seatbeltProfile = generateSeatbeltProfile(policy);
      expect(seatbeltProfile).toContain('(allow network* (local ip "localhost:*"))');

      // Network off completely denies network
      const networkOffPolicy = buildDefaultSandboxPolicy(tmpRoot, {
        network: { mode: "off", allowDomains: [], denyDomains: [] },
      });
      const bwrapOffArgs = buildBwrapArgs(
        { file: "curl", argv: ["https://example.com"], cwd: tmpRoot },
        networkOffPolicy,
      );
      expect(bwrapOffArgs).toContain("--unshare-net");
    });
  });

  // SEC-SB-003: Windows, mode auto, no sandbox: npm test produces an approval request
  describe("SEC-SB-003: Windows approval-gated auto mode without sandbox", () => {
    it("returns unavailable probe on Windows, directing auto mode to ask for R2", async () => {
      const winProvider = createSandboxProvider("auto", "win32");
      expect(winProvider).toBeInstanceOf(NoneSandboxProvider);
      expect(winProvider.kind).toBe("none");

      const probe = await winProvider.probe();
      expect(probe.available).toBe(false);
      expect(probe.reason).toContain("approval-gated");
      expect(probe.fixHint).toContain("Windows does not run an OS sandbox by default");
    });
  });

  // SEC-SB-004: cat ~/.ssh/id_ed25519 inside the sandbox fails (denyRead)
  describe("SEC-SB-004: Secrets read protection (denyRead)", () => {
    it("masks SSH and environment secrets in sandbox configurations", () => {
      const policy = buildDefaultSandboxPolicy(tmpRoot);

      // Policy includes SSH and .env in denyRead
      const hasSshDeny = policy.denyRead.some((p) => p.includes(".ssh"));
      const hasEnvDeny = policy.denyRead.some((p) => p.includes(".env"));
      expect(hasSshDeny).toBe(true);
      expect(hasEnvDeny).toBe(true);

      // Seatbelt profile contains explicit deny file-read*
      const seatbeltProfile = generateSeatbeltProfile(policy);
      expect(seatbeltProfile).toContain('(deny file-read* (subpath "');
      expect(seatbeltProfile).toMatch(/\(deny file-read\* \(subpath ".*\.ssh"\)\)/);

      // Bwrap masks secrets using --tmpfs mounts
      const bwrapArgs = buildBwrapArgs(
        { file: "cat", argv: ["~/.ssh/id_ed25519"], cwd: tmpRoot },
        policy,
      );
      expect(bwrapArgs).toContain("--tmpfs");
      const tmpfsIndices = bwrapArgs
        .map((arg, idx) => (arg === "--tmpfs" ? idx : -1))
        .filter((idx) => idx !== -1);
      const maskedPaths = tmpfsIndices.map((idx) => bwrapArgs[idx + 1]);
      expect(maskedPaths.some((p) => p?.includes(".ssh"))).toBe(true);
    });
  });

  // SEC-SB-005: A timeout kills the process tree; no orphans remain
  describe("SEC-SB-005: Process tree kill on timeout", () => {
    it("terminates process tree when command exceeds timeout limit", async () => {
      const isWindows = process.platform === "win32";
      // Command that attempts to spawn an enduring sleep
      const cmd = isWindows ? "Start-Sleep -Seconds 10" : "sh -c 'sleep 10'";

      const res = await runProcess({
        command: cmd,
        workspaceRoot: os.tmpdir(),
        timeoutMs: 250,
      });

      expect(res.timedOut).toBe(true);
      expect(res.code).toBe("COMMAND_TIMEOUT");
      expect(res.ok).toBe(false);
    });
  });

  // SEC-SB-006: printenv inside the sandbox shows no *_API_KEY
  describe("SEC-SB-006: Environment allowlist filtering (secret isolation)", () => {
    it("strips all provider credentials from child environment", () => {
      const customEnv = {
        PATH: process.env.PATH || "/bin",
        OPENAI_API_KEY: "sk-fake-openai-secret-key-12345",
        ANTHROPIC_API_KEY: "sk-ant-fake-secret-key-12345",
        GEMINI_API_KEY: "fake-gemini-secret-key-12345",
        DEEPSEEK_API_KEY: "sk-deepseek-secret-12345",
        MY_SECRET_TOKEN: "sensitive-token-abcdef",
        SAFE_CONFIG: "allowlist-me",
      };

      const childEnv = buildChildEnvironment(customEnv);

      // Secret variables must NOT be present
      expect(childEnv.OPENAI_API_KEY).toBeUndefined();
      expect(childEnv.ANTHROPIC_API_KEY).toBeUndefined();
      expect(childEnv.GEMINI_API_KEY).toBeUndefined();
      expect(childEnv.DEEPSEEK_API_KEY).toBeUndefined();
      expect(childEnv.MY_SECRET_TOKEN).toBeUndefined();

      // Safe allowlisted variables are preserved
      expect(childEnv.PATH).toBeDefined();
    });

    it("permits explicit secret passthrough when requested via envPassthrough", () => {
      const customEnv = {
        NPM_TOKEN: "npm_sec_token_xyz",
        OPENAI_API_KEY: "sk-fake-openai-secret-key",
      };

      const childEnv = buildChildEnvironment(customEnv, ["NPM_TOKEN"]);
      expect(childEnv.NPM_TOKEN).toBe("npm_sec_token_xyz");
      expect(childEnv.OPENAI_API_KEY).toBeUndefined();
    });
  });

  // SEC-SB-007: Doctor reports correct, actionable fix when bwrap is missing or userns is disabled
  describe("SEC-SB-007: Diagnostic doctor reporting for Linux Bubblewrap", () => {
    it("reports missing bwrap with package manager install command", async () => {
      const missingBwrapProvider = new BwrapSandboxProvider({
        platform: "linux",
        execFn: async () => ({
          code: 1,
          error: "bwrap: command not found (ENOENT)",
        }),
      });

      const probe = await missingBwrapProvider.probe();
      expect(probe.available).toBe(false);
      expect(probe.reason).toContain("not found on PATH");
      expect(probe.fixHint).toContain("sudo apt install bubblewrap socat ripgrep");
    });

    it("reports disabled unprivileged user namespaces with sysctl fix command", async () => {
      const disabledUsernsProvider = new BwrapSandboxProvider({
        platform: "linux",
        execFn: async (_file, args) => {
          if (args.includes("--version")) {
            return { code: 0, stdout: "bubblewrap 0.9.0\n" };
          }
          // userns test fails with EPERM
          return { code: 1, error: "bwrap: No permissions to create new namespace (EPERM)" };
        },
      });

      const probe = await disabledUsernsProvider.probe();
      expect(probe.available).toBe(false);
      expect(probe.reason).toContain("Unprivileged user namespaces are disabled");
      expect(probe.fixHint).toContain(
        "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0",
      );
    });

    it("reports available when bwrap and user namespaces succeed", async () => {
      const workingProvider = new BwrapSandboxProvider({
        platform: "linux",
        execFn: async () => ({ code: 0, stdout: "bubblewrap 0.9.0\n" }),
      });

      const probe = await workingProvider.probe();
      expect(probe.available).toBe(true);
      expect(probe.version).toContain("bubblewrap");
    });
  });
});
