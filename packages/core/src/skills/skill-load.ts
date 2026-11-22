import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import { discoverSkills } from "./discovery.js";
import type { SkillMeta } from "./types.js";

export const skillLoadInputSchema = z.object({
  name: z.string().describe("The name of the skill to load into context"),
});
export type SkillLoadInput = z.infer<typeof skillLoadInputSchema>;

export const skillFileItemSchema = z.object({
  path: z.string(),
  size: z.number(),
});
export type SkillFileItem = z.infer<typeof skillFileItemSchema>;

export const skillLoadOutputSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: z.string(),
  trust: z.enum(["trusted", "untrusted", "blocked"]),
  body: z.string(),
  files: z.array(skillFileItemSchema),
  allowedTools: z.array(z.string()).optional(),
});
export type SkillLoadOutput = z.infer<typeof skillLoadOutputSchema>;

export const skillLoadContract: ToolContract<SkillLoadInput, SkillLoadOutput> = defineToolContract({
  name: "skill_load",
  description:
    "Loads the full instructions and resource file list of an available skill into active context.",
  inputSchema: skillLoadInputSchema,
  outputSchema: skillLoadOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export interface ExecuteSkillLoadOptions {
  workspaceRoot: string;
  skills?: SkillMeta[] | undefined;
  userHome?: string | undefined;
  builtinSkillsDir?: string | undefined;
  onApprovalPrompt?:
    | ((skill: SkillMeta) => Promise<{ approved: boolean; trust?: boolean }>)
    | undefined;
  trustStore?:
    | {
        isTrusted?: (name: string, hash: string) => boolean;
        trustSkill: (name: string, hash: string) => Promise<void> | void;
      }
    | undefined;
  activeResourcesAllowlist?: Set<string> | undefined;
}

/**
 * Scans a skill directory recursively and returns all relative file paths and their byte sizes.
 */
async function listSkillFiles(
  skillDir: string,
): Promise<Array<{ relPath: string; fullPath: string; size: number }>> {
  const result: Array<{ relPath: string; fullPath: string; size: number }> = [];

  async function walk(current: string) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name !== "SKILL.md" && entry.name !== "skill.md") {
        const stat = await fs.stat(full);
        const relPath = path.relative(skillDir, full).replace(/\\/g, "/");
        result.push({ relPath, fullPath: full, size: stat.size });
      }
    }
  }

  await walk(skillDir);
  result.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return result;
}

/**
 * Executes skill_load tool: validates trust, requests user approval if untrusted,
 * wraps the markdown body in XML tags, lists resource files, and adds them to allowlist.
 * Normative reference: SKILLS.md §4 (Stage 2) & §5
 */
export async function executeSkillLoad(
  input: SkillLoadInput,
  options: ExecuteSkillLoadOptions,
): Promise<ToolExecutionResult<SkillLoadOutput>> {
  const { workspaceRoot } = options;

  // 1. Resolve skill from cache or discovery
  let skills = options.skills;
  if (!skills) {
    const disc = await discoverSkills({
      workspaceRoot,
      userHome: options.userHome,
      builtinSkillsDir: options.builtinSkillsDir,
    });
    skills = disc.skills;
  }

  const skill = skills.find((s) => s.name === input.name);
  if (!skill) {
    return {
      ok: false,
      error: `Skill '${input.name}' not found. Check available skills using /skills.`,
      code: "NOT_FOUND",
    };
  }

  // 2. Blocked skills rejection
  if (skill.trust === "blocked") {
    return {
      ok: false,
      error: `POLICY_DENIED: Skill '${skill.name}' is blocked and cannot be activated.`,
      code: "POLICY_DENIED",
    };
  }

  // 3. Trust resolution and approval prompt for untrusted skills
  if (skill.trust === "untrusted") {
    const isNowTrusted = options.trustStore?.isTrusted?.(skill.name, skill.contentHash);
    if (!isNowTrusted) {
      if (!options.onApprovalPrompt) {
        return {
          ok: false,
          error: `POLICY_DENIED: Activation of untrusted skill '${skill.name}' requires user approval (no approval handler configured).`,
          code: "POLICY_DENIED",
        };
      }

      const promptRes = await options.onApprovalPrompt(skill);
      if (!promptRes.approved) {
        return {
          ok: false,
          error: `POLICY_DENIED: User denied activation of untrusted skill '${skill.name}'.`,
          code: "POLICY_DENIED",
        };
      }

      if (promptRes.trust && options.trustStore) {
        await options.trustStore.trustSkill(skill.name, skill.contentHash);
        skill.trust = "trusted";
      }
    } else {
      skill.trust = "trusted";
    }
  }

  // 4. Scan files in skill directory
  const filesFound = await listSkillFiles(skill.dir);

  // Register in resource allowlist for read_file access (Stage 3)
  if (options.activeResourcesAllowlist) {
    for (const f of filesFound) {
      options.activeResourcesAllowlist.add(path.resolve(f.fullPath));
    }
  }

  // 5. Wrap body per Agent Skills progressive disclosure spec
  const wrappedBody = `<skill name="${skill.name}" source="${skill.source}" trust="${skill.trust}">\n${skill.body ?? ""}\n</skill>`;

  return {
    ok: true,
    data: {
      name: skill.name,
      description: skill.description,
      source: skill.source,
      trust: skill.trust,
      body: wrappedBody,
      files: filesFound.map((f) => ({ path: f.relPath, size: f.size })),
      allowedTools: skill.allowedTools,
    },
  };
}
