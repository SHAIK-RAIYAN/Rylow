import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SessionStore } from "../src/session/store.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { checkSyntax, writtenPaths } from "../src/tools/syntax-gate.js";

describe("syntax gate", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-syn-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("flags broken JSON, accepts good JSON and unknown types", async () => {
    expect(await checkSyntax("a.json", '{"a": }')).toContain("invalid JSON");
    expect(await checkSyntax("a.json", '{"a": 1}')).toBeUndefined();
    expect(await checkSyntax("tsconfig.json", '{"a": 1,}')).toBeUndefined();
    expect(await checkSyntax("notes.txt", "{{{")).toBeUndefined();
  });

  it("reads written paths from edit and patch arguments", () => {
    expect(writtenPaths("edit_file", { path: "x.ts" })).toEqual(["x.ts"]);
    expect(
      writtenPaths("apply_patch", { patch: "*** Begin Patch\n*** Update File: a/b.ts\n@@\n" }),
    ).toEqual(["a/b.ts"]);
    // A unified diff names each file twice (old and new); it is checked once.
    expect(
      writtenPaths("apply_patch", { patch: "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b" }),
    ).toEqual(["x.ts"]);
  });

  it("appends the problem to the tool result", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "write_file",
        description: "x",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.unknown(),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (a) => {
        const input = a as { path: string; content: string };
        await fs.writeFile(path.join(dir, input.path), input.content);
        return { ok: true, data: "written" };
      },
    });
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const [res] = await new ToolExecutor(registry).executeAll(
      [
        {
          callId: "c",
          name: "write_file",
          args: { path: "data.json", content: "{oops" },
          risk: "R1",
          concurrencySafe: false,
        },
      ],
      session,
      dir,
      new AbortController().signal,
    );
    expect(res?.ok).toBe(true);
    expect(res?.content).toContain("SYNTAX_CHECK");
    expect(res?.content).toContain("data.json: invalid JSON");
  });
});
