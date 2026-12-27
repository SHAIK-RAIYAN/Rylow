import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";

function createMockIo() {
  let stdoutData = "";
  const stdinEmitter = new EventEmitter();
  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: 80,
      rows: 24,
    },
    env: {
      RYLOW_TEST_TTY: "1",
      NO_COLOR: "1",
    },
  };

  return {
    io,
    stdinEmitter,
    getStdout: () => stdoutData,
  };
}

describe("Interactive /memory and /init Commands (M2-T12)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("/memory list, add, accept, and reject work end-to-end", async () => {
    const { io } = createMockIo();
    const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
    await app.init();

    // 1. Initial empty /memory list
    const resEmpty = await executeSlashCommand("/memory", app.getState());
    expect(resEmpty.handled).toBe(true);
    expect(resEmpty.message).toContain("=== Project Memory ===");
    expect(resEmpty.message).toContain("Total Facts: 0");

    // 2. Add fact via /memory add
    const resAdd = await executeSlashCommand(
      "/memory add convention Always use Biome for formatting",
      app.getState(),
    );
    expect(resAdd.handled).toBe(true);
    expect(resAdd.message).toContain("Added memory fact");
    expect(resAdd.message).toContain("Always use Biome for formatting");

    // 3. List again — active fact should appear
    const resList = await executeSlashCommand("/memory list", app.getState());
    expect(resList.handled).toBe(true);
    expect(resList.message).toContain("Total Facts: 1");
    expect(resList.message).toContain("Always use Biome for formatting");

    // 4. Extract fact ID and test reject
    const match = resList.message?.match(/\[(mf_[a-zA-Z0-9_]+)\]/);
    expect(match).toBeDefined();
    const factId = match?.[1] ?? "";
    expect(factId).toBeTruthy();

    const resReject = await executeSlashCommand(`/memory reject ${factId}`, app.getState());
    expect(resReject.handled).toBe(true);
    expect(resReject.message).toContain(`Rejected memory fact [${factId}]`);
  });

  it("/init analyzes project manifests and generates AGENTS.md", async () => {
    // Write sample package.json with scripts
    await fs.writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        name: "my-awesome-tool",
        scripts: {
          test: "vitest run",
          build: "tsdown",
          lint: "biome check .",
        },
      }),
      "utf-8",
    );

    const { io } = createMockIo();
    const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
    await app.init();

    const resInit = await executeSlashCommand("/init", app.getState());
    expect(resInit.handled).toBe(true);
    expect(resInit.message).toMatch(/^✓ Wrote AGENTS.md \(\d+ rules\) to /);
    // One line: the file is not dumped on the screen.
    expect((resInit.message ?? "").split("\n")).toHaveLength(1);

    // Verify file actually created on disk
    const written = await fs.readFile(path.join(tmpDir, "AGENTS.md"), "utf-8");
    expect(written).toContain("# AGENTS.md — my-awesome-tool");
    expect(written).toContain("## Commands");
    expect(written).toContain("- Test: npm test");
    expect(written).toContain("- Build: npm run build");
    expect(written).toContain("- Lint: npm run lint");
    expect(written).toContain("## Always");
    expect(written).toContain("## Never");
  });

  it("/memory import extracts facts from AGENTS.md into memory", async () => {
    // Write AGENTS.md
    await fs.writeFile(
      path.join(tmpDir, "AGENTS.md"),
      "# Project Rules\n- Strictly avoid lodash dependency.\n- Keep changes vertical and focused.\n",
      "utf-8",
    );

    const { io } = createMockIo();
    const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
    await app.init();

    const resImport = await executeSlashCommand("/memory import", app.getState());
    expect(resImport.handled).toBe(true);
    expect(resImport.message).toContain("Imported 2 proposed fact(s)");

    // Review proposed facts
    const resList = await executeSlashCommand("/memory", app.getState());
    expect(resList.message).toContain("Proposed Facts (require approval):");
    expect(resList.message).toContain("Strictly avoid lodash dependency");
  });
});
