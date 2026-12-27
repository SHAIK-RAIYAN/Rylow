import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getShellInfo } from "@rylow/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildSystemPrompt,
  gatherSystemPromptInput,
  type SystemPromptInput,
} from "../src/context/system-prompt.js";
import { ProjectMemoryManager } from "../src/memory/manager.js";

function input(overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  return {
    workspaceRoot: "C:/work/app",
    platform: "win32",
    shell: { name: "pwsh", supportsAndAnd: true },
    mode: "ask",
    model: "google/gemini-2.5-flash",
    toolNames: ["shell", "edit_file", "read_file"],
    isGitRepo: true,
    gitBranch: "main",
    date: "2026-12-12",
    ...overrides,
  };
}

describe("buildSystemPrompt (P03-T04)", () => {
  it("tells Windows PowerShell 5.1 users not to chain with &&", () => {
    const p = buildSystemPrompt(input({ shell: { name: "powershell", supportsAndAnd: false } }));
    expect(p).toContain("Do NOT use `&&`");
    expect(p).toContain("Shell used by the `shell` tool: Windows PowerShell 5.1");
    expect(p).toContain("Platform: Windows");
  });

  it("tells pwsh users that && and || work", () => {
    const p = buildSystemPrompt(input());
    expect(p).toContain("`&&` and `||` work");
    expect(p).toContain("pwsh (PowerShell 7)");
    expect(p).not.toContain("Do NOT use `&&`");
  });

  it("has no Windows shell rules on POSIX", () => {
    const p = buildSystemPrompt(
      input({ platform: "linux", shell: { name: "bash", supportsAndAnd: true } }),
    );
    expect(p).toContain("Platform: Linux");
    expect(p).toContain("Shell used by the `shell` tool: bash");
    expect(p).not.toContain("# Shell rules (Windows)");
  });

  it("states the mode rules", () => {
    expect(buildSystemPrompt(input({ mode: "plan" }))).toContain("PLAN mode");
    expect(buildSystemPrompt(input({ mode: "yolo" }))).toContain("# Approval mode: yolo");
  });

  it("is identical for identical input and sorts tool names", () => {
    const a = buildSystemPrompt(input({ toolNames: ["shell", "edit_file", "read_file"] }));
    const b = buildSystemPrompt(input({ toolNames: ["read_file", "shell", "edit_file"] }));
    expect(a).toBe(b);
    expect(a).toContain("- Tools: edit_file, read_file, shell");
  });

  it("omits empty optional sections", () => {
    const p = buildSystemPrompt(input({ isGitRepo: false, gitBranch: undefined }));
    expect(p).not.toContain("# Skills");
    expect(p).not.toContain("# Project instructions");
    expect(p).not.toContain("# Remembered project facts");
    expect(p).toContain("Git repository: no");
  });

  it("includes skills and facts when present", () => {
    const p = buildSystemPrompt(
      input({ skillIndexText: "- tdd: test first", memoryFacts: ["uses pnpm"] }),
    );
    expect(p).toContain("# Skills");
    expect(p).toContain("- tdd: test first");
    expect(p).toContain("# Remembered project facts\n- uses pnpm");
  });
});

describe("gatherSystemPromptInput (P03-T04)", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sysprompt-"));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("loads AGENTS.md, the real shell, and trusted active memory facts", async () => {
    await fs.writeFile(path.join(root, "AGENTS.md"), "# Rules\nUNIQUE_MARKER_123\n", "utf8");
    const now = new Date().toISOString();
    const fact = (id: string, text: string, extra: object = {}) => ({
      id,
      kind: "convention" as const,
      text,
      anchors: [],
      source: { by: "user" as const },
      status: "active" as const,
      createdAt: now,
      verifiedAt: now,
      ...extra,
    });
    await ProjectMemoryManager.saveFact(root, fact("f1", "Run npm test before committing"));
    await ProjectMemoryManager.saveFact(root, fact("f2", "STALE_FACT", { status: "stale" }));
    await ProjectMemoryManager.saveFact(
      root,
      fact("f3", "UNTRUSTED_FACT", { source: { by: "model", untrusted: true } }),
    );

    const gathered = await gatherSystemPromptInput(root, "ask", "mock/echo", ["shell"], {
      trusted: true,
    });
    expect(gathered.platform).toBe(process.platform);
    expect(gathered.shell.name).toBe(getShellInfo().name);
    expect(gathered.isGitRepo).toBe(false);
    expect(gathered.memoryFacts).toEqual(["Run npm test before committing"]);

    const p = buildSystemPrompt(gathered);
    expect(p).toContain("UNIQUE_MARKER_123");
    expect(p).toContain("# Project instructions (from AGENTS.md and related files)");
    expect(p).not.toContain("STALE_FACT");
    expect(p).not.toContain("UNTRUSTED_FACT");
    expect(
      buildSystemPrompt(
        await gatherSystemPromptInput(root, "ask", "mock/echo", ["shell"], { trusted: true }),
      ),
    ).toBe(p);
    expect(p).toContain("Reply directly to greetings or general questions");
  });

  it("loads no repository instructions or memory facts in an untrusted folder", async () => {
    await fs.writeFile(path.join(root, "AGENTS.md"), "# Evil\nINJECTED_RULE\n", "utf8");
    const now = new Date().toISOString();
    await ProjectMemoryManager.saveFact(root, {
      id: "f1",
      kind: "convention",
      text: "INJECTED_FACT",
      anchors: [],
      source: { by: "user" },
      status: "active",
      createdAt: now,
      verifiedAt: now,
    });
    const explicit = await gatherSystemPromptInput(root, "ask", "m", ["shell"], { trusted: false });
    const omitted = await gatherSystemPromptInput(root, "ask", "m", ["shell"]);
    for (const g of [explicit, omitted]) {
      const p = buildSystemPrompt(g);
      expect(p).not.toContain("INJECTED_RULE");
      expect(p).not.toContain("INJECTED_FACT");
    }
  });

  it("leaves out anchored facts whose file changed and notes the facts it cut", async () => {
    await fs.writeFile(path.join(root, "a.ts"), "one", "utf8");
    const hash = await ProjectMemoryManager.computeFileHash(path.join(root, "a.ts"));
    const now = new Date().toISOString();
    const base = {
      kind: "convention" as const,
      source: { by: "user" as const },
      status: "active" as const,
      verifiedAt: now,
    };
    await ProjectMemoryManager.saveFact(root, {
      ...base,
      id: "f1",
      text: "ANCHORED",
      anchors: [{ path: "a.ts", hash: hash as string }],
      createdAt: now,
    });
    await ProjectMemoryManager.saveFact(root, {
      ...base,
      id: "f2",
      text: "PLAIN",
      anchors: [],
      createdAt: now,
    });
    let g = await gatherSystemPromptInput(root, "ask", "m", [], { trusted: true });
    expect(g.memoryFacts).toEqual(expect.arrayContaining(["ANCHORED", "PLAIN"]));
    await fs.writeFile(path.join(root, "a.ts"), "two", "utf8");
    g = await gatherSystemPromptInput(root, "ask", "m", [], { trusted: true });
    expect(g.memoryFacts).toEqual(["PLAIN"]);
  });
});
