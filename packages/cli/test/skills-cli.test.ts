import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

describe("CLI rylow skills commands (M4-T08)", () => {
  let fixture: ReturnType<typeof createFixture>;

  beforeEach(() => {
    fixture = createFixture("skills-cli");
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  function createTestIO(cwd: string) {
    let out = "";
    let err = "";
    return {
      cwd: () => cwd,
      stdout: {
        write: (chunk: string | Uint8Array) => {
          out += chunk.toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      stderr: {
        write: (chunk: string | Uint8Array) => {
          err += chunk.toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      env: {
        ...process.env,
        USERPROFILE: cwd,
        HOME: cwd,
      },
      getStdout: () => out,
      getStderr: () => err,
    };
  }

  it("rylow skills list outputs empty list initially", async () => {
    const io = createTestIO(fixture.root);
    const code = await runCli(["skills", "list"], io);
    expect(code).toBe(0);
    expect(io.getStdout()).toContain("No skills found.");
  });

  it("rylow skills install from local path, trust, block, validate, remove", async () => {
    // 1. Create source skill
    const sourceSkillDir = path.join(fixture.root, "my-cli-skill");
    await fs.mkdir(sourceSkillDir, { recursive: true });
    await fs.writeFile(
      path.join(sourceSkillDir, "SKILL.md"),
      `---
name: my-cli-skill
description: Useful utility for testing the CLI
---
# CLI Skill Content
`,
      "utf8",
    );

    const io = createTestIO(fixture.root);

    // 2. Install
    const installCode = await runCli(["skills", "install", sourceSkillDir, "--json"], io);
    expect(installCode).toBe(0);
    const installJson = JSON.parse(io.getStdout());
    expect(installJson.name).toBe("my-cli-skill");
    expect(installJson.trust).toBe("untrusted");

    // 3. List
    const ioList = createTestIO(fixture.root);
    const listCode = await runCli(["skills", "list"], ioList);
    expect(listCode).toBe(0);
    expect(ioList.getStdout()).toContain("my-cli-skill");
    expect(ioList.getStdout()).toContain("[untrusted]");

    // 4. Trust
    const ioTrust = createTestIO(fixture.root);
    const trustCode = await runCli(["skills", "trust", "my-cli-skill"], ioTrust);
    expect(trustCode).toBe(0);
    expect(ioTrust.getStdout()).toContain("Skill 'my-cli-skill' is now trusted.");

    // 5. Block
    const ioBlock = createTestIO(fixture.root);
    const blockCode = await runCli(["skills", "block", "my-cli-skill"], ioBlock);
    expect(blockCode).toBe(0);
    expect(ioBlock.getStdout()).toContain("Skill 'my-cli-skill' is now blocked.");

    // 6. Validate
    const ioVal = createTestIO(fixture.root);
    const valCode = await runCli(["skills", "validate", sourceSkillDir], ioVal);
    expect(valCode).toBe(0);
    expect(ioVal.getStdout()).toContain("is valid.");

    // 7. Remove
    const ioRemove = createTestIO(fixture.root);
    const removeCode = await runCli(["skills", "remove", "my-cli-skill"], ioRemove);
    expect(removeCode).toBe(0);
    expect(ioRemove.getStdout()).toContain("Removed skill 'my-cli-skill'.");
  });
});
