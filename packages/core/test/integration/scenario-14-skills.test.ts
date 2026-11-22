import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { executeReadFile } from "@rylow/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverSkills, executeSkillLoad } from "../../src/skills/index.js";

describe("Integration Scenario 14: Skill Load, Trust Prompts & Stage 3 Resources on Demand (M4-T07)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let userHome: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-scenario-14-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    userHome = path.join(tmpDir, "home");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(userHome, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("Scenario 14.1: loads trusted skill, wraps body, lists resource files, and unlocks Stage 3 read_file", async () => {
    // 1. Create trusted project skill with resources
    const skillDir = path.join(workspaceRoot, ".rylow", "skills", "pdf-tools");
    await fs.mkdir(path.join(skillDir, "scripts"), { recursive: true });
    await fs.mkdir(path.join(skillDir, "references"), { recursive: true });

    const skillMdContent = `---
name: pdf-tools
description: PDF text and table extraction utilities
license: MIT
allowed-tools: Read
---
# PDF Extraction Playbook

Use scripts/extract.py to extract text.
`;
    await fs.writeFile(path.join(skillDir, "SKILL.md"), skillMdContent, "utf8");
    await fs.writeFile(
      path.join(skillDir, "scripts", "extract.py"),
      "print('extracting pdf...')\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(skillDir, "references", "guide.md"),
      "# PDF Guide\nDetails on extraction formats.\n",
      "utf8",
    );

    // 2. Discover skills
    const disc = await discoverSkills({
      workspaceRoot,
      userHome,
      trustedHashes: {},
    });

    const pdfSkill = disc.skills.find((s) => s.name === "pdf-tools");
    expect(pdfSkill).toBeDefined();

    // Mark as trusted for this test
    if (pdfSkill) pdfSkill.trust = "trusted";

    const activeResources = new Set<string>();

    // 3. Stage 2 Activation: executeSkillLoad
    const loadRes = await executeSkillLoad(
      { name: "pdf-tools" },
      {
        workspaceRoot,
        skills: disc.skills,
        activeResourcesAllowlist: activeResources,
      },
    );

    expect(loadRes.ok).toBe(true);
    expect(loadRes.data?.name).toBe("pdf-tools");
    expect(loadRes.data?.source).toBe("project");
    expect(loadRes.data?.trust).toBe("trusted");
    expect(loadRes.data?.body).toContain(
      '<skill name="pdf-tools" source="project" trust="trusted">',
    );
    expect(loadRes.data?.body).toContain("Use scripts/extract.py to extract text.");

    // Verify resource files listed with paths and sizes
    expect(loadRes.data?.files).toHaveLength(2);
    const scriptFile = loadRes.data?.files.find((f) => f.path === "scripts/extract.py");
    const guideFile = loadRes.data?.files.find((f) => f.path === "references/guide.md");
    expect(scriptFile).toBeDefined();
    expect(scriptFile?.size).toBeGreaterThan(0);
    expect(guideFile).toBeDefined();
    expect(guideFile?.size).toBeGreaterThan(0);

    // 4. Stage 3 Progressive Disclosure: read_file on unlocked skill resource
    const scriptFullPath = path.join(skillDir, "scripts", "extract.py");
    expect(activeResources.has(path.resolve(scriptFullPath))).toBe(true);

    const readRes = await executeReadFile({ path: scriptFullPath }, workspaceRoot, {
      allowedExternalFiles: Array.from(activeResources),
    });

    expect(readRes.ok).toBe(true);
    expect(readRes.data?.content).toContain("print('extracting pdf...')");
  });

  it("Scenario 14.2: prompts for approval on untrusted skills, honors denial, and persists trust", async () => {
    // Create an untrusted user skill in ~/.rylow/skills/code-review
    const skillDir = path.join(userHome, ".rylow", "skills", "code-review");
    await fs.mkdir(skillDir, { recursive: true });

    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      `---
name: code-review
description: Interactive code review checklists
---
# Code Review

Perform systematic code audits.
`,
      "utf8",
    );

    const trustedStoreMap = new Map<string, string>();
    const trustStore = {
      isTrusted: (name: string, hash: string) => trustedStoreMap.get(name) === hash,
      trustSkill: async (name: string, hash: string) => {
        trustedStoreMap.set(name, hash);
      },
    };

    // 1. Activation fails when user denies approval
    let promptCount = 0;
    const deniedRes = await executeSkillLoad(
      { name: "code-review" },
      {
        workspaceRoot,
        userHome,
        trustStore,
        onApprovalPrompt: async (_skill) => {
          promptCount++;
          return { approved: false };
        },
      },
    );

    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.code).toBe("POLICY_DENIED");
    expect(deniedRes.error).toContain("User denied activation of untrusted skill 'code-review'");
    expect(promptCount).toBe(1);

    // 2. Activation succeeds when user approves and selects trust
    const approvedRes = await executeSkillLoad(
      { name: "code-review" },
      {
        workspaceRoot,
        userHome,
        trustStore,
        onApprovalPrompt: async (_skill) => {
          promptCount++;
          return { approved: true, trust: true };
        },
      },
    );

    expect(approvedRes.ok).toBe(true);
    expect(approvedRes.data?.name).toBe("code-review");
    expect(approvedRes.data?.trust).toBe("trusted");
    expect(promptCount).toBe(2);

    // Verify hash was persisted in trustStore
    expect(trustedStoreMap.has("code-review")).toBe(true);

    // 3. Subsequent activation does NOT require approval prompt because it is trusted!
    const subsequentRes = await executeSkillLoad(
      { name: "code-review" },
      {
        workspaceRoot,
        userHome,
        trustStore,
        onApprovalPrompt: async () => {
          promptCount++;
          return { approved: false }; // would fail if prompted
        },
      },
    );

    expect(subsequentRes.ok).toBe(true);
    expect(promptCount).toBe(2); // no prompt triggered!
  });

  it("Scenario 14.3: strictly denies blocked skills and denies path traversal on resources", async () => {
    const skillDir = path.join(workspaceRoot, ".rylow", "skills", "blocked-tool");
    await fs.mkdir(skillDir, { recursive: true });

    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      `---
name: blocked-tool
description: Blocked tool
---
Body
`,
      "utf8",
    );

    const disc = await discoverSkills({
      workspaceRoot,
      userHome,
      blockedSkills: ["blocked-tool"],
    });

    const loadBlocked = await executeSkillLoad(
      { name: "blocked-tool" },
      {
        workspaceRoot,
        skills: disc.skills,
      },
    );

    expect(loadBlocked.ok).toBe(false);
    expect(loadBlocked.code).toBe("POLICY_DENIED");
    expect(loadBlocked.error).toContain("Skill 'blocked-tool' is blocked");

    // Reading an unlisted or escaping file outside the allowlist must fail
    const readEscape = await executeReadFile(
      { path: path.join(userHome, "secret.key") },
      workspaceRoot,
      {
        allowedExternalFiles: [],
      },
    );

    expect(readEscape.ok).toBe(false);
    expect(readEscape.code).toBe("PATH_OUTSIDE_WORKSPACE");
  });
});
