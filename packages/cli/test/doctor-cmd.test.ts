import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runDoctor } from "../src/commands/doctor.js";

describe("Doctor Command & Platform Diagnostic (M6-T02)", () => {
  it("runs rylow doctor and outputs terminal and sandbox diagnosis", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
        },
      },
      env: { TERM: "xterm-256color" },
    };

    const code = await runDoctor(parseArgs(["doctor"]), io);
    expect(code).toBe(0);
    expect(output).toContain("Rylow Terminal Capabilities Doctor");
    expect(output).toContain("OS Sandbox Doctor");
    expect(output).toContain("Backend:");
    expect(output).toContain("Status:");
  });

  it("supports rylow doctor --json formatting", async () => {
    let output = "";
    const io = {
      stdout: {
        write: (str: string) => {
          output += str;
        },
      },
      env: { TERM: "xterm-256color" },
    };

    const code = await runDoctor(parseArgs(["doctor", "--json"]), io);
    expect(code).toBe(0);
    const parsed = JSON.parse(output);
    expect(parsed.sandbox).toBeDefined();
    expect(parsed.sandbox.kind).toBeDefined();
    expect(typeof parsed.isTTY).toBe("boolean");
  });
});
