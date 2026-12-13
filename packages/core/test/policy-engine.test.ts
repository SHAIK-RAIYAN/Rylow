import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PolicyEngine } from "../src/policy/engine.js";
import { WorkspaceTrustStore } from "../src/policy/trust.js";
import type { PolicyInput } from "../src/policy/types.js";

describe("PolicyEngine (M1-T06)", () => {
  let engine: PolicyEngine;

  beforeEach(() => {
    engine = new PolicyEngine();
  });

  describe("CANONICAL_SPEC §6 Exhaustive Mode x Risk Matrix", () => {
    const modes: ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];
    const risks: RiskLevel[] = ["R0", "R1", "R2", "R3"];

    const expectedMatrix: Record<
      ApprovalMode,
      Record<RiskLevel, { noSandbox: string; withSandbox: string }>
    > = {
      plan: {
        R0: { noSandbox: "allow", withSandbox: "allow" },
        R1: { noSandbox: "deny", withSandbox: "deny" },
        R2: { noSandbox: "deny", withSandbox: "deny" },
        R3: { noSandbox: "deny", withSandbox: "deny" },
      },
      ask: {
        R0: { noSandbox: "allow", withSandbox: "allow" },
        R1: { noSandbox: "ask", withSandbox: "ask" },
        R2: { noSandbox: "ask", withSandbox: "ask" },
        R3: { noSandbox: "ask", withSandbox: "ask" },
      },
      "auto-edit": {
        R0: { noSandbox: "allow", withSandbox: "allow" },
        R1: { noSandbox: "allow", withSandbox: "allow" },
        R2: { noSandbox: "ask", withSandbox: "ask" },
        R3: { noSandbox: "ask", withSandbox: "ask" },
      },
      auto: {
        R0: { noSandbox: "allow", withSandbox: "allow" },
        R1: { noSandbox: "allow", withSandbox: "allow" },
        R2: { noSandbox: "ask", withSandbox: "allow" }, // Allowed ONLY if OS sandbox active
        R3: { noSandbox: "ask", withSandbox: "ask" },
      },
      yolo: {
        R0: { noSandbox: "allow", withSandbox: "allow" },
        R1: { noSandbox: "allow", withSandbox: "allow" },
        R2: { noSandbox: "allow", withSandbox: "allow" },
        R3: { noSandbox: "allow", withSandbox: "allow" },
      },
    };

    for (const mode of modes) {
      for (const risk of risks) {
        it(`evaluates ${mode} x ${risk} correctly with and without sandbox`, () => {
          const expected = expectedMatrix[mode][risk];

          // Without sandbox
          expect(PolicyEngine.evaluateMode(mode, risk, false)).toBe(expected.noSandbox);

          // With sandbox
          expect(PolicyEngine.evaluateMode(mode, risk, true)).toBe(expected.withSandbox);
        });
      }
    }
  });

  describe("Workspace trust boundary", () => {
    // P04-T04: an untrusted workspace caps the mode at "ask" (every R1+ action
    // needs approval) instead of forcing "plan", and ignores project allow rules.
    it("caps the mode at ask when workspace is untrusted, so R1+ actions need approval", () => {
      const input: PolicyInput = {
        tool: "write_file",
        risk: "R1",
        mode: "auto", // requested mode is auto
        workspace: {
          root: "/untrusted/repo",
          trusted: false, // NOT trusted
        },
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("ask");
      expect(decision.reason).toContain("not trusted");
    });

    it("keeps plan mode denying edits in an untrusted workspace", () => {
      const decision = engine.evaluate({
        tool: "write_file",
        risk: "R1",
        mode: "plan",
        workspace: { root: "/untrusted/repo", trusted: false },
      });
      expect(decision.effect).toBe("deny");
    });

    it("ignores project-scope allow rules in an untrusted workspace", () => {
      const rules = [{ effect: "allow" as const, tool: "shell", scope: "project" as const }];
      const untrusted = engine.evaluate({
        tool: "shell",
        args: { command: "npm test" },
        risk: "R2",
        mode: "ask",
        workspace: { root: "/repo", trusted: false },
        rules,
      });
      expect(untrusted.effect).toBe("ask");
      const trusted = engine.evaluate({
        tool: "shell",
        args: { command: "npm test" },
        risk: "R2",
        mode: "ask",
        workspace: { root: "/repo", trusted: true },
        rules,
      });
      expect(trusted.effect).toBe("allow");
    });

    it("allows R0 read operations in untrusted workspace", () => {
      const input: PolicyInput = {
        tool: "read_file",
        risk: "R0",
        mode: "auto-edit",
        workspace: {
          root: "/untrusted/repo",
          trusted: false,
        },
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("allow");
    });

    it("uses configured mode when workspace is trusted", () => {
      const input: PolicyInput = {
        tool: "write_file",
        risk: "R1",
        mode: "auto-edit",
        workspace: {
          root: "/trusted/repo",
          trusted: true,
        },
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("allow");
    });
  });

  describe("Deny rules & Hard invariants", () => {
    it("deny rule always wins over any mode including yolo", () => {
      const input: PolicyInput = {
        tool: "shell",
        args: { command: "git push --force origin main" },
        risk: "R3",
        mode: "yolo",
        workspace: { root: "/repo", trusted: true },
        rules: [
          {
            effect: "deny",
            tool: "shell",
            pattern: "git push --force*",
          },
        ],
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("deny");
      expect(decision.code).toBe("POLICY_DENIED");
      expect(decision.matchedRule?.tool).toBe("shell");
    });

    it("hard invariant: protects ~/.rylow/credentials.json from any access", () => {
      const input: PolicyInput = {
        tool: "read_file",
        args: { path: ".rylow/credentials.json" },
        risk: "R0",
        mode: "yolo",
        workspace: { root: "/repo", trusted: true },
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("deny");
      expect(decision.code).toBe("CREDENTIAL_PROTECTED");
    });
  });

  describe("Rule overrides (allow / ask)", () => {
    it("allow rule overrides baseline ask for R2 tool", () => {
      const input: PolicyInput = {
        tool: "shell",
        args: { command: "npm test" },
        risk: "R2",
        mode: "auto-edit", // R2 asks by default in auto-edit
        workspace: { root: "/repo", trusted: true },
        rules: [
          {
            effect: "allow",
            tool: "shell",
            pattern: "npm test",
          },
        ],
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("allow");
      expect(decision.matchedRule?.pattern).toBe("npm test");
    });

    it("project scope rule cannot auto-allow R3 dangerous actions", () => {
      const input: PolicyInput = {
        tool: "shell",
        args: { command: "npm publish" },
        risk: "R3",
        mode: "auto-edit",
        workspace: { root: "/repo", trusted: true },
        rules: [
          {
            effect: "allow",
            tool: "shell",
            pattern: "npm publish",
            scope: "project", // project scope cannot override R3
          },
        ],
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("ask");
    });

    it("user scope rule CAN auto-allow R3 dangerous actions", () => {
      const input: PolicyInput = {
        tool: "shell",
        args: { command: "npm publish" },
        risk: "R3",
        mode: "auto-edit",
        workspace: { root: "/repo", trusted: true },
        rules: [
          {
            effect: "allow",
            tool: "shell",
            pattern: "npm publish",
            scope: "user",
          },
        ],
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("allow");
    });

    it("ask rule escalates baseline allow to ask", () => {
      const input: PolicyInput = {
        tool: "web_fetch",
        args: { url: "https://unknown.com/api" },
        risk: "R0",
        mode: "auto",
        workspace: { root: "/repo", trusted: true },
        rules: [
          {
            effect: "ask",
            tool: "web_fetch",
            domain: "unknown.com",
          },
        ],
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("ask");
    });

    it("evaluates failClosed in auto mode when sandbox is inactive", () => {
      // auto mode without sandbox and failClosed = true -> deny
      expect(PolicyEngine.evaluateMode("auto", "R2", false, true)).toBe("deny");

      // auto mode without sandbox and failClosed = false -> ask
      expect(PolicyEngine.evaluateMode("auto", "R2", false, false)).toBe("ask");

      // full evaluate with failClosed returns code SANDBOX_UNAVAILABLE
      const input: PolicyInput = {
        tool: "shell",
        risk: "R2",
        mode: "auto",
        workspace: {
          root: "/workspace/proj",
          trusted: true,
        },
        sandbox: {
          active: false,
          kind: "none",
          network: "off",
          failClosed: true,
        },
      };

      const decision = engine.evaluate(input);
      expect(decision.effect).toBe("deny");
      expect(decision.code).toBe("SANDBOX_UNAVAILABLE");
      expect(decision.reason).toContain("sandbox.failClosed");
    });
  });

  describe("WorkspaceTrustStore persistence", () => {
    let tempDir: string;
    let trustStore: WorkspaceTrustStore;

    beforeEach(async () => {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-trust-test-"));
      trustStore = new WorkspaceTrustStore({
        trustFilePath: path.join(tempDir, "trust.json"),
      });
    });

    afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("trusts, persists and untrusts valid workspace directories", async () => {
      const projectPath = path.join(tempDir, "my-project");
      await fs.mkdir(projectPath, { recursive: true });

      expect(trustStore.isTrusted(projectPath)).toBe(false);

      await trustStore.trust(projectPath, "sha256:abc");
      expect(trustStore.isTrusted(projectPath)).toBe(true);

      // Reload store from disk
      const reloaded = new WorkspaceTrustStore({
        trustFilePath: path.join(tempDir, "trust.json"),
      });
      await reloaded.load();
      expect(reloaded.isTrusted(projectPath)).toBe(true);

      // Untrust
      await reloaded.untrust(projectPath);
      expect(reloaded.isTrusted(projectPath)).toBe(false);
    });

    it("rejects trusting filesystem roots or home directory", async () => {
      const rootDir = path.parse(process.cwd()).root;
      await expect(trustStore.trust(rootDir)).rejects.toThrow(
        "Cannot trust filesystem root or home directory",
      );

      const homeDir = os.homedir();
      await expect(trustStore.trust(homeDir)).rejects.toThrow(
        "Cannot trust filesystem root or home directory",
      );
    });
  });
});
