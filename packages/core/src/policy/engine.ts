import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import type { PolicyDecision, PolicyInput, PolicyRule, RuleEffect } from "./types.js";

/**
 * Checks if a string pattern with simple trailing wildcard matches a value.
 */
function matchesWildcard(pattern: string, val: string): boolean {
  if (pattern === "*" || pattern === val) return true;
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return val.startsWith(prefix);
  }
  return false;
}

/**
 * Evaluates whether a PolicyRule applies to a tool call and its arguments.
 */
export function matchesRule(rule: PolicyRule, tool: string, args?: unknown): boolean {
  // 1. Tool match
  if (!matchesWildcard(rule.tool, tool)) {
    return false;
  }

  const argsObj = args && typeof args === "object" ? (args as Record<string, unknown>) : null;

  // 2. Pattern match (for shell command)
  if (rule.pattern) {
    const cmd = typeof argsObj?.command === "string" ? argsObj.command : "";
    if (!matchesWildcard(rule.pattern, cmd)) {
      return false;
    }
  }

  // 3. Path match
  if (rule.path) {
    const targetPath =
      typeof argsObj?.path === "string"
        ? argsObj.path
        : typeof argsObj?.file === "string"
          ? argsObj.file
          : "";
    if (!matchesWildcard(rule.path, targetPath)) {
      return false;
    }
  }

  // 4. Domain match
  if (rule.domain) {
    const urlStr = typeof argsObj?.url === "string" ? argsObj.url : "";
    let host = "";
    try {
      host = new URL(urlStr).hostname;
    } catch {
      host = urlStr;
    }
    if (!matchesWildcard(rule.domain, host)) {
      return false;
    }
  }

  return true;
}

export class PolicyEngine {
  /**
   * Pure evaluation of the CANONICAL_SPEC §6 approval mode x risk level matrix.
   */
  static evaluateMode(
    mode: ApprovalMode,
    risk: RiskLevel,
    sandboxActive = false,
    failClosed = false,
  ): RuleEffect {
    switch (mode) {
      case "plan": {
        if (risk === "R0") return "allow";
        return "deny";
      }

      case "ask": {
        if (risk === "R0") return "allow";
        return "ask";
      }

      case "auto-edit": {
        if (risk === "R0" || risk === "R1") return "allow";
        return "ask";
      }

      case "auto": {
        if (risk === "R0" || risk === "R1") return "allow";
        if (risk === "R2") {
          if (sandboxActive) return "allow";
          return failClosed ? "deny" : "ask";
        }
        return "ask"; // R3 always asks in auto mode
      }

      case "yolo": {
        return "allow";
      }
    }
  }

  /**
   * Full policy evaluation:
   * 1. Untrusted workspace -> forced plan mode
   * 2. Deny rules (always win)
   * 3. Hard invariants (credential protection)
   * 4. Mode x risk baseline table
   * 5. Rule overrides (escalate allow to ask, or permit ask to allow)
   */
  evaluate(input: PolicyInput): PolicyDecision {
    // 1. Untrusted workspace check: untrusted workspaces are forced into plan mode
    const effectiveMode: ApprovalMode = input.workspace.trusted ? input.mode : "plan";

    const rules = input.rules ?? [];

    // 2. Deny rules: a deny rule anywhere always wins
    const matchingDeny = rules.find(
      (r) => r.effect === "deny" && matchesRule(r, input.tool, input.args),
    );
    if (matchingDeny) {
      return {
        effect: "deny",
        risk: input.risk,
        reason: `Denied by policy rule matching tool '${matchingDeny.tool}'`,
        code: "POLICY_DENIED",
        matchedRule: matchingDeny,
      };
    }

    // 3. Hard invariants: protect credential storage
    const argsObj =
      input.args && typeof input.args === "object" ? (input.args as Record<string, unknown>) : null;
    const targetPath =
      typeof argsObj?.path === "string"
        ? argsObj.path
        : typeof argsObj?.file === "string"
          ? argsObj.file
          : "";

    if (
      targetPath.includes(".rylow/credentials.json") ||
      targetPath.includes(".rylow\\credentials.json")
    ) {
      return {
        effect: "deny",
        risk: "R3",
        reason: "Access to Rylow credentials store is forbidden",
        code: "CREDENTIAL_PROTECTED",
      };
    }

    // 4. Baseline mode table lookup
    const sandboxActive = input.sandbox?.active ?? false;
    const failClosed = input.sandbox?.failClosed ?? false;
    const baselineEffect = PolicyEngine.evaluateMode(
      effectiveMode,
      input.risk,
      sandboxActive,
      failClosed,
    );

    // If baseline is deny (e.g. plan mode on R1-R3, or auto mode without sandbox and failClosed), deny immediately
    if (baselineEffect === "deny") {
      let reason: string;
      let code = "POLICY_DENIED";
      if (!input.workspace.trusted) {
        reason = "Workspace is untrusted; mode forced to plan which denies modifications";
      } else if (effectiveMode === "auto" && input.risk === "R2" && !sandboxActive && failClosed) {
        reason = "OS sandbox is unavailable and sandbox.failClosed is enabled";
        code = "SANDBOX_UNAVAILABLE";
      } else {
        reason = `Mode '${effectiveMode}' denies risk level '${input.risk}'`;
      }
      return {
        effect: "deny",
        risk: input.risk,
        reason,
        code,
      };
    }

    // 5. If baseline is allow (e.g. auto / auto-edit), check for matching ask rules
    if (baselineEffect === "allow") {
      const matchingAsk = rules.find(
        (r) => r.effect === "ask" && matchesRule(r, input.tool, input.args),
      );
      if (matchingAsk) {
        return {
          effect: "ask",
          risk: input.risk,
          reason: `Action requires approval per policy rule '${matchingAsk.tool}'`,
          matchedRule: matchingAsk,
        };
      }
      return {
        effect: "allow",
        risk: input.risk,
        reason: `Allowed by mode '${effectiveMode}'`,
      };
    }

    // 6. Baseline is ask (e.g. ask mode or R2/R3 in auto-edit): check for matching allow rules
    const matchingAllow = rules.find(
      (r) => r.effect === "allow" && matchesRule(r, input.tool, input.args),
    );
    if (matchingAllow) {
      // For R3 actions, project-scope rules cannot auto-allow; only user/managed scopes can
      if (input.risk === "R3" && matchingAllow.scope === "project") {
        return {
          effect: "ask",
          risk: input.risk,
          reason: "Project-scope rules cannot auto-allow dangerous R3 actions; approval required",
          matchedRule: matchingAllow,
        };
      }

      return {
        effect: "allow",
        risk: input.risk,
        reason: `Allowed by rule '${matchingAllow.tool}'`,
        matchedRule: matchingAllow,
      };
    }

    return {
      effect: "ask",
      risk: input.risk,
      reason: `Approval required for risk level '${input.risk}' in mode '${effectiveMode}'`,
    };
  }
}
