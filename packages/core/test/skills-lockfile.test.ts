import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getLockfilePath,
  getSkillsDirectory,
  readSkillsLockfile,
  removeLockfileEntry,
  setLockfileTrust,
  updateLockfileEntry,
  writeSkillsLockfile,
} from "../src/skills/lockfile.js";

describe("Skills Lockfile (M4-T08)", () => {
  let fixture: ReturnType<typeof createFixture>;

  beforeEach(() => {
    fixture = createFixture("skills-lockfile");
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("determines correct paths for user and project scopes", () => {
    const userLock = getLockfilePath({
      scope: "user",
      userHome: fixture.root,
    });
    expect(userLock).toBe(path.join(fixture.root, ".rylow", "skills", "skills-lock.json"));

    const projectLock = getLockfilePath({
      scope: "project",
      workspaceRoot: fixture.root,
    });
    expect(projectLock).toBe(path.join(fixture.root, ".rylow", "skills-lock.json"));

    const userSkillsDir = getSkillsDirectory({
      scope: "user",
      userHome: fixture.root,
    });
    expect(userSkillsDir).toBe(path.join(fixture.root, ".rylow", "skills"));

    const projectSkillsDir = getSkillsDirectory({
      scope: "project",
      workspaceRoot: fixture.root,
    });
    expect(projectSkillsDir).toBe(path.join(fixture.root, ".rylow", "skills"));
  });

  it("reads empty lockfile when file does not exist", async () => {
    const lockfilePath = path.join(fixture.root, "non-existent.json");
    const lockfile = await readSkillsLockfile(lockfilePath);
    expect(lockfile).toEqual({ version: 1, skills: {} });
  });

  it("writes and reads back skills lockfile", async () => {
    const lockfilePath = path.join(fixture.root, "skills-lock.json");
    await writeSkillsLockfile(lockfilePath, {
      version: 1,
      skills: {
        "pdf-tools": {
          source: "./local/pdf",
          contentHash: "sha256:abc123",
          installedAt: "2026-11-22T10:00:00Z",
          trust: "untrusted",
        },
      },
    });

    const read = await readSkillsLockfile(lockfilePath);
    expect(read.skills["pdf-tools"]).toBeDefined();
    expect(read.skills["pdf-tools"].trust).toBe("untrusted");
    expect(read.skills["pdf-tools"].contentHash).toBe("sha256:abc123");
  });

  it("updates, removes, and changes trust status in lockfile", async () => {
    const lockfilePath = path.join(fixture.root, "skills-lock.json");

    await updateLockfileEntry(lockfilePath, "test-skill", {
      source: "git+https://example.com/repo.git",
      resolved: "commit-sha-456",
      contentHash: "sha256:def456",
      installedAt: "2026-11-22T10:00:00Z",
      trust: "untrusted",
    });

    let read = await readSkillsLockfile(lockfilePath);
    expect(read.skills["test-skill"].resolved).toBe("commit-sha-456");
    expect(read.skills["test-skill"].trust).toBe("untrusted");

    // Change trust
    const trustRes = await setLockfileTrust(lockfilePath, "test-skill", "trusted");
    expect(trustRes).toBe(true);

    read = await readSkillsLockfile(lockfilePath);
    expect(read.skills["test-skill"].trust).toBe("trusted");

    // Remove entry
    const removeRes = await removeLockfileEntry(lockfilePath, "test-skill");
    expect(removeRes).toBe(true);

    read = await readSkillsLockfile(lockfilePath);
    expect(read.skills["test-skill"]).toBeUndefined();
  });
});
