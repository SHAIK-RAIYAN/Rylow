import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { formatDoctorReport, runDoctor } from "../src/commands/doctor.js";

describe("rylow doctor report (UX-COPY-33, PROTOCOL-CLI-RUNTIME-32)", () => {
  let home: string;
  let workspace: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-doctor-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-doctor-ws-"));
  });
  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  async function run(argv: string[], env: NodeJS.ProcessEnv = {}, nodeVersion?: string) {
    let out = "";
    const code = await runDoctor(parseArgs(argv), {
      stdout: {
        write: (s: string) => {
          out += s;
        },
      },
      env: { TERM: "xterm-256color", RYLOW_HOME: home, ...env },
      cwd: workspace,
      rylowHome: home,
      nodeVersion,
    });
    return { out, code };
  }

  it("is at most 12 lines of plain words with no escape sequences or internal jargon", async () => {
    const { out, code } = await run(["doctor"]);
    expect(code).toBe(0);
    const lines = out.trimEnd().split("\n");
    expect(lines.length).toBeLessThanOrEqual(12);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting no escape sequences
    expect(out).not.toMatch(/\x1b/);
    expect(out).not.toMatch(/DEC 2026|OSC 8|Kitty|R2|R3|sandbox\.enabled =/);
    for (const label of [
      "Terminal",
      "Colors",
      "Unicode",
      "Node",
      "Settings",
      "Model",
      "Credentials",
      "Git",
      "Sandbox",
    ]) {
      expect(out).toContain(label);
    }
  });

  it("reports credentials from the environment and git state", async () => {
    const none = await run(["doctor"], { ANTHROPIC_API_KEY: "" });
    expect(none.out).toMatch(/Credentials\s+no API key in the environment/);
    expect(none.out).toMatch(/Git\s+not a git repository/);
    const withKey = await run(["doctor"], { ANTHROPIC_API_KEY: "sk-secret-value" });
    expect(withKey.out).toMatch(/Credentials\s+API key in ANTHROPIC_API_KEY/);
    expect(withKey.out).not.toContain("sk-secret-value");
    await fs.mkdir(path.join(workspace, ".git"));
    expect((await run(["doctor"])).out).toMatch(/Git\s+this folder is in a git repository/);
  });

  it("draws ASCII marks when asked", () => {
    const out = formatDoctorReport(
      [
        { level: "ok", label: "Terminal", text: "x" },
        { level: "warn", label: "Colors", text: "y" },
        { level: "fail", label: "Node", text: "z" },
      ],
      true,
    );
    expect(out).toBe("+ Terminal  x\n! Colors    y\nx Node      z\n");
    expect(formatDoctorReport([{ level: "ok", label: "A", text: "b" }], false)).toBe("✓ A  b\n");
  });

  it("exits 1 and says what to do when Node is too old", async () => {
    const { out, code } = await run(["doctor"], {}, "20.11.0");
    expect(code).toBe(1);
    expect(out).toMatch(/Node +v20\.11\.0 is too old/);
    expect(await run(["doctor"], {}, "22.19.0").then((r) => r.code)).toBe(0);
    expect(await run(["doctor"], {}, "23.0.0").then((r) => r.code)).toBe(0);
    expect(await run(["doctor"], {}, "22.18.9").then((r) => r.code)).toBe(1);
  });

  it("shows settings warnings instead of hiding them", async () => {
    await fs.writeFile(path.join(home, "settings.json"), "{ not json", "utf8");
    const { out } = await run(["doctor"]);
    expect(out).toMatch(/Settings .*settings\.json/);
    expect(out).toContain("ignored");
  });

  it("caps long settings warning lists", async () => {
    await fs.mkdir(path.join(workspace, ".rylow"), { recursive: true });
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ a: 1, b: 2, c: 3, d: 4, ui: { theme: 5 } }),
      "utf8",
    );
    const { out } = await run(["doctor"]);
    expect(out.trimEnd().split("\n").length).toBeLessThanOrEqual(12);
  });

  it("does not apply project settings from a folder the user has not trusted", async () => {
    await fs.mkdir(path.join(workspace, ".rylow"), { recursive: true });
    await fs.writeFile(
      path.join(workspace, ".rylow", "settings.json"),
      JSON.stringify({ sandbox: { enabled: "on" } }),
      "utf8",
    );
    const { out } = await run(["doctor", "--json"]);
    const parsed = JSON.parse(out);
    // Untrusted project: its sandbox.enabled=on is ignored, so doctor cannot report it as in force.
    expect(parsed.sandbox.enabled).not.toBe("on");
  });

  it("exits 1 when sandbox.enabled=on but the sandbox cannot run (every command would be refused)", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ sandbox: { enabled: "on" } }),
      "utf8",
    );
    const json = JSON.parse((await run(["doctor", "--json"])).out);
    const text = await run(["doctor"]);
    expect(json.sandbox.failClosed).toBe(true);
    if (json.sandbox.active) {
      expect(text.code).toBe(0);
    } else {
      expect(text.code).toBe(1);
      expect(text.out).toMatch(/Sandbox +required but not available/);
    }
  });

  it("--json carries the checks and the exit status", async () => {
    const { out, code } = await run(["doctor", "--json"], {}, "18.0.0");
    const parsed = JSON.parse(out);
    expect(code).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(parsed.node).toEqual({ version: "18.0.0", supported: false });
    expect(parsed.settings.ok).toBe(true);
  });
});
