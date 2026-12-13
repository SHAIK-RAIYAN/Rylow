import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { renderBanner } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../../src/args.js";
import { runBackgroundSession } from "../../src/commands/background.js";

function sink() {
  let text = "";
  return {
    stream: {
      write: (s: string) => {
        text += s;
        return true;
      },
    } as unknown as NodeJS.WritableStream,
    get: () => text,
  };
}

describe("no hard-coded default model (KI-020, P13)", () => {
  let home: string;
  let ws: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-nomodel-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-nomodel-ws-"));
    for (const k of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY"]) {
      vi.stubEnv(k, "");
    }
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(ws, { recursive: true, force: true });
  });

  it("the banner names no model it does not know", () => {
    const text = JSON.stringify(renderBanner({ compact: true }));
    expect(text).not.toContain("gpt-4o");
    expect(text).toContain("run /setup");
  });

  it("rylow run --background with no model configured says what to do, creating no session", async () => {
    const err = sink();
    const code = await runBackgroundSession(
      parseArgs(["run", "--background", "--allow-background", "do it"]),
      { cwd: () => ws, stderr: err.stream, env: { RYLOW_HOME: home } },
      () => ({ pid: 1 }),
    );
    expect(code).toBe(2);
    expect(err.get()).toContain("No model configured");
    await expect(fs.readdir(path.join(home, "sessions"))).rejects.toThrow();
  });

  it("a refused background run (agents.background off) leaves no stray session", async () => {
    const err = sink();
    const code = await runBackgroundSession(
      parseArgs(["run", "--background", "--model", "mock/echo", "do it"]),
      { cwd: () => ws, stderr: err.stream, env: { RYLOW_HOME: home } },
      () => ({ pid: 1 }),
    );
    expect(code).toBe(1);
    const projects = await fs.readdir(path.join(home, "sessions")).catch(() => [] as string[]);
    for (const p of projects) {
      expect(await fs.readdir(path.join(home, "sessions", p))).toEqual([]);
    }
  });

  it("background takes its model from the runtime: --model wins and is recorded", async () => {
    const out = sink();
    const code = await runBackgroundSession(
      parseArgs(["run", "--background", "--allow-background", "--model", "mock/echo", "go"]),
      { cwd: () => ws, stdout: out.stream, env: { RYLOW_HOME: home } },
      () => ({ pid: 4242 }),
    );
    expect(code).toBe(0);
    const projects = await fs.readdir(path.join(home, "sessions"));
    const sessions = await fs.readdir(path.join(home, "sessions", projects[0] ?? ""));
    const events = await fs.readFile(
      path.join(home, "sessions", projects[0] ?? "", sessions[0] ?? "", "events.jsonl"),
      "utf8",
    );
    expect(events).toContain('"model":"mock/echo"');
    expect(events).not.toContain("gpt-4o");
  });
});
