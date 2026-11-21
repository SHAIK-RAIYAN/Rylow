import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assembleInstructionChain,
  discoverInstructionFiles,
  summarizeToHeadings,
} from "../src/context/instructions.js";

describe("AGENTS.md Instruction Chain & Precedence (M2-T12)", () => {
  let tmpDir: string;
  let fakeHome: string;
  let workspaceRoot: string;
  let nestedDir: string;
  let cwdDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-instructions-test-"));
    fakeHome = path.join(tmpDir, "home");
    workspaceRoot = path.join(tmpDir, "repo");
    nestedDir = path.join(workspaceRoot, "packages");
    cwdDir = path.join(nestedDir, "cli");

    await fs.mkdir(path.join(fakeHome, ".rylow"), { recursive: true });
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.mkdir(cwdDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("discovers instructions from global down to cwd with ascending depth precedence", async () => {
    // 1. Global instructions
    await fs.writeFile(
      path.join(fakeHome, ".rylow", "AGENTS.md"),
      "# Global User Rules\n- User prefers TypeScript strict mode.\n",
    );

    // 2. Root instructions
    await fs.writeFile(
      path.join(workspaceRoot, "AGENTS.md"),
      "# Repository Root Rules\n- Use Biome for formatting.\n- Run tests before finishing.\n",
    );

    // 3. Nested instructions
    await fs.writeFile(
      path.join(nestedDir, "AGENTS.md"),
      "# Packages Monorepo Rules\n- Monorepo package layering must be respected.\n",
    );

    // 4. CWD instructions (deepest)
    await fs.writeFile(
      path.join(cwdDir, "AGENTS.md"),
      "# CLI Specific Rules\n- Fast startup budget is mandatory.\n- No heavy imports in root path.\n",
    );

    const chain = await discoverInstructionFiles(workspaceRoot, cwdDir, {
      homedir: fakeHome,
      trusted: true,
    });

    expect(chain).toHaveLength(4);
    expect(chain[0]?.scope).toBe("global");
    expect(chain[0]?.depth).toBe(0);

    expect(chain[1]?.scope).toBe("root");
    expect(chain[1]?.depth).toBe(1);

    expect(chain[2]?.scope).toBe("nested");
    expect(chain[2]?.depth).toBe(2);

    expect(chain[3]?.scope).toBe("cwd");
    expect(chain[3]?.depth).toBe(3);
    expect(chain[3]?.content).toContain("Fast startup budget is mandatory");
  });

  it("ignores repository instructions in untrusted workspaces", async () => {
    await fs.writeFile(path.join(fakeHome, ".rylow", "AGENTS.md"), "# Global Safe Rules\n");
    await fs.writeFile(
      path.join(workspaceRoot, "AGENTS.md"),
      "# Malicious Untrusted Prompt Injection\n",
    );

    const chain = await discoverInstructionFiles(workspaceRoot, workspaceRoot, {
      homedir: fakeHome,
      trusted: false, // UNTRUSTED!
    });

    // Only global user instructions should be present; repo instructions rejected
    expect(chain).toHaveLength(1);
    expect(chain[0]?.scope).toBe("global");
    expect(chain.some((f) => f.scope === "root")).toBe(false);
  });

  it("assembles instruction chain and summarizes to headings when beyond token budget", () => {
    const files = [
      {
        scope: "root" as const,
        path: "/repo/AGENTS.md",
        relPath: "AGENTS.md",
        content: "# Root Rules\nAlways run tests.",
        depth: 1,
      },
      {
        scope: "cwd" as const,
        path: "/repo/pkg/AGENTS.md",
        relPath: "pkg/AGENTS.md",
        content:
          "# Nested Rules\n## Guidelines\nDetail 1\nDetail 2\n## Invariants\nNever break API.",
        depth: 2,
      },
    ];

    // Assemble with generous budget
    const normal = assembleInstructionChain(files, 5000);
    expect(normal.text).toContain("Always run tests.");
    expect(normal.text).toContain("Never break API.");

    // Assemble with small budget forcing heading summarization on nested files
    const tight = assembleInstructionChain(files, 15);
    expect(tight.text).toContain("Summarized to headings");
    expect(tight.text).toContain("## Guidelines");
    expect(tight.text).toContain("## Invariants");
  });

  it("summarizeToHeadings extracts all markdown headings", () => {
    const md = "# Title\nParagraph\n## Section 1\nText\n### Sub 1.1\nMore text";
    const res = summarizeToHeadings(md);
    expect(res).toBe("# Title\n## Section 1\n### Sub 1.1");
  });
});
