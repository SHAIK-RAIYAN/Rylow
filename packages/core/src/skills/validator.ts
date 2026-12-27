import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import YAML from "yaml";
import type { SkillMeta, SkillSource, SkillTrust, SkillValidationResult } from "./types.js";

/**
 * Validates a skill name per Agent Skills spec:
 * 1–64 characters, lowercase alphanumeric and single hyphens, no leading/trailing hyphen, no double hyphen.
 */
export function isValidSkillName(name: string): boolean {
  if (!name || name.length < 1 || name.length > 64) {
    return false;
  }
  // No leading or trailing hyphens
  if (name.startsWith("-") || name.endsWith("-")) {
    return false;
  }
  // No consecutive hyphens
  if (name.includes("--")) {
    return false;
  }
  // Lowercase alphanumeric and single hyphens only
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
}

/** The skill file name present in a directory: SKILL.md, else skill.md. Throws when neither exists. */
async function findSkillFileName(skillDir: string): Promise<string> {
  const names = await fs.readdir(skillDir);
  for (const candidate of ["SKILL.md", "skill.md"]) {
    if (names.includes(candidate)) return candidate;
  }
  throw new Error(`No SKILL.md in ${skillDir}`);
}

/**
 * Computes deterministic SHA-256 hash for a skill directory based on SKILL.md and files.
 */
export async function computeSkillHash(skillDir: string): Promise<string> {
  const hash = createHash("sha256");

  // validateSkill accepts SKILL.md or skill.md; hash whichever file really exists. Read
  // errors propagate: a partial or empty hash would make trust survive any content change.
  const skillMdName = await findSkillFileName(skillDir);
  {
    const skillMdPath = path.join(skillDir, skillMdName);
    const skillMdContent = await fs.readFile(skillMdPath, "utf8");
    hash.update("SKILL.md\0");
    hash.update(skillMdContent.replace(/\r\n/g, "\n"));

    // Collect all other files recursively
    const fileEntries: Array<{ relPath: string; content: Buffer }> = [];
    async function walk(dir: string, base: string) {
      const items = await fs.readdir(dir, { withFileTypes: true });
      for (const item of items) {
        const fullPath = path.join(dir, item.name);
        const relPath = path.relative(base, fullPath).replace(/\\/g, "/");
        if (item.isDirectory()) {
          if (item.name === "node_modules" || item.name === ".git") continue;
          await walk(fullPath, base);
        } else if (item.isFile() && !(dir === skillDir && item.name === skillMdName)) {
          const content = await fs.readFile(fullPath);
          fileEntries.push({ relPath, content });
        }
      }
    }

    await walk(skillDir, skillDir);
    fileEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));

    for (const f of fileEntries) {
      hash.update(`\0${f.relPath}\0`);
      hash.update(f.content);
    }
  }

  return `sha256:${hash.digest("hex")}`;
}

/**
 * Validates a SKILL.md file or raw content string against the Agent Skills specification.
 * Normative reference: SKILLS.md §1 & §3, https://agentskills.io/specification
 */
export async function validateSkill(options: {
  dir: string;
  source?: SkillSource | undefined;
  trust?: SkillTrust | undefined;
  parentDirName?: string | undefined;
  rawContent?: string | undefined;
}): Promise<SkillValidationResult> {
  const { dir, source = "user", trust = "untrusted" } = options;
  const errors: string[] = [];
  const warnings: string[] = [];

  let content = options.rawContent;
  if (!content) {
    try {
      content = await fs.readFile(path.join(dir, "SKILL.md"), "utf8");
    } catch {
      try {
        content = await fs.readFile(path.join(dir, "skill.md"), "utf8");
      } catch {
        return {
          valid: false,
          errors: ["Missing required 'SKILL.md' file in skill directory"],
          warnings: [],
        };
      }
    }
  }

  const normalizedContent = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalizedContent.split("\n");

  // 1. Line limits check
  if (lines.length > 2000) {
    errors.push(`SKILL.md exceeds hard limit of 2,000 lines (${lines.length} lines detected)`);
  } else if (lines.length > 500) {
    warnings.push(`SKILL.md exceeds recommended 500 lines limit (${lines.length} lines detected)`);
  }

  // 2. Parse YAML Frontmatter
  if (!normalizedContent.startsWith("---")) {
    errors.push("SKILL.md must start with YAML frontmatter delimiter '---'");
    return { valid: false, errors, warnings };
  }

  const secondDelimiterIndex = normalizedContent.indexOf("\n---", 3);
  if (secondDelimiterIndex === -1) {
    errors.push("SKILL.md frontmatter is missing closing '---' delimiter");
    return { valid: false, errors, warnings };
  }

  const frontmatterStr = normalizedContent.slice(3, secondDelimiterIndex).trim();
  const body = normalizedContent.slice(secondDelimiterIndex + 4).trim();

  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = (YAML.parse(frontmatterStr, { customTags: [] }) ?? {}) as Record<string, unknown>;
    if (typeof frontmatter !== "object" || frontmatter === null || Array.isArray(frontmatter)) {
      errors.push("SKILL.md frontmatter must be a YAML mapping/object");
      return { valid: false, errors, warnings };
    }
  } catch (err: unknown) {
    errors.push(
      `Failed to parse YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { valid: false, errors, warnings };
  }

  // 3. Validate 'name'
  const name = frontmatter.name;
  if (typeof name !== "string" || name.trim().length === 0) {
    errors.push("Missing required frontmatter field 'name'");
  } else {
    if (!isValidSkillName(name)) {
      errors.push(
        `Invalid skill name '${name}'. Name must be 1–64 characters, lowercase alphanumeric with single hyphens, no leading/trailing hyphens, and no double hyphens ('--')`,
      );
    }

    const expectedDirName = options.parentDirName ?? path.basename(dir);
    if (expectedDirName && name !== expectedDirName) {
      errors.push(`Skill name '${name}' must equal its parent directory name '${expectedDirName}'`);
    }
  }

  // 4. Validate 'description'
  const description = frontmatter.description;
  if (typeof description !== "string" || description.trim().length === 0) {
    errors.push("Missing required frontmatter field 'description'");
  } else if (description.length > 1024) {
    errors.push(
      `Skill description exceeds maximum length of 1,024 characters (${description.length} chars)`,
    );
  }

  // 5. Validate optional fields
  let license: string | undefined;
  if (frontmatter.license !== undefined) {
    if (typeof frontmatter.license !== "string") {
      errors.push("Field 'license' must be a string");
    } else if (frontmatter.license.length > 100) {
      warnings.push(`Skill license string unusually long (${frontmatter.license.length} chars)`);
      license = frontmatter.license;
    } else {
      license = frontmatter.license;
    }
  }

  let compatibility: string | undefined;
  if (frontmatter.compatibility !== undefined) {
    if (typeof frontmatter.compatibility !== "string") {
      errors.push("Field 'compatibility' must be a string");
    } else if (frontmatter.compatibility.length > 500) {
      errors.push("Field 'compatibility' exceeds maximum length of 500 characters");
    } else {
      compatibility = frontmatter.compatibility;
    }
  }

  let metadata: Record<string, string> | undefined;
  if (frontmatter.metadata !== undefined) {
    if (
      typeof frontmatter.metadata !== "object" ||
      frontmatter.metadata === null ||
      Array.isArray(frontmatter.metadata)
    ) {
      errors.push("Field 'metadata' must be a key-value object of strings");
    } else {
      metadata = {};
      for (const [k, v] of Object.entries(frontmatter.metadata)) {
        metadata[k] = String(v);
      }
    }
  }

  let allowedTools: string[] | undefined;
  const allowedToolsRaw = frontmatter["allowed-tools"] ?? frontmatter.allowedTools;
  if (allowedToolsRaw !== undefined) {
    if (typeof allowedToolsRaw === "string") {
      allowedTools = allowedToolsRaw.trim().split(/\s+/).filter(Boolean);
    } else if (Array.isArray(allowedToolsRaw)) {
      allowedTools = allowedToolsRaw.map(String);
    } else {
      warnings.push(
        "Field 'allowed-tools' should be a space-separated string or array of tool names",
      );
    }
  }

  // Check for unknown keys (forward-compatible warnings)
  const knownKeys = new Set([
    "name",
    "description",
    "license",
    "compatibility",
    "metadata",
    "allowed-tools",
    "allowedTools",
    "version",
  ]);
  for (const k of Object.keys(frontmatter)) {
    if (!knownKeys.has(k)) {
      warnings.push(`Unknown frontmatter key '${k}' ignored (forward-compatible)`);
    }
  }

  // 6. Validate body tokens
  const estimatedBodyTokens = Math.ceil(body.length / 4);
  if (estimatedBodyTokens > 5000) {
    warnings.push(
      `Skill body exceeds recommended 5,000 tokens limit (~${estimatedBodyTokens} tokens estimated)`,
    );
  }

  // 7. Check relative references
  const pathMatches = body.match(/(?:\.\/|\.\.\/|[a-zA-Z0-9_-]+\/)[^\s)\]'"]+/g) ?? [];
  for (const p of pathMatches) {
    if (p.includes("../") || p.startsWith("/")) {
      errors.push(`Skill contains escaping or absolute file path reference '${p}'`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  let contentHash: string;
  try {
    contentHash = await computeSkillHash(dir);
  } catch (err: unknown) {
    errors.push(`Could not hash skill: ${err instanceof Error ? err.message : String(err)}`);
    return { valid: false, errors, warnings };
  }

  const skill: SkillMeta = {
    name: String(name),
    description: String(description),
    license,
    compatibility,
    metadata,
    allowedTools,
    dir,
    source,
    trust,
    version: typeof frontmatter.version === "string" ? frontmatter.version : metadata?.version,
    bodyTokens: estimatedBodyTokens,
    contentHash,
    body,
  };

  return {
    valid: true,
    errors: [],
    warnings,
    skill,
  };
}
