import { discoverSkills, executeSkillLoad, persistSkillTrust, type SkillMeta } from "@rylow/core";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { skillsUserHome } from "../../runtime/tools.js";
import type { InteractiveState } from "../types.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";

const TRUST_BADGE: Record<SkillMeta["trust"], string> = {
  trusted: "[trusted]",
  blocked: "[blocked]",
  untrusted: "[untrusted]",
};

/**
 * Asks the person whether an untrusted skill may be loaded: once, and
 * remembered, or not at all. Without a selector (plain mode) it is denied.
 */
export async function confirmSkillViaSelector(
  state: Pick<InteractiveState, "openSelector">,
  skill: SkillMeta,
): Promise<{ approved: boolean; trust?: boolean }> {
  if (!state.openSelector) return { approved: false };
  const picked = await state.openSelector(
    `Skill '${skill.name}' (${skill.source}) is not trusted. Load it?`,
    [
      { id: "once", label: "Load once", description: "Do not remember" },
      {
        id: "trust",
        label: "Trust and load",
        description: `Remember this version (hash ${skill.contentHash.slice(0, 12)})`,
      },
      { id: "deny", label: "Deny" },
    ],
  );
  if (!picked || picked.id === "deny") return { approved: false };
  return picked.id === "trust" ? { approved: true, trust: true } : { approved: true };
}

/** Slash commands of the "skills" group. Returns undefined when the command is not in this group. */
export async function handleSkillsCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  if (command !== "/skills") return undefined;

  const subcmd = args[0]?.toLowerCase();
  const targetName = args[1];
  const userHome = skillsUserHome();
  const disc = await discoverSkills({ workspaceRoot: state.workspaceRoot, userHome });

  if (!subcmd || subcmd === "list") {
    if (disc.skills.length === 0) {
      return {
        handled: true,
        message:
          "No skills discovered. Place skills in .rylow/skills/<name>/SKILL.md or ~/.rylow/skills/<name>/SKILL.md.",
      };
    }
    const lines = ["Discovered Skills:"];
    for (const s of disc.skills) {
      lines.push(`  ${TRUST_BADGE[s.trust]} ${s.name} (${s.source}): ${s.description}`);
    }
    lines.push(
      "",
      "Use /skills <name> to load one, /skills trust|block <name> to remember a decision.",
    );
    return { handled: true, message: lines.join("\n") };
  }

  if (subcmd === "trust" || subcmd === "block") {
    if (!targetName) return { handled: true, message: `Usage: /skills ${subcmd} <skill-name>` };
    const skill = disc.skills.find((s) => s.name === targetName);
    if (!skill) return { handled: true, message: `Skill '${targetName}' not found.` };
    const res = await persistSkillTrust(skill, subcmd === "trust" ? "trusted" : "blocked", {
      workspaceRoot: state.workspaceRoot,
      userHome,
    });
    if (!res.ok) return { handled: true, message: res.reason };
    return {
      handled: true,
      message:
        subcmd === "trust"
          ? `Skill '${targetName}' is now trusted (hash: ${skill.contentHash.slice(0, 12)}). Saved to ${res.lockfilePath}. It becomes untrusted again if its files change.`
          : `Skill '${targetName}' is now blocked. Saved to ${res.lockfilePath}.`,
    };
  }

  // /skills <name>: load the skill into the model's context.
  const loadRes = await executeSkillLoad(
    { name: subcmd },
    {
      workspaceRoot: state.workspaceRoot,
      userHome,
      skills: disc.skills,
      onApprovalPrompt: async (skill) => {
        const answer = await confirmSkillViaSelector(state, skill);
        if (answer.approved && answer.trust) {
          await persistSkillTrust(skill, "trusted", {
            workspaceRoot: state.workspaceRoot,
            userHome,
          });
        }
        return { approved: answer.approved };
      },
    },
  );
  if (!loadRes.ok) {
    return { handled: true, message: `Failed to load skill '${subcmd}': ${loadRes.error}` };
  }

  // The instructions go into the session as a tagged message so the next model
  // request sees them; printing them alone would only show the person.
  const files = loadRes.data?.files ?? [];
  const text = [
    `<skill-activated name="${subcmd}">`,
    "The user activated this skill. Follow its instructions for this conversation.",
    "",
    loadRes.data?.body ?? "",
    files.length > 0
      ? `\nResource files (read with read_file): ${files.map((f) => f.path).join(", ")}`
      : "",
    "</skill-activated>",
  ].join("\n");
  await state.session.append({
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: state.sessionId,
    agent: "main",
    type: "user.message",
    data: { text, origin: "loop" },
  } as RylowEvent);

  return {
    handled: true,
    message: `Skill '${subcmd}' activated (${files.length} resource file(s)). Its instructions are now in the model's context.`,
  };
}
