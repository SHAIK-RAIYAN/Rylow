import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import { auditLog, type ShellDialect, tokenizeCommand } from "@rylow/sandbox";
import { commandOf, matchesPathPattern, normalizePolicyPath, pathsOf, urlHostOf } from "./paths.js";
import type { PolicyDecision, PolicyInput, PolicyRule, RuleEffect } from "./types.js";

/** Tools whose process runs inside the OS sandbox. MCP, web and integration tools do not. */
export const SANDBOXED_TOOLS: ReadonlySet<string> = new Set(["shell", "run_check"]);

/** The dialect the shell tool really runs on this host (PowerShell on Windows, bash elsewhere). */
function hostDialect(): ShellDialect {
  return process.platform === "win32" ? "pwsh" : "bash";
}

/** Host match: exact, trailing wildcard, or a leading wildcard (*.example.com, also the bare domain). */
function matchesDomain(pattern: string, host: string): boolean {
  if (pattern === "*" || pattern === host) return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".example.com"
    return host.endsWith(suffix) || host === pattern.slice(2);
  }
  return matchesWildcard(pattern, host);
}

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
function splitShellSegments(
  cmd: string,
  dialect: ShellDialect,
): { ok: boolean; segments: string[]; redirects: boolean } {
  const res = tokenizeCommand(cmd, dialect);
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
function matchesCommandPattern(
  rule: PolicyRule,
  pattern: string,
  cmd: string,
  dialect: ShellDialect,
): boolean {
  const trimmed = cmd.trim();
  if (isLiteralPattern(pattern) && pattern.trim() === trimmed) return true;
  const { ok, segments, redirects } = splitShellSegments(trimmed, dialect);
  if (rule.effect === "allow") {
    if (!ok || segments.length === 0) return false;
    if (redirects && !/[<>]/.test(pattern)) return false;
    return segments.every((seg) => matchesWildcard(pattern, seg));
  }
  // Deny and ask are case-insensitive: `CURL x` and `Curl x` must not slip past `curl*`.
  const lowerPattern = pattern.toLowerCase();
  return (
    matchesWildcard(lowerPattern, trimmed.toLowerCase()) ||
    segments.some((seg) => matchesWildcard(lowerPattern, seg.toLowerCase()))
  );
}

/**
 * Evaluates whether a PolicyRule applies to a tool call and its arguments.
 */
export function matchesRule(
  rule: PolicyRule,
  tool: string,
  args?: unknown,
  dialect: ShellDialect = hostDialect(),
): boolean {
  // 1. Tool match
  if (!matchesWildcard(rule.tool, tool)) {
    return false;
  }

  const argsObj = args && typeof args === "object" ? (args as Record<string, unknown>) : null;

  // 2. Pattern match (for shell command)
  if (rule.pattern) {
    // argv-array commands are matched as the quoted command line they run as.
    const cmd = commandOf(argsObj);
    if (!matchesCommandPattern(rule, rule.pattern, cmd, dialect)) {
      return false;
    }
  }

  // 3. Path match
  if (rule.path) {
    // Every path the call touches counts (apply_patch bodies, from/to, items[].path ...):
    // deny/ask rules fire on any match, an allow rule needs all of them to match.
    const targets = pathsOf(argsObj);
    const rulePath = rule.path;
    if (targets.length === 0) {
      if (!matchesWildcard(rulePath, "")) return false;
    } else if (rule.effect === "allow") {
      if (!targets.every((t) => matchesPathPattern(rulePath, t))) return false;
    } else if (!targets.some((t) => matchesPathPattern(rulePath, t))) {
      return false;
    }
  }

  // 4. Domain match
  if (rule.domain) {
    const urlStr = typeof argsObj?.url === "string" ? argsObj.url : "";
    const host = urlHostOf(argsObj) || urlStr;
    if (!matchesDomain(rule.domain.toLowerCase(), host.toLowerCase())) {
      return false;
    }
  }

  return true;
}

/** project/local settings live in the repository; they are not the person's own choice. */
function isRepoControlledScope(scope: PolicyRule["scope"]): boolean {
  return scope === "project" || scope === "local";
}

/** A rule with no pattern, path or domain approves every call to its tool. */
function isBroadRule(rule: PolicyRule): boolean {
  return !rule.pattern && !rule.path && !rule.domain;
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

/** Globs or wildcards aimed at the credential store (`cat ~/.rylow/*`, `type .rylow\\cred*`). */
function commandTouchesRylowStore(command: string): boolean {
  return /\.rylow[\\/]+(?:[^\s"']*[*?[]|cred)/i.test(command);
}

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
    const decision = this.evaluateCore(input);
    // Every non-allow decision is recorded (metadata only; the command is redacted and cut).
    if (decision.effect !== "allow") {
      auditLog({
        type: "policy",
        tool: input.tool,
        effect: decision.effect,
        risk: decision.risk,
        code: decision.code,
        reason: decision.reason,
        mode: input.mode,
        command: commandOf(input.args) || undefined,
        paths: pathsOf(input.args),
      });
    }
    return decision;
  }

  private evaluateCore(input: PolicyInput): PolicyDecision {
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
    const targetPaths = pathsOf(argsObj).map((p) => normalizeGuardPath(normalizePolicyPath(p)));
    const commandText = commandOf(argsObj);

    if (
      targetPaths.some((p) => p.includes(".rylow/credentials")) ||
      normalizeGuardPath(commandText).includes(".rylow/credentials.json") ||
      commandTouchesRylowStore(commandText) ||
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
    // The OS sandbox only wraps shell and run_check. MCP, web and integration tools run in
    // this process, so they never get the sandbox's R2 relaxation.
    const sandboxActive = (input.sandbox?.active ?? false) && SANDBOXED_TOOLS.has(input.tool);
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

    // 6. Baseline is ask (e.g. ask mode or R2/R3 in auto-edit): check for matching allow rules.
    // An ask rule that also matches wins over the allow rule.
    const matchingAskRule = rules.find(
      (r) => r.effect === "ask" && matchesRule(r, input.tool, input.args),
    );
    if (matchingAskRule) {
      return {
        effect: "ask",
        risk: input.risk,
        reason: `Action requires approval per policy rule '${matchingAskRule.tool}'`,
        matchedRule: matchingAskRule,
      };
    }
    const matchingAllow = rules.find(
      (r) => r.effect === "allow" && matchesRule(r, input.tool, input.args),
    );
    if (matchingAllow) {
      // For R3 actions, project-scope rules cannot auto-allow; only user/managed scopes can
      if (
        input.risk === "R3" &&
        (!canAutoAllowR3(matchingAllow.scope) ||
          (matchingAllow.scope === "session" && isBroadRule(matchingAllow)))
      ) {
        return {
          effect: "ask",
          risk: input.risk,
          reason: "This rule cannot auto-allow dangerous R3 actions; approval required",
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
