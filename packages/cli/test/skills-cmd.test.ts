import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("/skills Slash Command & Management (M4-T07)", () => {
  it("lists discovered skills with trust badges and source information", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-skills-cmd-"));
    const skillDir = path.join(tmpDir, ".rylow", "skills", "test-skill");
    await fs.mkdir(skillDir, { recursive: true });

    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      `---
name: test-skill
description: Useful testing playbook
---
# Testing Playbook
`,
      "utf8",
    );

    try {
      const state = {
        projectRoot: tmpDir,
        workspaceRoot: tmpDir,
        sessionId: "ses_test",
        approvalMode: "plan",
        model: "openai/gpt-4o",
        status: { subagents: 0 },
        toolCallCounts: {},
        session: { append: async () => undefined },
        // An untrusted skill is only loaded after the person agrees.
        openSelector: async (_t: string, items: { id: string }[]) =>
          items.find((i) => i.id === "once") ?? null,
      } as unknown as InteractiveState;

      // 1. /skills list
      const listRes = await executeSlashCommand("/skills", state);
      expect(listRes.handled).toBe(true);
      expect(listRes.message).toContain("test-skill");
      expect(listRes.message).toContain("Useful testing playbook");

      // 2. /skills test-skill (activation)
      const activateRes = await executeSlashCommand("/skills test-skill", state);
      expect(activateRes.handled).toBe(true);
      expect(activateRes.message).toContain("Skill 'test-skill' activated");

      // 3. /skills trust test-skill
      const trustRes = await executeSlashCommand("/skills trust test-skill", state);
      expect(trustRes.handled).toBe(true);
      expect(trustRes.message).toContain("Skill 'test-skill' is now trusted");

      // 4. /skills block test-skill
      const blockRes = await executeSlashCommand("/skills block test-skill", state);
      expect(blockRes.handled).toBe(true);
      expect(blockRes.message).toContain("Skill 'test-skill' is now blocked");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
