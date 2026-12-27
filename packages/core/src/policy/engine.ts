import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import { tokenizeCommand } from "@rylow/sandbox";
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

const HARMLESS_REDIRECT_TARGETS = new Set(["/dev/null", "nul", "nul:", "$null"]);

/** True when a pattern is a literal command (no trailing wildcard). */
function isLiteralPattern(pattern: string): boolean {
  return pattern !== "*" && !pattern.endsWith("*");
}

/**
 * Splits a shell command into top-level segments (on ; && || | newline, with quoting
 * handled by the sandbox tokenizer). `ok` is false when the command cannot be segmented
 * reliably: unparseable, or it hides commands in $(...), backticks, subshells or process
 * substitution. `redirects` is true when any segment writes to a real file with > or >>.
 */
function splitShellSegments(cmd: string): { ok: boolean; segments: string[]; redirects: boolean } {
  const res = tokenizeCommand(cmd);
  if (!res.ok || res.hasSubshellOrSubstitution || res.subcommands.length === 0) {
    // Conservative fallback so deny/ask rules still see every piece.
    const naive = cmd
      .split(/;|&&|\|\||\||&|\n|`|\$\(|\)/)
      .map((p) => p.trim())
      .filter(Boolean);
    return { ok: false, segments: naive, redirects: true };
  }
  const redirects = res.subcommands.some((sc) =>
    sc.redirects.some((r) => !HARMLESS_REDIRECT_TARGETS.has(r.target.toLowerCase())),
  );
  return {
    ok: true,
    segments: res.subcommands.map((sc) => sc.raw.trim()).filter(Boolean),
    redirects,
  };
}

/**
 * Matches a shell-command pattern against a (possibly chained) command.
 * - allow: every segment must match, none may redirect to a file (unless the pattern itself
 *   mentions a redirect), and the command must be segmentable. An exact literal pattern
 *   equal to the whole command is also accepted (that is what "approve for session" stores).
 * - deny / ask: any segment matching is enough, so `echo hi; curl x` trips a `curl*` rule.
 */
function matchesCommandPattern(rule: PolicyRule, pattern: string, cmd: string): boolean {
  const trimmed = cmd.trim();
  if (isLiteralPattern(pattern) && pattern.trim() === trimmed) return true;
  const { ok, segments, redirects } = splitShellSegments(trimmed);
  if (rule.effect === "allow") {
    if (!ok || segments.length === 0) return false;
    if (redirects && !/[<>]/.test(pattern)) return false;
    return segments.every((seg) => matchesWildcard(pattern, seg));
  }
  return matchesWildcard(pattern, trimmed) || segments.some((seg) => matchesWildcard(pattern, seg));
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
    if (!matchesCommandPattern(rule, rule.pattern, cmd)) {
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

/** project/local settings live in the repository; they are not the person's own choice. */
function isRepoControlledScope(scope: PolicyRule["scope"]): boolean {
  return scope === "project" || scope === "local";
}

/** Only rules the person set themselves (user, managed, session) may auto-allow R3. */
function canAutoAllowR3(scope: PolicyRule["scope"]): boolean {
  return scope === "user" || scope === "managed" || scope === "session";
}

/** Slash-normalized; lowercased on Windows where paths are case-insensitive. */
function normalizeGuardPath(p: string): string {
  const slashed = p.replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}

const SECRET_NAME_IN_COMMAND =
  /(?:^|[\s/\\"'=:])(\.env(?:\.[\w.-]+)?|id_(?:rsa|ed25519|ecdsa|dsa)[\w.-]*|credentials[\w.-]*\.json|\.npmrc|\.pypirc|\.netrc)(?=$|[\s"'])/gi;

/** True when a shell command names a secret file (.env, id_rsa, credentials.json, .npmrc, ...). */
function commandReferencesSecretFile(command: string): boolean {
  if (!command) return false;
  for (const m of command.matchAll(SECRET_NAME_IN_COMMAND)) {
    const name = (m[1] ?? "").toLowerCase();
    if (name.endsWith(".example") || name.endsWith(".sample")) continue;
    return true;
  }
  return false;
}

/**
 * Tools that change Rylow's own configuration. They ask even where the mode would allow their
 * risk level (auto, auto-edit, yolo) and no saved rule can approve them in advance: the person
 * sees every change before it is made.
 */
export const ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set(["update_settings"]);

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
   * 1. Untrusted workspace -> mode capped at "ask", project-scope allow rules ignored
   * 2. Deny rules (always win)
   * 3. Hard invariants (credential protection)
   * 4. Mode x risk baseline table
   * 5. Rule overrides (escalate allow to ask, or permit ask to allow)
   */
  evaluate(input: PolicyInput): PolicyDecision {
    // 1. Untrusted workspace: nothing runs without approval (mode capped at
    // "ask"; "plan" stays "plan") and the repository's own allow rules do not count.
    const trusted = input.workspace.trusted;
    let effectiveMode: ApprovalMode = trusted || input.mode === "plan" ? input.mode : "ask";
    // permissions.allowYolo=false: yolo is never honored, whatever asked for it.
    if (effectiveMode === "yolo" && input.allowYolo === false) {
      effectiveMode = "ask";
    }

    // Repository-controlled scopes (project, local) never count in an untrusted workspace.
    const rules = trusted
      ? (input.rules ?? [])
      : (input.rules ?? []).filter(
          (r) => !(r.effect === "allow" && isRepoControlledScope(r.scope)),
        );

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
    const targetPath = normalizeGuardPath(
      typeof argsObj?.path === "string"
        ? argsObj.path
        : typeof argsObj?.file === "string"
          ? argsObj.file
          : "",
    );
    const commandText = typeof argsObj?.command === "string" ? argsObj.command : "";

    if (
      targetPath.includes(".rylow/credentials.json") ||
      normalizeGuardPath(commandText).includes(".rylow/credentials.json") ||
      commandReferencesSecretFile(commandText)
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
      if (effectiveMode === "auto" && input.risk === "R2" && !sandboxActive && failClosed) {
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

    // 4b. Self-configuration is never silent: no mode and no stored rule lets it through.
    if (ALWAYS_ASK_TOOLS.has(input.tool)) {
      return {
        effect: "ask",
        risk: input.risk,
        reason: "Changing Rylow settings always needs your approval",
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
      if (input.risk === "R3" && !canAutoAllowR3(matchingAllow.scope)) {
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
      reason: trusted
        ? `Approval required for risk level '${input.risk}' in mode '${effectiveMode}'`
        : `Approval required for risk level '${input.risk}': workspace is not trusted`,
    };
  }
}
