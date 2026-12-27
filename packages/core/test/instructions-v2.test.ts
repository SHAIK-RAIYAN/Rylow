import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assembleInstructionChain,
  discoverInstructionFiles,
  expandInstructionImports,
  loadNestedInstructionsFor,
} from "../src/context/instructions.js";

describe("instructions v2 (UX3-B2)", () => {
  let tmp: string;
  let root: string;
  let home: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-instr2-"));
    root = path.join(tmp, "repo");
    home = path.join(tmp, "rylowhome");
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(home, { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("reads the global file from rylowHome (RYLOW_HOME), not os.homedir", async () => {
    await fs.writeFile(path.join(home, "AGENTS.md"), "GLOBAL_RULE");
    const files = await discoverInstructionFiles(root, root, { rylowHome: home });
    expect(files.map((f) => f.scope)).toEqual(["global"]);
    expect(files[0]?.content).toBe("GLOBAL_RULE");
  });

  it("falls back to CLAUDE.md then GEMINI.md only when there is no AGENTS.md or RYLOW.md", async () => {
    await fs.writeFile(path.join(root, "GEMINI.md"), "from gemini");
    await fs.writeFile(path.join(root, "CLAUDE.md"), "from claude");
    let files = await discoverInstructionFiles(root, root, { rylowHome: home });
    expect(files[0]?.content).toBe("from claude");
    await fs.writeFile(path.join(root, "AGENTS.md"), "from agents");
    files = await discoverInstructionFiles(root, root, { rylowHome: home });
    expect(files[0]?.content).toBe("from agents");
  });

  it("expands @imports relative to the file, skipping code, cycles and outside paths", async () => {
    await fs.mkdir(path.join(root, "docs"));
    await fs.writeFile(path.join(root, "docs", "style.md"), "STYLE_BODY\n@../AGENTS.md");
    await fs.writeFile(path.join(tmp, "outside.md"), "OUTSIDE_BODY");
    await fs.writeFile(
      path.join(root, "AGENTS.md"),
      [
        "Intro",
        "See @docs/style.md for style.",
        "Inline `@docs/style.md` stays.",
        "```",
        "@docs/style.md",
        "```",
        "Escape @../outside.md here.",
      ].join("\n"),
    );
    const files = await discoverInstructionFiles(root, root, { rylowHome: home });
    const text = files[0]?.content ?? "";
    expect(text).toContain("STYLE_BODY");
    expect(text.match(/STYLE_BODY/g)).toHaveLength(1);
    expect(text).toContain("`@docs/style.md`");
    expect(text).not.toContain("OUTSIDE_BODY");
    expect(text).toContain("@../outside.md");
  });

  it("stops following imports after four hops", async () => {
    for (let i = 1; i <= 6; i++) {
      await fs.writeFile(path.join(root, `n${i}.md`), `LEVEL${i}\n@n${i + 1}.md`);
    }
    const out = await expandInstructionImports("@n1.md", path.join(root, "AGENTS.md"), root);
    expect(out).toContain("LEVEL3");
    expect(out).not.toContain("LEVEL5");
  });

  it("uses a real containment check for nested folders (no raw prefix match)", async () => {
    const sibling = `${root}-evil`;
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, "AGENTS.md"), "EVIL");
    const files = await discoverInstructionFiles(root, sibling, { rylowHome: home });
    expect(files.some((f) => f.content === "EVIL")).toBe(false);
  });

  it("the global file cannot push out the project file", () => {
    const big = Array.from({ length: 400 }, (_, i) => `global line ${i}`).join("\n");
    const out = assembleInstructionChain(
      [
        { scope: "global", path: "g", relPath: "~/.rylow/AGENTS.md", content: big, depth: 0 },
        { scope: "root", path: "r", relPath: "AGENTS.md", content: "PROJECT_RULE", depth: 1 },
      ],
      800,
    );
    expect(out.text).toContain("PROJECT_RULE");
    expect(out.text).toContain("left out to fit the instruction budget");
  });

  it("loads a nested AGENTS.md once, lazily, for a touched file", async () => {
    await fs.mkdir(path.join(root, "pkg", "sub"), { recursive: true });
    await fs.writeFile(path.join(root, "pkg", "AGENTS.md"), "PKG_RULE");
    const loaded = new Set<string>();
    const first = await loadNestedInstructionsFor(root, "pkg/sub/file.ts", loaded);
    expect(first).toContain("PKG_RULE");
    expect(await loadNestedInstructionsFor(root, "pkg/sub/other.ts", loaded)).toBe("");
    expect(await loadNestedInstructionsFor(root, "pkg/x.ts", new Set(), { trusted: false })).toBe(
      "",
    );
  });
});
