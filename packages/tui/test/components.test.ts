import {
  assistantMessageComponent,
  composerComponent,
  createComposerState,
  diffViewComponent,
  getTheme,
  type RenderCtx,
  reasoningBlockComponent,
  statusLineComponent,
  toolCardComponent,
  userMessageComponent,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";

function makeCtx(width = 80, unicode: "full" | "ascii" = "full"): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 24,
      unicode,
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
    },
  };
}

function lineToString(line: { text: string }[]): string {
  return line.map((s) => s.text).join("");
}

function linesToString(lines: { text: string }[][]): string {
  return lines.map(lineToString).join("\n");
}

describe("TUI Core Components (M1-T17)", () => {
  describe("UserMessage Component", () => {
    it("renders user message in bordered box at 80 cols", () => {
      const lines = userMessageComponent.render({ content: "Hello world" }, makeCtx(80));
      const text = linesToString(lines);
      expect(text).toContain("┌ you ");
      expect(text).toContain("│ Hello world");
      expect(text).toContain("└");
    });

    it("renders user message in compact mode", () => {
      const ctx = { ...makeCtx(80), density: "compact" as const };
      const lines = userMessageComponent.render({ content: "Compact prompt" }, ctx);
      const text = linesToString(lines);
      expect(text).toContain("you: ");
      expect(text).toContain("Compact prompt");
    });
  });

  describe("AssistantMessage & Markdown Component", () => {
    it("renders markdown headings, lists, bold, and code fences", () => {
      const content = [
        "# Heading 1",
        "Here is **bold** and *italic* and `code`.",
        "- item 1",
        "- item 2",
        "```ts",
        "const answer = 42;",
        "```",
      ].join("\n");

      const lines = assistantMessageComponent.render({ content }, makeCtx(80));
      const text = linesToString(lines);

      expect(text).toContain("rylow");
      expect(text).toContain("Heading 1");
      expect(text).toContain("bold");
      expect(text).toContain("code");
      expect(text).toContain("• item 1");
      expect(text).toContain("╭── ts");
      expect(text).toContain("const answer = 42;");
      expect(text).toContain("╰──────");
    });
  });

  describe("ReasoningBlock Component", () => {
    it("renders collapsed summary and expanded full view", () => {
      const collapsed = reasoningBlockComponent.render(
        { reasoning: "Thinking through the requirements...", expanded: false },
        makeCtx(80),
      );
      expect(linesToString(collapsed)).toContain("Thought for 36 characters (collapsed)");

      const expanded = reasoningBlockComponent.render(
        {
          reasoning: "Step 1: Check inputs\nStep 2: Return output",
          expanded: true,
        },
        makeCtx(80),
      );
      const expText = linesToString(expanded);
      expect(expText).toContain("╭─ Thinking");
      expect(expText).toContain("Step 1: Check inputs");
      expect(expText).toContain("Step 2: Return output");
    });
  });

  describe("ToolCard Component (6 States)", () => {
    it("renders queued state (○ tool_name (queued))", () => {
      const lines = toolCardComponent.render(
        { name: "read_file", state: "queued", args: "src/main.ts" },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("○ ");
      expect(text).toContain("read_file");
      expect(text).toContain("src/main.ts");
      expect(text).toContain("(queued)");
    });

    it("renders running state with elapsed time and output preview (◐)", () => {
      const lines = toolCardComponent.render(
        {
          name: "shell",
          state: "running",
          args: "npm test",
          durationMs: 1500,
          outputPreview: ["PASS test/a.test.ts", "PASS test/b.test.ts"],
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("◐ ");
      expect(text).toContain("shell");
      expect(text).toContain("npm test");
      expect(text).toContain("1.5s");
      expect(text).toContain("PASS test/a.test.ts");
    });

    it("renders awaiting-approval state with risk badge and action prompts (◆)", () => {
      const lines = toolCardComponent.render(
        {
          name: "delete_path",
          state: "awaiting-approval",
          args: "dist/bundle.js",
          risk: "R3",
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("◆ ");
      expect(text).toContain("delete_path");
      expect(text).toContain("[R3]");
      expect(text).toContain("awaiting approval");
      expect(text).toContain("[y] approve");
      expect(text).toContain("[a] session");
      expect(text).toContain("[n] reject");
      expect(text).toContain("[e] edit");
    });

    it("renders succeeded state (✓) with duration and summary", () => {
      const lines = toolCardComponent.render(
        {
          name: "read_file",
          state: "succeeded",
          args: "package.json",
          durationMs: 50,
          summary: "read 24 lines",
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("✓ ");
      expect(text).toContain("read_file");
      expect(text).toContain("0.05s");
      expect(text).toContain("read 24 lines");
    });

    it("renders failed state (✗) with error message", () => {
      const lines = toolCardComponent.render(
        {
          name: "shell",
          state: "failed",
          args: "cat missing.txt",
          durationMs: 120,
          error: "ENOENT: file does not exist",
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("✗ ");
      expect(text).toContain("shell");
      expect(text).toContain("ENOENT: file does not exist");
    });

    it("renders cancelled state (⊘)", () => {
      const lines = toolCardComponent.render(
        { name: "shell", state: "cancelled", args: "sleep 10" },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("⊘ ");
      expect(text).toContain("shell");
      expect(text).toContain("(cancelled)");
    });
  });

  describe("DiffView Component", () => {
    const diffSample = [
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
    ].join("\n");

    it("renders formatted diff box at standard width", () => {
      const lines = diffViewComponent.render(
        {
          diff: diffSample,
          filename: "src/math.ts",
          additions: 2,
          deletions: 1,
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("╭─ diff src/math.ts");
      expect(text).toContain("+2 -1");
      expect(text).toContain("@@ -1,3 +1,4 @@");
      expect(text).toContain("+const b = 3;");
      expect(text).toContain("-const b = 2;");
      expect(text).toContain("╰");
    });

    it("renders compact diff summary at narrow width (< 40 cols)", () => {
      const lines = diffViewComponent.render(
        {
          diff: diffSample,
          filename: "src/math.ts",
          additions: 2,
          deletions: 1,
        },
        makeCtx(35),
      );
      const text = linesToString(lines);
      expect(text).toContain("[diff]");
      expect(text).toContain("+2");
      expect(text).toContain("-1");
    });
  });

  describe("Composer Component", () => {
    it("renders placeholder when empty and typed characters when active", () => {
      const state = createComposerState();
      let lines = composerComponent.render(state, makeCtx(80));
      expect(linesToString(lines)).toContain("Ask Rylow or type /help...");

      composerComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "git status",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );

      lines = composerComponent.render(state, makeCtx(80));
      expect(linesToString(lines)).toContain("git status");
    });

    it("manages history across Up and Down arrow keys", () => {
      const state = createComposerState();
      state.history = ["npm test", "git commit -m 'fix'"];

      // Arrow up: loads last command
      composerComponent.handleInput(
        {
          type: "key",
          key: "up",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("git commit -m 'fix'");

      // Arrow up again: loads previous command
      composerComponent.handleInput(
        {
          type: "key",
          key: "up",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("npm test");

      // Arrow down: goes back down
      composerComponent.handleInput(
        {
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("git commit -m 'fix'");
    });
  });

  describe("StatusLine Component Responsive Layout", () => {
    const statusProps = {
      model: "openai/gpt-5.3-codex",
      mode: "plan",
      contextPercent: 42,
      costUsd: 0.15,
      gitBranch: "main",
      subagents: 2,
    };

    it("renders all segments at 120 cols (wide layout)", () => {
      const lines = statusLineComponent.render(statusProps, makeCtx(120));
      const text = linesToString(lines);
      expect(text).toContain("openai/gpt-5.3-codex");
      expect(text).toContain("plan");
      expect(text).toContain("ctx 42%");
      expect(text).toContain("$0.15");
      expect(text).toContain("main");
      expect(text).toContain("2 agents");
    });

    it("drops subagents and git branch at 80 cols (standard layout)", () => {
      const lines = statusLineComponent.render(statusProps, makeCtx(80));
      const text = linesToString(lines);
      expect(text).toContain("openai/gpt-5.3-codex");
      expect(text).toContain("plan");
      expect(text).toContain("ctx 42%");
      expect(text).toContain("$0.15");
      expect(text).not.toContain("2 agents");
    });

    it("drops mode and cost at 40 cols (narrow layout)", () => {
      const lines = statusLineComponent.render(statusProps, makeCtx(40));
      const text = linesToString(lines);
      expect(text).toContain("gpt-5.3-codex");
      expect(text).toContain("ctx 42%");
      expect(text).not.toContain("plan");
    });
  });
});
