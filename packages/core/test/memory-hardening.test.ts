import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectMemoryManager } from "../src/memory/manager.js";

describe("memory store hardening (UX3-B2)", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mem2-"));
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const user = { by: "user" as const };

  it("keeps unreadable lines verbatim when a fact is saved", async () => {
    const first = await ProjectMemoryManager.proposeFact(tmp, {
      kind: "convention",
      text: "first",
      source: user,
    });
    const p = ProjectMemoryManager.getFactsPath(tmp);
    await fs.appendFile(p, '{"id":"future","from":"a newer schema"}\nnot json at all\n');
    await ProjectMemoryManager.proposeFact(tmp, {
      kind: "convention",
      text: "second",
      source: user,
    });
    const raw = await fs.readFile(p, "utf8");
    expect(raw).toContain('"from":"a newer schema"');
    expect(raw).toContain("not json at all");
    expect(raw).toContain(first.fact.id);
  });

  it("serializes concurrent saves without losing facts", async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        ProjectMemoryManager.proposeFact(tmp, { kind: "command", text: `cmd ${i}`, source: user }),
      ),
    );
    expect(await ProjectMemoryManager.loadFacts(tmp)).toHaveLength(12);
  });

  it("rejects over-long text with a clear error and writes nothing", async () => {
    await expect(
      ProjectMemoryManager.proposeFact(tmp, {
        kind: "gotcha",
        text: "x".repeat(1001),
        source: user,
      }),
    ).rejects.toThrow("MEMORY_TOO_LONG");
    expect(await ProjectMemoryManager.loadFacts(tmp)).toHaveLength(0);
  });

  it("allows ordinary words like token and secret but blocks real credential shapes", async () => {
    await ProjectMemoryManager.proposeFact(tmp, {
      kind: "convention",
      text: "Use estimateTokens for token budgets and never commit secrets",
      source: user,
    });
    for (const bad of [
      "key AKIAABCDEFGHIJKLMNOP",
      "slack xoxb-1234567890-abcdefghij",
      "API_KEY=abcdef1234567890zz",
      "-----BEGIN RSA PRIVATE KEY-----",
      // A made-up token, assembled at runtime so secret scanners do not flag the fixture.
      `jwt ${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abcdefghijk"].join(".")}`,
    ]) {
      await expect(
        ProjectMemoryManager.proposeFact(tmp, { kind: "gotcha", text: bad, source: user }),
      ).rejects.toThrow("MEMORY_SECRET_REJECTED");
    }
  });

  it("accepts only proposed facts and adds one decision entry", async () => {
    const res = await ProjectMemoryManager.proposeFact(tmp, {
      kind: "decision",
      text: "Use SQLite",
      source: { by: "model" },
    });
    await ProjectMemoryManager.acceptFact(tmp, res.fact.id);
    await expect(ProjectMemoryManager.acceptFact(tmp, res.fact.id)).rejects.toThrow(
      "only a proposed",
    );
    const decisions = await ProjectMemoryManager.loadDecisions(tmp);
    expect(decisions.match(/## D-/g)).toHaveLength(1);
  });

  it("drops anchors outside the workspace and secret files", async () => {
    await fs.writeFile(path.join(tmp, ".env"), "A=1");
    await fs.writeFile(path.join(tmp, "ok.ts"), "x");
    const outside = path.join(os.tmpdir(), `rylow-outside-anchor-${process.pid}.txt`);
    await fs.writeFile(outside, "y");
    try {
      const res = await ProjectMemoryManager.proposeFact(tmp, {
        kind: "gotcha",
        text: "anchored",
        source: user,
        anchors: [{ path: ".env" }, { path: outside }, { path: "ok.ts" }],
      });
      expect(res.fact.anchors.map((a) => a.path)).toEqual(["ok.ts"]);
    } finally {
      await fs.rm(outside, { force: true });
    }
  });
});
