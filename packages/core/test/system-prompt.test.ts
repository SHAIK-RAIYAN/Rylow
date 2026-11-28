import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSystemPrompt, gatherSystemPromptInput } from "../src/context/system-prompt.js";

describe("System Prompt Construction & Gathering (P03-T04)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sysprompt-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("warns against && chaining on Windows PowerShell 5.1", () => {
    const prompt = buildSystemPrompt({
      workspaceRoot: "C:\\repo",
      platform: "win32",
      shell: { name: "powershell", supportsAndAnd: false },
      mode: "ask",
      model: "google/gemini-2.5-flash",
      toolNames: ["read_file", "shell"],
      isGitRepo: false,
      date: "2026-11-29",
    });

    expect(prompt).toContain("Windows PowerShell 5.1");
    expect(prompt).toContain("Do NOT use `&&`");
  });

  it("documents pwsh && and || support on Windows PowerShell 7", () => {
    const prompt = buildSystemPrompt({
      workspaceRoot: "C:\\repo",
      platform: "win32",
      shell: { name: "pwsh", supportsAndAnd: true },
      mode: "auto-edit",
      model: "openai/gpt-5.3-codex",
      toolNames: ["shell", "read_file"],
      isGitRepo: true,
      gitBranch: "main",
      date: "2026-11-29",
    });

    expect(prompt).toContain("pwsh (PowerShell 7)");
    expect(prompt).toContain("`&&` and `||` work");
    expect(prompt).toContain('yes, branch "main"');
  });

  it("includes AGENTS.md instructions when gathered from workspace", async () => {
    await fs.writeFile(
      path.join(tmpDir, "AGENTS.md"),
      "# Rules\n- Always include UNIQUE_MARKER_123\n",
      "utf8",
    );

    const input = await gatherSystemPromptInput(tmpDir, "ask", "google/gemini-2.5-flash", [
      "shell",
      "read_file",
    ]);
    const prompt = buildSystemPrompt(input);
    expect(prompt).toContain("# Project instructions (from AGENTS.md and related files)");
    expect(prompt).toContain("UNIQUE_MARKER_123");
  });

  it("includes PLAN mode rules when mode is plan", () => {
    const prompt = buildSystemPrompt({
      workspaceRoot: "/repo",
      platform: "linux",
      shell: { name: "bash", supportsAndAnd: true },
      mode: "plan",
      model: "anthropic/claude-sonnet-5-5",
      toolNames: ["read_file"],
      isGitRepo: false,
      date: "2026-11-29",
    });

    expect(prompt).toContain("You are in PLAN mode");
  });

  it("produces byte-identical prompts for identical inputs (cache stability)", () => {
    const baseInput = {
      workspaceRoot: "/repo",
      platform: "linux" as const,
      shell: { name: "bash", supportsAndAnd: true },
      mode: "ask" as const,
      model: "openai/gpt-5.3-codex",
      toolNames: ["write_file", "read_file", "edit_file"],
      isGitRepo: true,
      gitBranch: "main",
      date: "2026-11-29",
    };

    const a = buildSystemPrompt(baseInput);
    const b = buildSystemPrompt({
      ...baseInput,
      toolNames: ["read_file", "edit_file", "write_file"],
    });
    expect(a).toBe(b);
  });

  it("omits # Skills header when no skills exist", () => {
    const prompt = buildSystemPrompt({
      workspaceRoot: "/repo",
      platform: "darwin",
      shell: { name: "zsh", supportsAndAnd: true },
      mode: "ask",
      model: "openai/gpt-5.3-codex",
      toolNames: ["read_file"],
      isGitRepo: false,
      date: "2026-11-29",
    });

    expect(prompt).not.toContain("# Skills");
    expect(prompt).not.toContain("# Remembered project facts");
    expect(prompt).not.toContain("# Project instructions");
  });
});
