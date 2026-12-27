import type { ApprovalMode, RiskLevel } from "@rylow/protocol";

export type RuleEffect = "allow" | "ask" | "deny";

export type RuleScope = "user" | "project" | "local" | "session" | "managed";

export interface PolicyRule {
  effect: RuleEffect;
  tool: string; // glob or tool name ("*", "shell", "mcp__github__*")
  pattern?: string | undefined; // for shell commands
  path?: string | undefined; // relative or glob path for fs tools
  domain?: string | undefined; // host glob for network tools
  scope?: RuleScope | undefined;
}

export interface WorkspaceContext {
  root: string;
  additionalDirectories?: string[] | undefined;
  trusted: boolean;
}

export interface SandboxContext {
  active: boolean;
  kind: "seatbelt" | "bwrap" | "srt-windows" | "container" | "wsl" | "native-minimal" | "none";
  network: "off" | "allowlist" | "on";
  failClosed?: boolean | undefined;
}

export interface PolicyInput {
  tool: string;
  args?: unknown | undefined;
  risk: RiskLevel;
  mode: ApprovalMode;
  workspace: WorkspaceContext;
  sandbox?: SandboxContext | undefined;
  rules?: PolicyRule[] | undefined;
  /** permissions.allowYolo; when false, mode "yolo" is treated as "ask". */
  allowYolo?: boolean | undefined;
  isSubagent?: boolean | undefined;
  writeScope?: string[] | undefined;
}

export interface PolicyDecision {
  effect: RuleEffect;
  risk: RiskLevel;
  reason: string;
  code?: string | undefined;
  matchedRule?: PolicyRule | undefined;
}
