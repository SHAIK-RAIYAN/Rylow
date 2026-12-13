import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { formatHelp, RYLOW_VERSION, runCli } from "../src/cli.js";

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
      expect(getStdout()).toContain("Rylow — Fast, Beautiful, Resilient");
      expect(getStdout()).toContain("doctor");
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

    it("returns exit code 1 for unknown command", async () => {
      const { io, getStdout } = createMockIo();
      const exitCode = await runCli(["unknown-command"], io);
      expect(exitCode).toBe(1);
      expect(getStdout()).toContain("Unknown command: unknown-command");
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
      expect(help).toContain("run --background");
    });

    it("does not advertise unrouted commands as known", async () => {
      for (const cmd of ["sessions", "config", "theme", "audit"]) {
        expect(formatHelp()).not.toMatch(new RegExp(`^  ${cmd}\\b`, "m"));
        const { io, getStdout } = createMockIo();
        expect(await runCli([cmd], io)).toBe(1);
        expect(getStdout()).toContain(`Unknown command: ${cmd}`);
      }
    });
  });
});
