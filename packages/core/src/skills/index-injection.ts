import { escapeUntrustedText } from "@rylow/sandbox";
import type { SkillIndexOptions, SkillMeta } from "./types.js";

/** One line, no tag-like boundary text, at most 300 chars: project skills are untrusted input. */
function oneLine(description: string): string {
  const flat = escapeUntrustedText(description.replace(/\s+/g, " ").trim());
  return flat.length > 300 ? `${flat.slice(0, 297)}...` : flat;
}

/**
 * Builds the compact Stage 1 Skill Index for injection into the stable prompt prefix.
 *
 * Rules:
 * 1. Includes trusted and builtin skills.
 * 2. Includes untrusted project skills tagged with `[needs approval]`.
 * 3. Excludes blocked skills.
 * 4. Alphabetically sorted by name for prompt cache stability.
 * 5. Bounded by maxTokens (default: 2,000 tokens ≈ 8,000 characters).
 * 6. Appends a hint when truncated past the cap.
 *
 * Normative reference: SKILLS.md §4
 */
export function buildSkillIndex(
  skills: SkillMeta[],
  options?: SkillIndexOptions,
): { indexText: string; skillsIncluded: number; totalAvailable: number; truncated: boolean } {
  const maxTokens = options?.maxTokens ?? 2000;
  const maxChars = maxTokens * 4;
  // Untrusted project skills are listed only in a trusted workspace.
  const includeUntrustedProject =
    (options?.includeUntrustedProject ?? true) && (options?.workspaceTrusted ?? true);

  // Filter eligible skills
  const eligible = skills.filter((s) => {
    if (s.trust === "blocked") return false;
    if (s.trust === "trusted" || s.source === "builtin") return true;
    if (includeUntrustedProject && (s.source === "project" || s.source === "project-agents")) {
      return true;
    }
    return false;
  });

  // Sort alphabetically by name for prompt cache stability
  eligible.sort((a, b) => a.name.localeCompare(b.name));

  if (eligible.length === 0) {
    return {
      indexText: "",
      skillsIncluded: 0,
      totalAvailable: 0,
      truncated: false,
    };
  }

  const lines: string[] = ["# Available Skills"];
  let currentChars = lines[0]?.length ?? 0;
  let includedCount = 0;
  let truncated = false;

  for (let i = 0; i < eligible.length; i++) {
    const s = eligible[i];
    if (!s) continue;
    const approvalTag =
      s.trust === "untrusted" && (s.source === "project" || s.source === "project-agents")
        ? " [needs approval]"
        : "";
    const entry = `- ${s.name}${approvalTag}: ${oneLine(s.description)}`;

    if (currentChars + entry.length + 1 > maxChars && includedCount > 0) {
      truncated = true;
      const remaining = eligible.length - includedCount;
      lines.push(`... (${remaining} more skills available via skill_load)`);
      break;
    }

    lines.push(entry);
    currentChars += entry.length + 1;
    includedCount++;
  }

  return {
    indexText: lines.join("\n"),
    skillsIncluded: includedCount,
    totalAvailable: eligible.length,
    truncated,
  };
}
