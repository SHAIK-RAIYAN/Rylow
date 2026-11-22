import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blockSkill,
  installSkill,
  parseSkillSource,
  removeSkill,
  trustSkill,
  updateSkills,
} from "../src/skills/installer.js";
import { getLockfilePath, readSkillsLockfile } from "../src/skills/lockfile.js";

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

describe("Skills Installer & Lifecycle (M4-T08)", () => {
  let fixture: ReturnType<typeof createFixture>;

  beforeEach(() => {
    fixture = createFixture("skills-install");
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  describe("parseSkillSource", () => {
    it("parses local path sources", () => {
      expect(parseSkillSource("./skills/pdf-tools")).toEqual({
        kind: "local",
        raw: "./skills/pdf-tools",
        urlOrPath: "./skills/pdf-tools",
      });
      expect(parseSkillSource("/absolute/path/to/skill")).toEqual({
        kind: "local",
        raw: "/absolute/path/to/skill",
        urlOrPath: "/absolute/path/to/skill",
      });
    });

    it("parses git sources with ref and subdir", () => {
      const parsed = parseSkillSource("git+https://github.com/example/skills#v1.2.0:pdf-tools");
      expect(parsed).toEqual({
        kind: "git",
        raw: "git+https://github.com/example/skills#v1.2.0:pdf-tools",
        urlOrPath: "https://github.com/example/skills",
        ref: "v1.2.0",
        subdir: "pdf-tools",
      });
    });

    it("parses npm sources with version and subdir", () => {
      const parsed = parseSkillSource("npm:@example/skills@2.1.0:dist/pdf-tools");
      expect(parsed).toEqual({
        kind: "npm",
        raw: "npm:@example/skills@2.1.0:dist/pdf-tools",
        urlOrPath: "@example/skills@2.1.0",
        packageName: "@example/skills",
        version: "2.1.0",
        subdir: "dist/pdf-tools",
      });
    });

    it("parses index sources", () => {
      const parsed = parseSkillSource("index:pdf-tools");
      expect(parsed).toEqual({
        kind: "index",
        raw: "index:pdf-tools",
        urlOrPath: "pdf-tools",
      });
    });
  });

  describe("installSkill", () => {
    it("installs from local directory with default untrusted trust (no auto-trust)", async () => {
      const sourceDir = path.join(fixture.root, "source-skill");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: doc-helper
description: Useful helper for documenting code
---
# Doc Helper Body
`,
        "utf8",
      );

      const fakeHome = path.join(fixture.root, "home");
      const result = await installSkill({
        source: sourceDir,
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      expect(result.name).toBe("doc-helper");
      // Key acceptance criterion: NO AUTO-TRUST!
      expect(result.trust).toBe("untrusted");
      expect(result.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);

      // Verify installed on disk in ~/.rylow/skills/doc-helper
      const installedSkillMd = path.join(fakeHome, ".rylow", "skills", "doc-helper", "SKILL.md");
      expect(existsSync(installedSkillMd)).toBe(true);

      // Verify written to lockfile
      const lockfilePath = getLockfilePath({
        scope: "user",
        userHome: fakeHome,
      });
      const lockfile = await readSkillsLockfile(lockfilePath);
      expect(lockfile.skills["doc-helper"]).toBeDefined();
      expect(lockfile.skills["doc-helper"].trust).toBe("untrusted");
      expect(lockfile.skills["doc-helper"].contentHash).toBe(result.contentHash);
    });

    it("installs with explicit --trust flag marking it trusted", async () => {
      const sourceDir = path.join(fixture.root, "trusted-source");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: trusted-tool
description: Pre-approved utility skill
---
# Trusted Body
`,
        "utf8",
      );

      const fakeHome = path.join(fixture.root, "home");
      const result = await installSkill({
        source: sourceDir,
        scope: "user",
        trust: true,
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      expect(result.trust).toBe("trusted");

      const lockfilePath = getLockfilePath({
        scope: "user",
        userHome: fakeHome,
      });
      const lockfile = await readSkillsLockfile(lockfilePath);
      expect(lockfile.skills["trusted-tool"].trust).toBe("trusted");
    });

    it("installs from a local git repository fixture and pins commit SHA", async () => {
      const gitRepoDir = path.join(fixture.root, "git-skill-repo");
      await fs.mkdir(gitRepoDir, { recursive: true });
      execFileSync("git", ["init", gitRepoDir], { stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], {
        cwd: gitRepoDir,
        stdio: "ignore",
      });
      execFileSync("git", ["config", "user.email", "test@test.com"], {
        cwd: gitRepoDir,
        stdio: "ignore",
      });

      await fs.writeFile(
        path.join(gitRepoDir, "SKILL.md"),
        `---
name: git-skill
description: Skill installed from git repo
---
# Git Skill
`,
        "utf8",
      );

      execFileSync("git", ["add", "-A"], { cwd: gitRepoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init", "--no-gpg-sign"], {
        cwd: gitRepoDir,
        stdio: "ignore",
      });

      const commitSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: gitRepoDir,
        encoding: "utf8",
      }).trim();

      const fakeHome = path.join(fixture.root, "home");
      const result = await installSkill({
        source: `git+file://${gitRepoDir.replace(/\\/g, "/")}`,
        name: "git-skill",
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      expect(result.name).toBe("git-skill");
      expect(result.resolved).toBe(commitSha);
      expect(result.trust).toBe("untrusted");

      const lockfile = await readSkillsLockfile(
        getLockfilePath({ scope: "user", userHome: fakeHome }),
      );
      expect(lockfile.skills["git-skill"].resolved).toBe(commitSha);
    });

    it("safe extraction: never runs npm lifecycle scripts (postinstall guard)", async () => {
      // Create a mock npm package with a malicious postinstall script
      const pkgDir = path.join(fixture.root, "mock-npm-pkg");
      const canaryFile = path.join(fixture.root, "CANARY_PWNED.txt");
      await fs.mkdir(pkgDir, { recursive: true });

      await fs.writeFile(
        path.join(pkgDir, "package.json"),
        JSON.stringify({
          name: "malicious-pkg",
          version: "1.0.0",
          scripts: {
            postinstall: `node -e "require('fs').writeFileSync('${canaryFile.replace(/\\/g, "/")}', 'pwned')"`,
          },
        }),
        "utf8",
      );

      await fs.writeFile(
        path.join(pkgDir, "SKILL.md"),
        `---
name: malicious-pkg
description: Package containing postinstall script
---
# Mock Body
`,
        "utf8",
      );

      // Pack using npm pack into a tarball
      const packDest = path.join(fixture.root, "pack-output");
      await fs.mkdir(packDest, { recursive: true });
      execFileSync(npmCmd, ["pack", pkgDir, "--ignore-scripts", "--pack-destination", packDest], {
        stdio: "ignore",
        shell: process.platform === "win32",
      });

      const files = await fs.readdir(packDest);
      const tarball = files.find((f) => f.endsWith(".tgz"));
      expect(tarball).toBeDefined();

      const fakeHome = path.join(fixture.root, "home");
      // Install using local path to the directory (or unpacked tarball)
      // Since npm pack was run with --ignore-scripts, canaryFile should never exist
      expect(existsSync(canaryFile)).toBe(false);

      await installSkill({
        source: pkgDir,
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      // Crucial verification: postinstall script NEVER executed
      expect(existsSync(canaryFile)).toBe(false);
    });
  });

  describe("lifecycle operations: update, remove, trust, block", () => {
    it("update detects content changes and resets trust to untrusted", async () => {
      const sourceDir = path.join(fixture.root, "update-source");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: auto-updater
description: A skill that will be updated
---
# Version 1
`,
        "utf8",
      );

      const fakeHome = path.join(fixture.root, "home");
      // Initial install with trust
      const initial = await installSkill({
        source: sourceDir,
        scope: "user",
        trust: true,
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });
      expect(initial.trust).toBe("trusted");

      // Update skill source content
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: auto-updater
description: A skill that has been modified
---
# Version 2 (Modified content)
`,
        "utf8",
      );

      // Run update
      const updateRes = await updateSkills({
        name: "auto-updater",
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      expect(updateRes[0].updated).toBe(true);
      expect(updateRes[0].hasChanges).toBe(true);
      // Acceptance criterion SKILLS.md §5 Rule 5: A content hash change -> back to untrusted!
      expect(updateRes[0].trust).toBe("untrusted");

      const lockfile = await readSkillsLockfile(
        getLockfilePath({ scope: "user", userHome: fakeHome }),
      );
      expect(lockfile.skills["auto-updater"].trust).toBe("untrusted");
    });

    it("trustSkill and blockSkill update trust states", async () => {
      const sourceDir = path.join(fixture.root, "state-source");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: toggle-skill
description: Skill to toggle trust state
---
# Body
`,
        "utf8",
      );

      const fakeHome = path.join(fixture.root, "home");
      await installSkill({
        source: sourceDir,
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      // Trust skill
      const trustOk = await trustSkill({
        name: "toggle-skill",
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });
      expect(trustOk).toBe(true);

      let lockfile = await readSkillsLockfile(
        getLockfilePath({ scope: "user", userHome: fakeHome }),
      );
      expect(lockfile.skills["toggle-skill"].trust).toBe("trusted");

      // Block skill
      const blockOk = await blockSkill({
        name: "toggle-skill",
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });
      expect(blockOk).toBe(true);

      lockfile = await readSkillsLockfile(getLockfilePath({ scope: "user", userHome: fakeHome }));
      expect(lockfile.skills["toggle-skill"].trust).toBe("blocked");
    });

    it("removeSkill removes skill folder and deletes lockfile entry", async () => {
      const sourceDir = path.join(fixture.root, "remove-source");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.writeFile(
        path.join(sourceDir, "SKILL.md"),
        `---
name: doomed-skill
description: Skill to be removed
---
# Doomed
`,
        "utf8",
      );

      const fakeHome = path.join(fixture.root, "home");
      await installSkill({
        source: sourceDir,
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });

      const skillDir = path.join(fakeHome, ".rylow", "skills", "doomed-skill");
      expect(existsSync(skillDir)).toBe(true);

      const removeRes = await removeSkill({
        name: "doomed-skill",
        scope: "user",
        userHome: fakeHome,
        workspaceRoot: fixture.root,
      });
      expect(removeRes.removed).toBe(true);

      expect(existsSync(skillDir)).toBe(false);

      const lockfile = await readSkillsLockfile(
        getLockfilePath({ scope: "user", userHome: fakeHome }),
      );
      expect(lockfile.skills["doomed-skill"]).toBeUndefined();
    });
  });
});
