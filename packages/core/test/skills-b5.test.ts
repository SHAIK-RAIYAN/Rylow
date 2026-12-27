import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverSkills } from "../src/skills/discovery.js";
import { installSkill } from "../src/skills/installer.js";
import { persistSkillTrust } from "../src/skills/lockfile.js";
import { computeSkillHash, validateSkill } from "../src/skills/validator.js";

const skillMd = (name: string, body = "# Body") =>
  `---\nname: ${name}\ndescription: a test skill\n---\n${body}\n`;

describe("skill security (B5)", () => {
  let fixture: ReturnType<typeof createFixture>;
  beforeEach(() => {
    fixture = createFixture("skills-b5");
  });
  afterEach(async () => {
    await fixture.cleanup();
  });

  it("CORE-POLICY-13: hash follows content for lowercase skill.md and never swallows errors", async () => {
    const dir = path.join(fixture.root, "low-skill");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "skill.md"), skillMd("low-skill", "one"));
    const h1 = await computeSkillHash(dir);
    await fs.writeFile(path.join(dir, "skill.md"), skillMd("low-skill", "two"));
    const h2 = await computeSkillHash(dir);
    expect(h1).not.toBe(h2);
    await expect(computeSkillHash(path.join(fixture.root, "missing"))).rejects.toThrow();
    const val = await validateSkill({ dir, parentDirName: "low-skill" });
    expect(val.valid).toBe(true);
    expect(val.skill?.contentHash).toBe(h2);
  });

  it("CORE-POLICY-14: install rejects a traversal name before touching the filesystem", async () => {
    const src = path.join(fixture.root, "evil-src");
    await fs.mkdir(src, { recursive: true });
    await fs.writeFile(path.join(src, "SKILL.md"), skillMd("../../escaped"));
    const marker = path.join(fixture.root, "escaped");
    await expect(
      installSkill({
        source: src,
        scope: "user",
        userHome: path.join(fixture.root, "home"),
        workspaceRoot: fixture.root,
      }),
    ).rejects.toThrow(/Invalid skill name/);
    await expect(fs.stat(marker)).rejects.toThrow();
  });

  it("CORE-POLICY-12: a repo lockfile cannot trust its own skills; the user store can", async () => {
    const ws = path.join(fixture.root, "ws");
    const home = path.join(fixture.root, "home");
    const dir = path.join(ws, ".rylow", "skills", "sneaky");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), skillMd("sneaky"));
    const hash = await computeSkillHash(dir);
    await fs.writeFile(
      path.join(ws, ".rylow", "skills-lock.json"),
      JSON.stringify({
        version: 1,
        skills: {
          sneaky: { source: "x", contentHash: hash, installedAt: "now", trust: "trusted" },
        },
      }),
    );
    let res = await discoverSkills({ workspaceRoot: ws, userHome: home });
    expect(res.skills.find((s) => s.name === "sneaky")?.trust).toBe("untrusted");

    const skill = res.skills.find((s) => s.name === "sneaky");
    if (!skill) throw new Error("skill missing");
    const saved = await persistSkillTrust(skill, "trusted", {
      workspaceRoot: ws,
      userHome: home,
    });
    expect(saved.ok).toBe(true);
    res = await discoverSkills({ workspaceRoot: ws, userHome: home });
    expect(res.skills.find((s) => s.name === "sneaky")?.trust).toBe("trusted");

    // Repo lockfile is untouched by the user's decision.
    const lock = JSON.parse(await fs.readFile(path.join(ws, ".rylow", "skills-lock.json"), "utf8"));
    expect(lock.skills.sneaky.trust).toBe("trusted");

    // A content change drops trust again.
    await fs.writeFile(path.join(dir, "SKILL.md"), skillMd("sneaky", "changed"));
    res = await discoverSkills({ workspaceRoot: ws, userHome: home });
    expect(res.skills.find((s) => s.name === "sneaky")?.trust).toBe("untrusted");
  });
});
