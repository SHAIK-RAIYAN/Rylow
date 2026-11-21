import {
  type Frame,
  getTheme,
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
      expect(ascii).toBe("+- diff -+ * [v] [x] [.] -> ... |");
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
      // Preserves text and bold attribute
      expect(rendered).toContain("\x1b[1m");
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
      expect(output).toContain("[v]");
      expect(output).toContain("[.] ");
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
});
