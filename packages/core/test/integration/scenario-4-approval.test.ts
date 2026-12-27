import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ApprovalRuleManager,
  loadProjectLocalRules,
  PolicyEngine,
  type PolicyInput,
} from "@rylow/core";
import { approvalCardComponent, type RenderCtx } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Integration Scenario 4: Approval Flow & Rules (M1-T18)", () => {
  let tmpWorkspace: string;
  let ruleManager: ApprovalRuleManager;
  let engine: PolicyEngine;

  beforeEach(async () => {
    tmpWorkspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rylow-approval-test-"));
    ruleManager = new ApprovalRuleManager();
    engine = new PolicyEngine();
  });

  afterEach(async () => {
    try {
      await fs.promises.rm(tmpWorkspace, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  function makeInput(overrides?: Partial<PolicyInput>): PolicyInput {
    return {
      tool: "shell",
      args: { command: "npm test --watch" },
      risk: "R2",
      mode: "ask",
      workspace: {
        root: tmpWorkspace,
        trusted: true,
      },
      rules: ruleManager.getSessionRules(),
      ...overrides,
    };
  }

  it("Step 1: Baseline ask mode requires approval for R2 shell commands", () => {
    const decision = engine.evaluate(makeInput());
    expect(decision.effect).toBe("ask");
    expect(decision.risk).toBe("R2");
  });

  it("Step 2: Rejecting with 'deny' blocks execution with reason", async () => {
    const res = await ruleManager.resolveDecision({
      decision: "deny",
      tool: "shell",
      risk: "R2",
      workspaceRoot: tmpWorkspace,
      denyReason: "User aborted test execution",
    });

    expect(res.approved).toBe(false);
    expect(res.decision).toBe("deny");
    expect(res.reason).toBe("User aborted test execution");

    // Rules are not modified
    expect(ruleManager.getSessionRules()).toHaveLength(0);
  });

  it("Step 3: Approving 'once' permits current call without persisting rules", async () => {
    const res = await ruleManager.resolveDecision({
      decision: "once",
      tool: "shell",
      risk: "R2",
      workspaceRoot: tmpWorkspace,
    });

    expect(res.approved).toBe(true);
    expect(res.decision).toBe("once");
    expect(res.rule).toBeUndefined();

    // Next evaluation still asks because no rule was stored
    const nextDecision = engine.evaluate(makeInput());
    expect(nextDecision.effect).toBe("ask");
  });

  it("Step 4: Approving 'session' auto-allows subsequent matching commands in this session", async () => {
    const res = await ruleManager.resolveDecision({
      decision: "session",
      tool: "shell",
      args: { command: "npm test --watch" },
      risk: "R2",
      workspaceRoot: tmpWorkspace,
    });

    expect(res.approved).toBe(true);
    expect(res.decision).toBe("session");
    expect(res.rule).not.toBeUndefined();
    expect(res.rule?.scope).toBe("session");

    // Subsequent evaluation in this session is auto-allowed!
    const subsequentDecision = engine.evaluate(makeInput());
    expect(subsequentDecision.effect).toBe("allow");
    expect(subsequentDecision.reason).toContain("Allowed by rule 'shell'");
  });

  it("Step 5: Approving 'always' writes rule to .rylow/settings.local.json and auto-allows across sessions", async () => {
    const res = await ruleManager.resolveDecision({
      decision: "always",
      tool: "shell",
      args: { command: "npm test --watch" },
      risk: "R2",
      workspaceRoot: tmpWorkspace,
    });

    expect(res.approved).toBe(true);
    expect(res.decision).toBe("always");
    expect(res.rule?.pattern).toBe("npm test*");

    // Verify .rylow/settings.local.json was created
    const settingsPath = path.join(tmpWorkspace, ".rylow", "settings.local.json");
    expect(fs.existsSync(settingsPath)).toBe(true);

    // Verify loadProjectLocalRules returns the stored rule
    const persistedRules = await loadProjectLocalRules(tmpWorkspace);
    expect(persistedRules).toHaveLength(1);
    expect(persistedRules[0]?.tool).toBe("shell");
    expect(persistedRules[0]?.pattern).toBe("npm test*");
    expect(persistedRules[0]?.scope).toBe("local");

    // A fresh PolicyEngine reading the persisted rules auto-allows
    const freshEngine = new PolicyEngine();
    const freshDecision = freshEngine.evaluate({
      ...makeInput(),
      rules: persistedRules,
    });
    expect(freshDecision.effect).toBe("allow");
  });

  it("Step 6: Strictly prohibits saving 'always-allow' rules for dangerous R3 actions", async () => {
    await expect(
      ruleManager.resolveDecision({
        decision: "always",
        tool: "delete_path",
        risk: "R3",
        workspaceRoot: tmpWorkspace,
      }),
    ).rejects.toThrow("Always-allow rules are not permitted for dangerous R3 actions");

    // Verify no settings file was created
    const settingsPath = path.join(tmpWorkspace, ".rylow", "settings.local.json");
    expect(fs.existsSync(settingsPath)).toBe(false);
  });

  describe("ApprovalCard TUI Component", () => {
    const dummyCtx: RenderCtx = {
      width: 80,
      theme: {
        name: "test",
        displayName: "Test",
        version: 1,
        appearance: "dark",
        palette: {},
        tokens: {},
      },
      caps: {
        colorDepth: 24,
        unicode: "full",
        kittyKeyboard: true,
        synchronizedOutput: true,
        bracketedPaste: true,
        hyperlinks: true,
      },
    };

    it("renders a run-command approval with a don't-ask-again option for R2 actions", () => {
      const lines = approvalCardComponent.render(
        {
          tool: "shell",
          args: { command: "npm test" },
          risk: "R2",
          explanation: "dev build test",
        },
        dummyCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("\n");

      // Plain-word title and options; the risk tier code is not shown to the user.
      expect(text).toContain("Run command?");
      expect(text).not.toContain("R2");
      expect(text).toContain("npm test");
      expect(text).toContain("dev build test");
      expect(text).toContain("don't ask again");
    });

    it("hides the don't-ask-again option for dangerous R3 actions and ignores 'a' key", () => {
      const lines = approvalCardComponent.render(
        {
          tool: "delete_path",
          args: { path: "src/critical.ts" },
          risk: "R3",
        },
        dummyCtx,
      );
      const text = lines.map((l) => l.map((s) => s.text).join("")).join("\n");

      expect(text).toContain("Delete files?");
      expect(text).toContain("src/critical.ts");
      expect(text).not.toContain("R3");
      expect(text).not.toContain("don't ask again");

      // Key input handling
      const result = approvalCardComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "a",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        {
          tool: "delete_path",
          risk: "R3",
        },
      );
      expect(result).toBeNull(); // Ignored for R3!
    });
  });
});
