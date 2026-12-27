import type { RiskLevel } from "@rylow/protocol";

export type ShellDialect = "bash" | "pwsh" | "cmd";

export interface RedirectTarget {
  op: string; // ">", ">>", "2>", "Out-File", etc.
  target: string;
  inJail: boolean;
}

export interface ClassifiedSimpleCommand {
  argv: string[];
  raw: string;
  risk: RiskLevel;
  class: string;
  redirects: RedirectTarget[];
}

export type ClassifierFlag =
  | "network"
  | "destructive"
  | "privilege"
  | "interpreter"
  | "global-install"
  | "outside-jail";

export interface CommandAnalysis {
  dialect: ShellDialect;
  commands: ClassifiedSimpleCommand[];
  risk: RiskLevel;
  parseOk: boolean;
  flags: ClassifierFlag[];
  explanation: string;
}

export interface ClassifierOptions {
  dialect?: "auto" | ShellDialect | undefined;
  workspaceRoot?: string | undefined;
  safeCommands?: string[] | undefined;
  dangerousCommands?: string[] | undefined;
  /** Environment the command will run with (the shell tool's `env` input). */
  env?: Record<string, string> | undefined;
}
