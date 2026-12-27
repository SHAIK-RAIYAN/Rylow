import * as fs from "node:fs";
import * as path from "node:path";
import type { RiskLevel } from "@rylow/protocol";
import { auditLog } from "@rylow/sandbox";
import { commandOf, normalizePolicyPath, pathsOf, urlHostOf } from "./paths.js";
import type { PolicyRule } from "./types.js";

export interface SettingsLocalFile {
  permissions?:
    | {
        rules?: PolicyRule[] | undefined;
      }
    | undefined;
}

export interface ResolveApprovalOptions {
  decision: "once" | "session" | "always" | "deny";
  tool: string;
  args?: unknown | undefined;
  risk: RiskLevel;
  workspaceRoot: string;
  pattern?: string | undefined;
  denyReason?: string | undefined;
}

export interface ApprovalResult {
  approved: boolean;
  decision: "once" | "session" | "always" | "deny";
  rule?: PolicyRule | undefined;
  reason?: string | undefined;
}

/**
 * Generalizes a shell command into a safe pattern for rules.
 * e.g. "npm test --watch" -> "npm test*"
 */
export function generalizeCommandPattern(command: string): string {
  const trimmed = command.trim();
  const parts = trimmed.split(/\s+/);
  if (
    parts.length >= 2 &&
    (parts[0] === "npm" || parts[0] === "pnpm" || parts[0] === "yarn" || parts[0] === "cargo")
  ) {
    // `npm run <script>` and `npx`-like subcommands run arbitrary scripts: keep the full command.
    const sub = parts[1] ?? "";
    if (!["run", "exec", "x", "dlx", "create", "init", "install", "i", "add"].includes(sub)) {
      return `${parts[0]} ${sub}*`;
    }
  }
  return trimmed;
}

/**
 * Loads project-local rules from `<workspaceRoot>/.rylow/settings.local.json`.
 */
export async function loadProjectLocalRules(workspaceRoot: string): Promise<PolicyRule[]> {
  const settingsPath = path.join(workspaceRoot, ".rylow", "settings.local.json");
  if (!fs.existsSync(settingsPath)) {
    return [];
  }

  try {
    const raw = await fs.promises.readFile(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as SettingsLocalFile;
    const rules = parsed.permissions?.rules;
    if (Array.isArray(rules)) {
      return rules.map((r) => ({ ...r, scope: "local" as const }));
    }
  } catch {
    // Corrupt or invalid JSON ignored
  }

  return [];
}

/**
 * Appends an allow rule to project-local settings (`.rylow/settings.local.json`).
 * R3 dangerous rules are strictly prohibited from being persisted as 'always allow'.
 */
export async function saveProjectLocalRule(
  workspaceRoot: string,
  rule: PolicyRule,
  risk?: RiskLevel,
): Promise<void> {
  if (risk === "R3" && rule.effect === "allow") {
    throw new Error("Always-allow rules are not permitted for dangerous R3 actions");
  }

  const rylowDir = path.join(workspaceRoot, ".rylow");
  const settingsPath = path.join(rylowDir, "settings.local.json");

  await fs.promises.mkdir(rylowDir, { recursive: true });

  let data: SettingsLocalFile = {};
  if (fs.existsSync(settingsPath)) {
    try {
      const raw = await fs.promises.readFile(settingsPath, "utf8");
      data = JSON.parse(raw) as SettingsLocalFile;
    } catch {
      data = {};
    }
  }

  if (!data.permissions) {
    data.permissions = {};
  }
  if (!Array.isArray(data.permissions.rules)) {
    data.permissions.rules = [];
  }

  const ruleToStore: PolicyRule = {
    ...rule,
    scope: "local",
  };

  data.permissions.rules.push(ruleToStore);

  // Write atomically
  const tmpPath = path.join(
    rylowDir,
    `.settings.local.json.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`,
  );
  await fs.promises.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await fs.promises.rename(tmpPath, settingsPath);
}

/**
 * Manages runtime session rules and approval resolution.
 */
export class ApprovalRuleManager {
  private sessionRules: PolicyRule[] = [];

  constructor(initialSessionRules?: PolicyRule[]) {
    if (initialSessionRules) {
      this.sessionRules = [...initialSessionRules];
    }
  }

  getSessionRules(): PolicyRule[] {
    return [...this.sessionRules];
  }

  addSessionRule(rule: PolicyRule): void {
    this.sessionRules.push({
      ...rule,
      scope: "session",
    });
  }

  clearSessionRules(): void {
    this.sessionRules = [];
  }

  /**
   * Resolves an interactive approval decision.
   */
  async resolveDecision(options: ResolveApprovalOptions): Promise<ApprovalResult> {
    const { decision, tool, args, risk, workspaceRoot, denyReason } = options;
    auditLog({
      type: "approval",
      tool,
      decision,
      risk,
      command: commandOf(args) || undefined,
      paths: pathsOf(args),
    });

    if (decision === "deny") {
      return {
        approved: false,
        decision: "deny",
        reason: denyReason || "POLICY_DENIED_BY_USER",
      };
    }

    if (decision === "once") {
      return {
        approved: true,
        decision: "once",
      };
    }

    // Pattern determination
    // Narrow the stored rule to what was approved: the command, the path or the URL host.
    // A tool-wide rule would approve every later call to that tool, other paths included.
    let pattern = options.pattern;
    let rulePath: string | undefined;
    let domain: string | undefined;
    const cmd = commandOf(args);
    if (!pattern && cmd) {
      pattern = decision === "always" ? generalizeCommandPattern(cmd) : cmd;
    }
    if (!cmd) {
      const paths = pathsOf(args);
      const host = urlHostOf(args);
      if (paths.length === 1 && !host) {
        rulePath = normalizePolicyPath(paths[0] ?? "");
      } else if (host && paths.length === 0) {
        domain = host;
      } else if (paths.length > 0 || host) {
        // Several targets cannot be narrowed to one rule: approve this call only.
        return { approved: true, decision: "once" };
      }
    }

    const newRule: PolicyRule = {
      effect: "allow",
      tool,
      pattern,
      ...(rulePath ? { path: rulePath } : {}),
      ...(domain ? { domain } : {}),
      scope: decision === "session" ? "session" : "local",
    };

    if (decision === "session") {
      this.addSessionRule(newRule);
      return {
        approved: true,
        decision: "session",
        rule: newRule,
      };
    }

    if (decision === "always") {
      if (risk === "R3") {
        throw new Error("Always-allow rules are not permitted for dangerous R3 actions");
      }
      await saveProjectLocalRule(workspaceRoot, newRule, risk);
      this.addSessionRule(newRule); // Also apply to current session
      return {
        approved: true,
        decision: "always",
        rule: newRule,
      };
    }

    return {
      approved: false,
      decision: "deny",
      reason: "UNKNOWN_DECISION",
    };
  }
}
