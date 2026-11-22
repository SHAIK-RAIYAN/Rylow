import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildSkillIndex,
  computeSkillHash,
  discoverSkills,
  isValidSkillName,
  validateSkill,
} from "../src/skills/index.js";

describe("Skills System: Discovery, Spec Validator & Index Injection (M4-T06)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let userHome: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-skills-test-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    userHome = path.join(tmpDir, "home");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(userHome, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  describe("Spec Validator (Agent Skills Format)", () => {
    it("validates compliant skill names and rejects invalid names per spec", () => {
      // Valid names
      expect(isValidSkillName("pdf-tools")).toBe(true);
      expect(isValidSkillName("git-status-checker")).toBe(true);
      expect(isValidSkillName("code-review-123")).toBe(true);
      expect(isValidSkillName("tool1")).toBe(true);
      expect(isValidSkillName("a")).toBe(true);

      // Invalid names
      expect(isValidSkillName("")).toBe(false);
      expect(isValidSkillName("-leading-hyphen")).toBe(false);
      expect(isValidSkillName("trailing-hyphen-")).toBe(false);
      expect(isValidSkillName("double--hyphen")).toBe(false);
      expect(isValidSkillName("Uppercase-Skill")).toBe(false);
      expect(isValidSkillName("skill_with_underscore")).toBe(false);
      expect(isValidSkillName("skill.with.dots")).toBe(false);
      expect(isValidSkillName("a".repeat(65))).toBe(false);
    });

    it("validates compliant SKILL.md with frontmatter, body, and metadata", async () => {
      const skillDir = path.join(workspaceRoot, "my-tools");
      await fs.mkdir(skillDir, { recursive: true });

      const skillContent = `---
name: my-tools
description: Essential development tools and helpers
license: Apache-2.0
compatibility: node>=22
allowed-tools: Bash(git:*) Read
metadata:
  version: 1.2.0
  author: Rylow
---
# My Tools

Here is the body of the skill.
`;
      await fs.writeFile(path.join(skillDir, "SKILL.md"), skillContent, "utf8");

      const res = await validateSkill({
        dir: skillDir,
        parentDirName: "my-tools",
      });

      expect(res.valid).toBe(true);
      expect(res.errors).toHaveLength(0);
      expect(res.skill).toBeDefined();
      expect(res.skill?.name).toBe("my-tools");
      expect(res.skill?.description).toBe("Essential development tools and helpers");
      expect(res.skill?.license).toBe("Apache-2.0");
      expect(res.skill?.allowedTools).toEqual(["Bash(git:*)", "Read"]);
      expect(res.skill?.metadata?.version).toBe("1.2.0");
      expect(res.skill?.body).toContain("Here is the body of the skill.");
      expect(res.skill?.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    });

    it("rejects skill when name does not match parent directory name", async () => {
      const skillDir = path.join(workspaceRoot, "mismatched-dir");
      await fs.mkdir(skillDir, { recursive: true });

      const skillContent = `---
name: actual-name
description: A useful skill
---
Body text.
`;
      await fs.writeFile(path.join(skillDir, "SKILL.md"), skillContent, "utf8");

      const res = await validateSkill({
        dir: skillDir,
        parentDirName: "mismatched-dir",
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes("must equal its parent directory name"))).toBe(true);
    });

    it("rejects invalid descriptions and missing frontmatter delimiters", async () => {
      const skillDir = path.join(workspaceRoot, "bad-desc");
      await fs.mkdir(skillDir, { recursive: true });

      // 1. Missing description
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        `---
name: bad-desc
---
Body without description.
`,
        "utf8",
      );

      const res1 = await validateSkill({
        dir: skillDir,
        parentDirName: "bad-desc",
      });
      expect(res1.valid).toBe(false);
      expect(
        res1.errors.some((e) => e.includes("Missing required frontmatter field 'description'")),
      ).toBe(true);

      // 2. Description exceeding 1024 chars
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        `---
name: bad-desc
description: ${"x".repeat(1025)}
---
Body.
`,
        "utf8",
      );

      const res2 = await validateSkill({
        dir: skillDir,
        parentDirName: "bad-desc",
      });
      expect(res2.valid).toBe(false);
      expect(
        res2.errors.some((e) => e.includes("exceeds maximum length of 1,024 characters")),
      ).toBe(true);
    });

    it("rejects directory traversal and path escapes in relative references", async () => {
      const skillDir = path.join(workspaceRoot, "traversal-skill");
      await fs.mkdir(skillDir, { recursive: true });

      const skillContent = `---
name: traversal-skill
description: Tests path traversal
---
Check the external secret file at ../../../secret.env
`;
      await fs.writeFile(path.join(skillDir, "SKILL.md"), skillContent, "utf8");

      const res = await validateSkill({
        dir: skillDir,
        parentDirName: "traversal-skill",
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes("escaping or absolute file path reference"))).toBe(
        true,
      );
    });

    it("warns on SKILL.md > 500 lines and errors on hard limit > 2000 lines", async () => {
      const skillDir = path.join(workspaceRoot, "long-skill");
      await fs.mkdir(skillDir, { recursive: true });

      // 550 lines -> warning
      const warnLines = ["---", "name: long-skill", "description: Long skill", "---"];
      for (let i = 0; i < 550; i++) warnLines.push(`Line ${i}`);
      await fs.writeFile(path.join(skillDir, "SKILL.md"), warnLines.join("\n"), "utf8");

      const res1 = await validateSkill({
        dir: skillDir,
        parentDirName: "long-skill",
      });
      expect(res1.valid).toBe(true);
      expect(res1.warnings.some((w) => w.includes("exceeds recommended 500 lines limit"))).toBe(
        true,
      );

      // 2050 lines -> hard error
      const errorLines = ["---", "name: long-skill", "description: Long skill", "---"];
      for (let i = 0; i < 2050; i++) errorLines.push(`Line ${i}`);
      await fs.writeFile(path.join(skillDir, "SKILL.md"), errorLines.join("\n"), "utf8");

      const res2 = await validateSkill({
        dir: skillDir,
        parentDirName: "long-skill",
      });
      expect(res2.valid).toBe(false);
      expect(res2.errors.some((e) => e.includes("exceeds hard limit of 2,000 lines"))).toBe(true);
    });

    it("computes deterministic contentHash across SKILL.md and directory files", async () => {
      const skillDir = path.join(workspaceRoot, "hash-test");
      await fs.mkdir(path.join(skillDir, "scripts"), { recursive: true });

      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: hash-test\ndescription: Hash test\n---\nBody\n",
        "utf8",
      );
      await fs.writeFile(path.join(skillDir, "scripts", "run.sh"), "echo test\n", "utf8");

      const hash1 = await computeSkillHash(skillDir);
      const hash2 = await computeSkillHash(skillDir);
      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^sha256:[a-f0-9]{64}$/);

      // Modifying a file changes the hash
      await fs.writeFile(path.join(skillDir, "scripts", "run.sh"), "echo modified\n", "utf8");
      const hash3 = await computeSkillHash(skillDir);
      expect(hash3).not.toBe(hash1);
    });
  });

  describe("Skills Discovery & Precedence Order", () => {
    it("discovers skills across roots and enforces highest-precedence shadowing", async () => {
      // 1. Create project .rylow/skills/shared-skill
      const projRylowSkill = path.join(workspaceRoot, ".rylow", "skills", "shared-skill");
      await fs.mkdir(projRylowSkill, { recursive: true });
      await fs.writeFile(
        path.join(projRylowSkill, "SKILL.md"),
        "---\nname: shared-skill\ndescription: Project Rylow Version\n---\nProject Rylow Body\n",
        "utf8",
      );

      // 2. Create project .agents/skills/shared-skill (should be shadowed by .rylow/skills)
      const projAgentsSkill = path.join(workspaceRoot, ".agents", "skills", "shared-skill");
      await fs.mkdir(projAgentsSkill, { recursive: true });
      await fs.writeFile(
        path.join(projAgentsSkill, "SKILL.md"),
        "---\nname: shared-skill\ndescription: Project Agents Version\n---\nProject Agents Body\n",
        "utf8",
      );

      // 3. Create user ~/.rylow/skills/user-only
      const userSkill = path.join(userHome, ".rylow", "skills", "user-only");
      await fs.mkdir(userSkill, { recursive: true });
      await fs.writeFile(
        path.join(userSkill, "SKILL.md"),
        "---\nname: user-only\ndescription: User Only Skill\n---\nUser Body\n",
        "utf8",
      );

      // 4. Create builtin skills dir
      const builtinDir = path.join(tmpDir, "builtin");
      const builtinSkill = path.join(builtinDir, "builtin-helper");
      await fs.mkdir(builtinSkill, { recursive: true });
      await fs.writeFile(
        path.join(builtinSkill, "SKILL.md"),
        "---\nname: builtin-helper\ndescription: Built-in Helper Skill\n---\nBuiltin Body\n",
        "utf8",
      );

      const discovery = await discoverSkills({
        workspaceRoot,
        userHome,
        builtinSkillsDir: builtinDir,
      });

      expect(discovery.skills.length).toBe(3);

      const shared = discovery.skills.find((s) => s.name === "shared-skill");
      expect(shared).toBeDefined();
      expect(shared?.source).toBe("project");
      expect(shared?.description).toBe("Project Rylow Version");

      // Verify shadowing recorded
      expect(discovery.shadowed.length).toBe(1);
      expect(discovery.shadowed[0]?.name).toBe("shared-skill");
      expect(discovery.shadowed[0]?.shadowedBy).toBe("project");
      expect(discovery.shadowed[0]?.source).toBe("project-agents");

      const userOnly = discovery.skills.find((s) => s.name === "user-only");
      expect(userOnly).toBeDefined();
      expect(userOnly?.source).toBe("user");

      const builtin = discovery.skills.find((s) => s.name === "builtin-helper");
      expect(builtin).toBeDefined();
      expect(builtin?.source).toBe("builtin");
      expect(builtin?.trust).toBe("trusted");
    });

    it("respects disabled skills and blocked skills", async () => {
      const projSkill = path.join(workspaceRoot, ".rylow", "skills", "blocked-skill");
      await fs.mkdir(projSkill, { recursive: true });
      await fs.writeFile(
        path.join(projSkill, "SKILL.md"),
        "---\nname: blocked-skill\ndescription: Should be blocked\n---\nBody\n",
        "utf8",
      );

      const disabledSkill = path.join(workspaceRoot, ".rylow", "skills", "disabled-skill");
      await fs.mkdir(disabledSkill, { recursive: true });
      await fs.writeFile(
        path.join(disabledSkill, "SKILL.md"),
        "---\nname: disabled-skill\ndescription: Should be disabled\n---\nBody\n",
        "utf8",
      );

      const discovery = await discoverSkills({
        workspaceRoot,
        userHome,
        blockedSkills: ["blocked-skill"],
        disabledSkills: ["disabled-skill"],
      });

      // disabled-skill is completely omitted
      expect(discovery.skills.find((s) => s.name === "disabled-skill")).toBeUndefined();

      // blocked-skill is discovered but marked trust: 'blocked'
      const blocked = discovery.skills.find((s) => s.name === "blocked-skill");
      expect(blocked).toBeDefined();
      expect(blocked?.trust).toBe("blocked");
    });
  });

  describe("Stage 1 Index Injection (buildSkillIndex)", () => {
    it("formats alphabetical index, marks untrusted project skills, and omits blocked skills", () => {
      const skills = [
        {
          name: "zebra-tools",
          description: "Zebra formatting tools",
          source: "builtin" as const,
          trust: "trusted" as const,
          dir: "/builtin/zebra",
          bodyTokens: 100,
          contentHash: "hash1",
        },
        {
          name: "alpha-review",
          description: "Alpha code review playbook",
          source: "project" as const,
          trust: "untrusted" as const,
          dir: "/project/alpha",
          bodyTokens: 200,
          contentHash: "hash2",
        },
        {
          name: "beta-blocked",
          description: "Dangerous tool",
          source: "user" as const,
          trust: "blocked" as const,
          dir: "/user/beta",
          bodyTokens: 50,
          contentHash: "hash3",
        },
      ];

      const res = buildSkillIndex(skills, { maxTokens: 2000 });

      expect(res.skillsIncluded).toBe(2);
      expect(res.truncated).toBe(false);

      // Verify alphabetical order: alpha-review before zebra-tools
      const lines = res.indexText.split("\n");
      expect(lines[0]).toBe("# Available Skills");
      expect(lines[1]).toBe("- alpha-review [needs approval]: Alpha code review playbook");
      expect(lines[2]).toBe("- zebra-tools: Zebra formatting tools");

      // Blocked skill must be omitted
      expect(res.indexText).not.toContain("beta-blocked");
    });

    it("bounds index by maxTokens budget and appends truncation hint", () => {
      const skills = Array.from({ length: 30 }, (_, i) => ({
        name: `skill-${String(i).padStart(2, "0")}`,
        description: `Description for skill number ${i} which provides helpful utilities for development`,
        source: "builtin" as const,
        trust: "trusted" as const,
        dir: `/skills/${i}`,
        bodyTokens: 100,
        contentHash: `hash-${i}`,
      }));

      // Small token limit of 60 tokens (~240 chars)
      const res = buildSkillIndex(skills, { maxTokens: 60 });

      expect(res.truncated).toBe(true);
      expect(res.skillsIncluded).toBeLessThan(30);
      expect(res.indexText).toContain("more skills available via skill_search");
    });
  });
});
