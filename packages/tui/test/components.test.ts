import {
  assistantMessageComponent,
  autocompleteComponent,
  composerComponent,
  createComposerState,
  createSelectorState,
  diffViewComponent,
  getFilteredSuggestions,
  getTheme,
  linesToString,
  lineWidth,
  type RenderCtx,
  reasoningBlockComponent,
  selectorComponent,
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

describe("TUI Core Components (M1-T17)", () => {
  describe("UserMessage Component", () => {
    it("renders user message as '> text' with no box at 80 cols", () => {
      const lines = userMessageComponent.render({ content: "Hello world" }, makeCtx(80));
      const text = linesToString(lines);
      expect(text).toBe("> Hello world");
    });

    it("renders user message the same way in compact density", () => {
      const ctx = { ...makeCtx(80), density: "compact" as const };
      const lines = userMessageComponent.render({ content: "Compact prompt" }, ctx);
      const text = linesToString(lines);
      expect(text).toBe("> Compact prompt");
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

      // P12-T06: no per-message "rylow" header.
      expect(text).not.toContain("rylow");
      // The first row of an answer carries the "●" bullet.
      expect(text.startsWith("● ")).toBe(true);
      expect(text).toContain("Heading 1");
      expect(text).toContain("bold");
      expect(text).toContain("code");
      expect(text).toContain("• item 1");
      // Code blocks sit on a panel with a language label, not in a box.
      expect(text).toContain(" const answer = 42;");
      expect(text.split("\n").some((l) => /^ +ts +$/.test(l))).toBe(true);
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
    it("renders queued state (○ tool_name)", () => {
      const lines = toolCardComponent.render(
        { name: "read_file", state: "queued", args: "src/main.ts" },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("○ ");
      expect(text).toContain("Read");
      expect(text).toContain("src/main.ts");
      // P12-T03: the ○ glyph says queued; the "(queued)" tag is gone.
      expect(text).not.toContain("(queued)");
    });

    it("renders running state with elapsed time and output preview (spinner)", () => {
      const lines = toolCardComponent.render(
        {
          name: "shell",
          state: "running",
          args: "npm test",
          elapsedMs: 1500,
          outputPreview: ["PASS test/a.test.ts", "PASS test/b.test.ts"],
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("● Bash npm test");
      expect(text).toContain("1.5s");
      expect(text).toContain("⎿ PASS test/a.test.ts");
    });

    it("renders awaiting-approval state with risk badge and the approval card labels (?)", () => {
      const lines = toolCardComponent.render(
        {
          name: "delete_path",
          state: "awaiting-approval",
          args: "dist/bundle.js",
          risk: "R3",
          showApprovalKeys: true,
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("⏸ Delete dist/bundle.js");
      expect(text).not.toContain("waiting for approval");
      // No internal risk codes on screen.
      expect(text).not.toContain("R3");
      expect(text).toContain("y yes");
      expect(text).toContain("n no");
      expect(text).not.toContain("[e] edit");
    });

    it("renders succeeded state (✓) with duration and summary", () => {
      const lines = toolCardComponent.render(
        {
          name: "read_file",
          state: "succeeded",
          args: "package.json",
          elapsedMs: 50,
          summary: "read 24 lines",
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("● Read package.json");
      // A quick call shows no time.
      expect(text).not.toContain("0.0s");
      expect(text).toContain("⎿ read 24 lines");
    });

    it("renders failed state (✗) with error message", () => {
      const lines = toolCardComponent.render(
        {
          name: "shell",
          state: "failed",
          args: "cat missing.txt",
          elapsedMs: 120,
          error: "ENOENT: file does not exist",
        },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("✗ Bash cat missing.txt");
      expect(text).toContain("⎿ ENOENT: file does not exist");
    });

    it("renders cancelled state (⊘)", () => {
      const lines = toolCardComponent.render(
        { name: "shell", state: "cancelled", args: "sleep 10" },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("● Bash sleep 10");
      expect(text).toContain("⎿ cancelled");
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

    it("renders the diff rows with line numbers, without a box (P12-T04)", () => {
      const lines = diffViewComponent.render({ diff: diffSample }, makeCtx(80));
      const text = linesToString(lines);
      expect(text).not.toContain("╭");
      expect(text).not.toContain("@@");
      expect(text).toContain("+ const b = 3;");
      expect(text).toContain("- const b = 2;");
      expect(text).toContain("+ const c = 4;");
    });

    it("clips every row to the width at narrow widths (P12-T04)", () => {
      const lines = diffViewComponent.render({ diff: diffSample }, makeCtx(35));
      for (const l of lines) expect(lineWidth(l)).toBeLessThanOrEqual(34);
    });
  });

  describe("Composer Component", () => {
    it("renders placeholder when empty and typed characters when active", () => {
      const state = createComposerState();
      let lines = composerComponent.render(state, makeCtx(80));
      expect(linesToString(lines)).toContain("Ask anything, or / for commands");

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
      // Left: the shortcuts hint and the branch. Right: model · mode · ctx · cost.
      expect(text).toContain("gpt-5.3-codex");
      expect(text).not.toContain("openai/");
      expect(text).toContain("plan");
      expect(text).toContain("42% ctx");
      expect(text).toContain("$0.15");
      expect(text).toContain("main");
      expect(text).toContain("2 agents");
      expect(text).toContain("? for shortcuts");
    });

    it("keeps the right-hand facts but drops the git branch at 80 cols (standard layout)", () => {
      const lines = statusLineComponent.render(statusProps, makeCtx(80));
      const text = linesToString(lines);
      expect(text).toContain("gpt-5.3-codex");
      expect(text).toContain("plan");
      expect(text).toContain("42% ctx");
      expect(text).toContain("$0.15");
      expect(text).not.toContain("main");
    });

    it('never shows "$?" or "$0.00" for unpriced usage (P06-T13)', () => {
      const unknown = linesToString(
        statusLineComponent.render({ ...statusProps, costUsd: 0, costUnknown: true }, makeCtx(120)),
      );
      expect(unknown).not.toContain("$");
      const mixed = linesToString(
        statusLineComponent.render({ ...statusProps, costUnknown: true }, makeCtx(120)),
      );
      expect(mixed).toContain("$0.15+");
    });

    it("keeps the mode and drops the other segments first at 40 cols (narrow layout)", () => {
      const lines = statusLineComponent.render(statusProps, makeCtx(40));
      const text = linesToString(lines);
      expect(text).toContain("plan");
      expect(text).not.toContain("$0.15");
      expect(text).not.toContain("for shortcuts");
    });
  });

  describe("Selector Component", () => {
    const sampleItems = [
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash", badge: "free", description: "Fast 1M" },
      { id: "gpt-4o", label: "gpt-4o", badge: "flagship", description: "Multimodal reasoning" },
      { id: "claude-3-7-sonnet", label: "claude-3-7-sonnet", description: "Top coding agent" },
    ];

    it("renders selector with title, items, and active cursor", () => {
      const state = createSelectorState("Select Model", sampleItems);
      const lines = selectorComponent.render(state, makeCtx(80));
      const text = linesToString(lines);

      expect(text).toContain("Select Model");
      expect(text).toContain("▶ gemini-2.5-flash");
      expect(text).toContain("[free]");
      expect(text).toContain("gpt-4o");
      expect(text).toContain("claude-3-7-sonnet");
      expect(text).toContain("Navigate");
    });

    it("navigates down and up through items", () => {
      const state = createSelectorState("Select Model", sampleItems);

      selectorComponent.handleInput(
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
      expect(state.selectedIndex).toBe(1);

      selectorComponent.handleInput(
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
      expect(state.selectedIndex).toBe(0);
    });

    it("filters items by typing characters and confirms on Enter", () => {
      const state = createSelectorState("Select Model", sampleItems);

      selectorComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "claude",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.filterText).toBe("claude");

      const lines = selectorComponent.render(state, makeCtx(80));
      const text = linesToString(lines);
      expect(text).toContain("claude-3-7-sonnet");
      expect(text).not.toContain("gpt-4o");

      const result = selectorComponent.handleInput(
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(result).toEqual(sampleItems[2]);
    });

    it("cancels selector on Escape", () => {
      const state = createSelectorState("Select Model", sampleItems);
      const result = selectorComponent.handleInput(
        {
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(result).toBe("cancel");
    });
  });

  describe("Autocomplete Component", () => {
    it("filters slash commands by prefix", () => {
      const matches = getFilteredSuggestions("/mo");
      expect(matches.some((m) => m.command === "/model")).toBe(true);
      expect(matches.some((m) => m.command === "/mode")).toBe(true);
      // Matching is on the command name only (descriptions are not searched).
      expect(matches.every((m) => m.command.includes("mo"))).toBe(true);
    });

    it("renders autocomplete popup with commands and descriptions", () => {
      const state = {
        prefix: "/mo",
        items: getFilteredSuggestions("/mo"),
        selectedIndex: 0,
      };
      const lines = autocompleteComponent.render(state, makeCtx(80));
      const text = linesToString(lines);

      expect(text).toContain("Commands");
      expect(text).toContain("/model");
      expect(text).toContain("Tab complete");
    });

    it("shows up to 10 commands and says how many more there are (UX5-D01)", () => {
      const items = getFilteredSuggestions("/");
      const lines = autocompleteComponent.render(
        { prefix: "/", items, selectedIndex: 0 },
        makeCtx(80),
      );
      const text = linesToString(lines);
      expect(text).toContain("/voice");
      expect(text).toContain(`↓ ${items.length - 10} more`);
    });

    it("handles arrow navigation and Tab completion", () => {
      const state = {
        prefix: "/mo",
        items: getFilteredSuggestions("/mo"),
        selectedIndex: 0,
      };

      autocompleteComponent.handleInput(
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
      expect(state.selectedIndex).toBe(1);

      const chosen = autocompleteComponent.handleInput(
        {
          type: "key",
          key: "tab",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(chosen).toBeDefined();
    });

    it("dismisses autocomplete on Escape", () => {
      const state = {
        prefix: "/m",
        items: getFilteredSuggestions("/m"),
        selectedIndex: 0,
      };

      const result = autocompleteComponent.handleInput(
        {
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(result).toBe("dismiss");
    });
  });
});
