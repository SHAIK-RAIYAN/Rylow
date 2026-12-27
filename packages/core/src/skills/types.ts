export type SkillSource = "project" | "project-agents" | "user" | "user-agents" | "builtin";

export type SkillTrust = "trusted" | "untrusted" | "blocked";

export interface SkillMeta {
  name: string;
  description: string;
  license?: string | undefined;
  compatibility?: string | undefined;
  metadata?: Record<string, string> | undefined;
  allowedTools?: string[] | undefined;
  dir: string;
  source: SkillSource;
  trust: SkillTrust;
  version?: string | undefined;
  bodyTokens: number;
  contentHash: string;
  body?: string | undefined;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  skill?: SkillMeta | undefined;
}

export interface SkillDiscoveryOptions {
  workspaceRoot: string;
  userHome?: string | undefined;
  builtinSkillsDir?: string | undefined;
  trustedHashes?: Record<string, string> | undefined;
  blockedSkills?: string[] | undefined;
  disabledSkills?: string[] | undefined;
}

export interface SkillIndexOptions {
  maxTokens?: number | undefined; // Default: 2,000 tokens
  includeUntrustedProject?: boolean | undefined; // Default: true (marked with [needs approval])
  /** False in an untrusted workspace: project skills that are not trusted are left out. */
  workspaceTrusted?: boolean | undefined;
}
