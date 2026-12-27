import { describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/args.js";
import { editDistance, formatHelp, RYLOW_VERSION, runCli, suggestCommand } from "../src/cli.js";

function createMockIo(env: NodeJS.ProcessEnv = {}) {
  let stdoutData = "";
  let stderrData = "";

  const io = {
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
    },
    stderr: {
      write: (data: string) => {
        stderrData += data;
        return true;
      },
    },
    env,
  };

  return {
    io,
    getStdout: () => stdoutData,
    getStderr: () => stderrData,
  };
}

describe("CLI Engine & Arguments (M0-T10)", () => {
  describe("parseArgs", () => {
    it("parses flags and positionals", () => {
      const parsed = parseArgs(["run", "src/index.ts", "--json", "--verbose", "--foo=bar"]);
      expect(parsed.command).toBe("run");
      expect(parsed.positionals).toEqual(["src/index.ts"]);
      expect(parsed.flags.json).toBe(true);
      expect(parsed.flags.verbose).toBe(true);
      expect(parsed.flags.foo).toBe("bar");
    });

    it("parses short flags", () => {
      const parsed = parseArgs(["-v", "-h"]);
      expect(parsed.flags.version).toBe(true);
      expect(parsed.flags.help).toBe(true);
    });
  });

  describe("runCli commands", () => {
    it("reports version on --version", async () => {
      const { io, getStdout } = createMockIo();
      const exitCode = await runCli(["--version"], io);
      expect(exitCode).toBe(0);
      expect(getStdout()).toBe(`rylow ${RYLOW_VERSION}\n`);
    });

    it("reports version on -v", async () => {
      const { io, getStdout } = createMockIo();
      const exitCode = await runCli(["-v"], io);
      expect(exitCode).toBe(0);
      expect(getStdout()).toBe(`rylow ${RYLOW_VERSION}\n`);
    });

    it("shows help on --help or -h", async () => {
      const { io, getStdout } = createMockIo();
      const exitCode = await runCli(["--help"], io);
      expect(exitCode).toBe(0);
      expect(getStdout()).toContain("a terminal coding agent");
      expect(getStdout()).toContain("doctor");
      // The most-used flags are in --help, not only the rarely used ones.
      for (const flag of ["--model", "--mode", "--effort", "--theme", "-p", "--yes"]) {
        expect(getStdout()).toContain(flag);
      }
    });

    it("shows help when no arguments provided", async () => {
      const { io, getStdout } = createMockIo();
      const exitCode = await runCli([], io);
      expect(exitCode).toBe(0);
      expect(getStdout()).toContain("Usage:");
    });

    it("runs doctor in human readable mode", async () => {
      const { io, getStdout } = createMockIo({ COLORTERM: "truecolor" });
      const exitCode = await runCli(["doctor"], io);
      expect(exitCode).toBe(0);
      expect(getStdout()).toContain("Rylow Terminal Capabilities Doctor");
      expect(getStdout()).toContain("Color Depth:");
    });

    it("runs doctor --json and produces valid JSON report", async () => {
      const { io, getStdout } = createMockIo({ COLORTERM: "truecolor", NO_COLOR: "" });
      const exitCode = await runCli(["doctor", "--json"], io);
      expect(exitCode).toBe(0);

      const parsed = JSON.parse(getStdout());
      expect(parsed).toHaveProperty("colorDepth");
      expect(parsed).toHaveProperty("isTTY");
      expect(parsed).toHaveProperty("kittyKeyboard");
      expect(parsed).toHaveProperty("synchronizedOutput");
      expect(parsed).toHaveProperty("unicode");
      expect(parsed).toHaveProperty("terminal");
    });

    it("exits 2 with the error on stderr for an unknown command", async () => {
      const { io, getStdout, getStderr } = createMockIo();
      const exitCode = await runCli(["unknown-command"], io);
      expect(exitCode).toBe(2);
      expect(getStdout()).toBe("");
      expect(getStderr()).toContain("Unknown command: unknown-command");
    });
  });

  describe("help and command routing (P01-T09)", () => {
    it("lists every routed command in --help", () => {
      const help = formatHelp();
      for (const cmd of [
        "run",
        "resume",
        "auth",
        "provider",
        "model",
        "mcp",
        "skills",
        "completion",
        "acp",
        "bench",
        "update",
        "uninstall",
        "doctor",
      ]) {
        expect(help).toMatch(new RegExp(`^  ${cmd}\\b`, "m"));
      }
      expect(help).toContain("--background");
    });

    it("does not advertise unrouted commands as known", async () => {
      for (const cmd of ["sessions", "config", "theme", "audit"]) {
        expect(formatHelp()).not.toMatch(new RegExp(`^  ${cmd}\\b`, "m"));
        const { io, getStderr } = createMockIo();
        expect(await runCli([cmd], io)).toBe(2);
        expect(getStderr()).toContain(`Unknown command: ${cmd}`);
      }
    });
  });

  describe("help, typos and '--' (UX-COPY-30/31/32, PROTOCOL-CLI-RUNTIME-39)", () => {
    it("rylow <command> --help shows that command's help, not the global one", async () => {
      for (const cmd of ["run", "model", "doctor", "update"]) {
        const { io, getStdout } = createMockIo();
        expect(await runCli([cmd, "--help"], io)).toBe(0);
        expect(getStdout()).toContain(`rylow ${cmd}`);
        expect(getStdout()).not.toContain("Common flags:");
      }
      const { io, getStdout } = createMockIo();
      expect(await runCli(["help", "model"], io)).toBe(0);
      expect(getStdout()).toContain("rylow model [list|info|set|refresh]");
    });

    it("an unknown word falls back to the global help", async () => {
      const { io, getStdout } = createMockIo();
      expect(await runCli(["--help", "nonsense"], io)).toBe(0);
      expect(getStdout()).toContain("Common flags:");
    });

    it("a typo of a command asks 'Did you mean' and starts no run (exit 2, stderr)", async () => {
      for (const [typo, want] of [
        ["modle", "model"],
        ["dcotor", "doctor"],
        ["resum", "resume"],
        ["updat", "update"],
      ]) {
        const { io, getStdout, getStderr } = createMockIo({ RYLOW_TEST_TTY: "1" });
        expect(await runCli([typo as string], io)).toBe(2);
        expect(getStdout()).toBe("");
        expect(getStderr()).toContain(`Did you mean 'rylow ${want}'?`);
        expect(getStderr()).toContain("rylow run");
      }
    });

    it("ordinary prompt words and quoted prompts are not mistaken for typos", async () => {
      // No TTY: they reach the "unknown command" error, never a suggestion.
      for (const word of ["hello", "fix the tests", "refactor", "mode the data"]) {
        const { io, getStderr } = createMockIo();
        expect(await runCli([word], io)).toBe(2);
        expect(getStderr()).not.toContain("Did you mean");
        expect(getStderr()).toContain(`rylow run "${word}"`);
      }
    });

    it("suggestCommand and editDistance", () => {
      expect(editDistance("model", "modle")).toBe(1); // adjacent swap
      expect(editDistance("", "abc")).toBe(3);
      const known = ["run", "model", "doctor", "__complete"];
      expect(suggestCommand("modle", known)).toBe("model");
      expect(suggestCommand("model", known)).toBeUndefined(); // exact is not a typo
      expect(suggestCommand("hello", known)).toBeUndefined();
      expect(suggestCommand("Model", known)).toBeUndefined(); // prompts are rarely lowercase-only commands
      expect(suggestCommand("__complet", known)).toBeUndefined();
      expect(suggestCommand("ru", known)).toBeUndefined(); // too short to guess
    });

    it("usage errors go to stderr with exit 2 and leave stdout empty", async () => {
      const { io, getStdout, getStderr } = createMockIo();
      expect(await runCli(["--mode", "turbo", "run", "x"], io)).toBe(2);
      expect(getStdout()).toBe("");
      expect(getStderr()).toContain("invalid --mode");
    });

    it("'--' makes the rest a prompt even when it starts with a dash", async () => {
      const seen: string[] = [];
      vi.doMock("../src/headless/runner.js", () => ({
        runHeadless: async (o: { prompt: string }) => {
          seen.push(o.prompt);
          return { exitCode: 0 };
        },
      }));
      try {
        const { io } = createMockIo();
        expect(await runCli(["run", "--", "- add docs", "--and more"], io)).toBe(0);
        expect(await runCli(["-p", "--", "- fix"], io)).toBe(0);
        expect(seen).toEqual(["- add docs --and more", "- fix"]);
      } finally {
        vi.doUnmock("../src/headless/runner.js");
      }
    });
  });
});
