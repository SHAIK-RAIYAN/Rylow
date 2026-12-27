import {
  agentsMonitorComponent,
  type Frame,
  formatAgentsMonitorText,
  getTheme,
  lineWidth,
  PiTuiRenderer,
  PlainRenderer,
  type TerminalCaps,
  ThemeResolver,
  toAscii,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";

describe("TUI Themes & Golden Frames (M1-T16)", () => {
  const sampleFrame: Frame = {
    committed: [
      [
        { text: "● ", style: "prompt.symbol" },
        { text: "User: ", style: "role.user" },
        { text: "Implement POST /users endpoint with validation" },
      ],
      [
        { text: "✓ ", style: "tool.success" },
        { text: "read_file ", style: "tool.name" },
        { text: "src/server.ts ", style: "tool.args" },
        { text: "(0.05s)", style: "text.muted" },
      ],
    ],
    live: [
      [
        { text: "╭─ ", style: "border" },
        { text: "diff src/users.ts ", style: "accent" },
        { text: "+12 -2", style: "diff.add" },
        { text: " ─╮", style: "border" },
      ],
      [
        { text: "│ 42 + ", style: "diff.lineNumber" },
        { text: "export function validateUser()", style: "diff.add" },
        { text: " │", style: "border" },
      ],
      [{ text: "╰──────────────────────────────────────╯", style: "border" }],
      [
        { text: "◐ ", style: "tool.running" },
        { text: "Generating tests...", style: "text.muted" },
      ],
    ],
  };

  describe("Ascii Degradation Mode", () => {
    it("converts box drawing characters, spinners, bullets, and checks to standard ASCII", () => {
      const input = "╭─ diff ─╮ ● ✓ ✗ ◐ → … │";
      const ascii = toAscii(input);
      expect(ascii).toBe("+- diff -+ * + x ~ > . |");
      expect(toAscii("┌─┐│└─┘")).toBe("+-+|+-+");
    });
  });

  describe("Color Depth Downsampling", () => {
    it("renders truecolor (24-bit) with 38;2 RGB codes", () => {
      const resolver = new ThemeResolver({
        theme: "rylow-dark",
        colorDepth: 24,
      });

      const line = sampleFrame.committed[0] ?? [];
      const rendered = resolver.formatLine(line);

      // Truecolor escape sequence 38;2;r;g;b
      expect(rendered).toContain("\x1b[1;38;2;");
      expect(rendered).toContain("User: ");
      expect(rendered).toContain("\x1b[0m");
    });

    it("renders 256 colors (8-bit) with 38;5 palette codes, without 38;2 truecolor codes", () => {
      const resolver = new ThemeResolver({
        theme: "rylow-dark",
        colorDepth: 8,
      });

      const line = sampleFrame.committed[0] ?? [];
      const rendered = resolver.formatLine(line);

      expect(rendered).toContain("\x1b[1;38;5;");
      expect(rendered).not.toContain("38;2;");
      expect(rendered).toContain("User: ");
    });

    it("renders 16 colors (4-bit) with standard ANSI color codes, without 38;5 or 38;2", () => {
      const resolver = new ThemeResolver({
        theme: "rylow-dark",
        colorDepth: 4,
      });

      const line = sampleFrame.committed[0] ?? [];
      const rendered = resolver.formatLine(line);

      expect(rendered).not.toContain("38;2;");
      expect(rendered).not.toContain("38;5;");
      expect(rendered).toContain("\x1b[1;");
      expect(rendered).toContain("User: ");
    });

    it("renders NO_COLOR / none (0-bit) with zero color sequences, preserving styling", () => {
      const resolver = new ThemeResolver({
        theme: "rylow-dark",
        colorDepth: 0,
      });

      const line = sampleFrame.committed[0] ?? [];
      const rendered = resolver.formatLine(line);

      // Zero color codes
      expect(rendered).not.toContain("38;");
      expect(rendered).not.toContain("48;");
      // Preserves the text; no SGR at all, not even bold
      expect(rendered).not.toContain("\x1b");
      expect(rendered).toContain("User: ");
    });
  });

  describe("Golden Frame Snapshots across 4 Color Modes & ASCII Mode", () => {
    const capsBase: TerminalCaps = {
      colorDepth: 24,
      unicode: "full",
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
      mouseTracking: false,
      cursorPosition: false,
      detectedTerm: "test",
    };

    it("renders deterministic frame in Truecolor mode", () => {
      let output = "";
      const stream = {
        write: (d: string) => {
          output += d;
          return true;
        },
      } as unknown as NodeJS.WritableStream;

      const renderer = new PiTuiRenderer({ ...capsBase, colorDepth: 24 }, { stdout: stream });
      renderer.start();
      renderer.render(sampleFrame);

      expect(output).toContain("38;2;");
      expect(output).toContain("diff src/users.ts");
      expect(output).toContain("validateUser");
    });

    it("renders deterministic frame in 256 color mode", () => {
      let output = "";
      const stream = {
        write: (d: string) => {
          output += d;
          return true;
        },
      } as unknown as NodeJS.WritableStream;

      const renderer = new PiTuiRenderer({ ...capsBase, colorDepth: 8 }, { stdout: stream });
      renderer.start();
      renderer.render(sampleFrame);

      expect(output).toContain("38;5;");
      expect(output).not.toContain("38;2;");
    });

    it("renders deterministic frame in 16 color mode", () => {
      let output = "";
      const stream = {
        write: (d: string) => {
          output += d;
          return true;
        },
      } as unknown as NodeJS.WritableStream;

      const renderer = new PiTuiRenderer({ ...capsBase, colorDepth: 4 }, { stdout: stream });
      renderer.start();
      renderer.render(sampleFrame);

      expect(output).not.toContain("38;2;");
      expect(output).not.toContain("38;5;");
    });

    it("renders deterministic frame in NO_COLOR PlainRenderer mode", () => {
      let output = "";
      const stream = {
        write: (d: string) => {
          output += d;
          return true;
        },
      } as unknown as NodeJS.WritableStream;

      const renderer = new PlainRenderer({ ...capsBase, colorDepth: 0 }, { stdout: stream });
      renderer.start();
      renderer.render(sampleFrame);

      expect(output).not.toContain("38;2;");
      expect(output).not.toContain("38;5;");
      expect(output).toContain("read_file");
      expect(output).toContain("src/server.ts");
    });

    it("renders deterministic frame in ASCII mode with box and symbol replacements", () => {
      let output = "";
      const stream = {
        write: (d: string) => {
          output += d;
          return true;
        },
      } as unknown as NodeJS.WritableStream;

      const renderer = new PiTuiRenderer({ ...capsBase, unicode: "ascii" }, { stdout: stream });
      renderer.start();
      renderer.render(sampleFrame);

      // Box and symbols replaced by ascii
      expect(output).toContain("m+ ");
      expect(output).not.toContain("✓");
      expect(output).toContain("~ ");
      expect(output).toContain("Generating tests...");
      expect(output).toContain("+--------------------------------------+");
    });
  });

  describe("Built-in Themes (rylow-dark, rylow-light, rylow-mono)", () => {
    it("provides contrast-compliant built-in themes", () => {
      const dark = getTheme("rylow-dark");
      expect(dark.appearance).toBe("dark");
      expect(dark.palette.violet).toBe("#9D7CFF");

      const light = getTheme("rylow-light");
      expect(light.appearance).toBe("light");
      expect(light.palette.paper).toBe("#F9FAFC");

      const mono = getTheme("rylow-mono");
      expect(mono.tokens.accent?.bold).toBe(true);
      expect(mono.tokens.error?.underline).toBe(true);
    });
  });

  describe("Subagents Monitor Component (M4-T03)", () => {
    const capsBase: TerminalCaps = {
      isTTY: true,
      colorDepth: 24,
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
      unicode: "full",
      multiplexer: null,
      remote: false,
      terminal: { name: "xterm-256color", source: "env" },
    };

    const resolver = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    const renderCtx = {
      width: 80,
      caps: capsBase,
      theme: resolver.getTheme(),
    };

    it("renders empty subagents monitor card cleanly", () => {
      const lines = agentsMonitorComponent.render({ agents: [] }, renderCtx);
      expect(lines.length).toBe(3);
      const rendered = lines.map((l) => resolver.formatLine(l)).join("\n");
      expect(rendered).toContain("Agents");
      expect(rendered).toContain("No subagents yet.");
    });

    const sampleAgents = [
      {
        id: "agt_01JC8XYZ",
        role: "explore",
        model: "anthropic/claude-3-7-sonnet",
        status: "running" as const,
        turns: 3,
        tokensUsed: 4200,
        costUsedUsd: 0.04,
        budget: { maxTokens: 20000, maxCostUsd: 0.2 },
        elapsedMs: 8500,
        currentTool: "read_file",
        task: "Analyze authentication flow in packages/core",
      },
      {
        id: "agt_01JD9ABC",
        role: "implement",
        model: "openai/gpt-4o",
        status: "succeeded" as const,
        turns: 5,
        tokensUsed: 8400,
        costUsedUsd: 0.08,
        elapsedMs: 14200,
        filesChanged: 2,
        task: "Implement subagent monitor UI",
      },
    ];

    it("renders one numbered row per agent with plain words, no ids and no fake keys", () => {
      const lines = agentsMonitorComponent.render({ agents: sampleAgents }, renderCtx);
      const plain = lines.map((l) => l.map((s) => s.text).join(""));
      expect(plain).toHaveLength(4);
      expect(plain[0]).toContain("Agents (1 running, 1 done)");
      expect(plain[1]).toMatch(
        /^│ 1\. ◐ Analyze authentication flow in packages\/core +running · 8s · \$0\.04 │$/,
      );
      expect(plain[2]).toMatch(/^│ 2\. ✓ Implement subagent monitor UI +done · 14s · \$0\.08 │$/);
      const all = plain.join("\n");
      expect(all).not.toContain("agt_");
      expect(all).not.toContain("Actions:");
      expect(all).not.toContain("approve merge");
      // Every row closes with the right border and fits the box.
      for (const l of lines) expect(lineWidth(l)).toBe(79);
    });

    it("keeps every row inside the box at 40 columns, even with a very long task", () => {
      const long = [{ ...(sampleAgents[0] as (typeof sampleAgents)[0]), task: "x".repeat(300) }];
      const lines = agentsMonitorComponent.render({ agents: long }, { ...renderCtx, width: 40 });
      for (const l of lines) expect(lineWidth(l)).toBe(39);
      const row = lines[1]?.map((s) => s.text).join("") ?? "";
      expect(row.endsWith(" │")).toBe(true);
      expect(row).toContain("running");
    });

    it("shows an error under its agent in one line", () => {
      const lines = agentsMonitorComponent.render(
        {
          agents: [
            {
              ...(sampleAgents[1] as (typeof sampleAgents)[0]),
              status: "failed" as const,
              error: "Timed out\nwaiting for the model",
            },
          ],
        },
        renderCtx,
      );
      const plain = lines.map((l) => l.map((s) => s.text).join(""));
      expect(plain[1]).toContain("failed");
      expect(plain[2]).toContain("⎿ Timed out waiting for the model");
    });

    it("renders in ASCII mode with box and symbol replacements", () => {
      const asciiCtx = {
        ...renderCtx,
        caps: { ...capsBase, unicode: "ascii" as const },
      };

      const lines = agentsMonitorComponent.render(
        {
          agents: [
            {
              id: "agt_ascii1",
              role: "review",
              model: "google/gemini-2.5-pro",
              status: "succeeded" as const,
              turns: 2,
              tokensUsed: 1500,
              costUsedUsd: 0.01,
              elapsedMs: 3200,
            },
          ],
        },
        asciiCtx,
      );

      const plain = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(plain).toContain("+- Agents (0 running, 1 done)");
      expect(plain).toContain("| 1. [v] review");
      expect(plain).toMatch(/\+-+\+$/);
      expect(plain).not.toMatch(/[╭╮╰╯│─✓◐]/);
    });

    it("formats clean text output via formatAgentsMonitorText", () => {
      const formatted = formatAgentsMonitorText({
        agents: [
          {
            id: "agt_01",
            role: "security",
            model: "anthropic/claude-3-7-sonnet",
            status: "running" as const,
            turns: 1,
            tokensUsed: 800,
            costUsedUsd: 0.01,
            elapsedMs: 2100,
            currentTool: "grep",
            task: "Audit secret leakage in fixtures",
          },
        ],
      });

      expect(formatted).toContain("Subagents Monitor (1 running):");
      expect(formatted).toContain(
        "1. [~] Audit secret leakage in fixtures  running · 2s · $0.01 · grep  (agt_01)",
      );
      expect(formatted).toContain("Stop one with /agents cancel <id>.");
      expect(formatted).not.toContain("Keybindings");
    });
  });
});
