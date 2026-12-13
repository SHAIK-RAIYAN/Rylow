import { defineToolContract } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SessionStore } from "../src/session/store.js";
import { capToolOutput, TOOL_OUTPUT_INLINE_LIMIT, ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";

/** In-memory stand-in for the session artifact store. */
function fakeSession() {
  const artifacts = new Map<string, Buffer>();
  return {
    artifacts,
    async saveArtifact(content: Buffer | string) {
      const id = `sha256:${String(artifacts.size).padStart(64, "0")}`;
      artifacts.set(id, Buffer.from(content));
      return id;
    },
    async readArtifact(id: string) {
      const buf = artifacts.get(id);
      if (!buf) throw new Error("missing");
      return buf;
    },
  };
}

describe("generic tool output cap (P07-T08)", () => {
  it("leaves small output untouched", async () => {
    const session = fakeSession();
    const res = await capToolOutput("small", session);
    expect(res).toEqual({ content: "small" });
    expect(session.artifacts.size).toBe(0);
  });

  it("saves big output as an artifact and keeps head and tail inline", async () => {
    const session = fakeSession();
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    expect(Buffer.byteLength(lines)).toBeGreaterThan(TOOL_OUTPUT_INLINE_LIMIT);
    const res = await capToolOutput(lines, session);
    expect(res.artifactId).toBeDefined();
    expect(res.content.length).toBeLessThan(17 * 1024 + 300);
    expect(res.content.startsWith("line 0\n")).toBe(true);
    expect(res.content.endsWith("line 4999")).toBe(true);
    expect(res.content).toContain(`artifact ${res.artifactId}`);
    expect(session.artifacts.get(res.artifactId as string)?.toString()).toBe(lines);
  });

  it("the executor caps every tool's result", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "noisy",
        description: "prints a lot",
        inputSchema: z.object({}),
        outputSchema: z.string(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => ({ ok: true, data: "x".repeat(100_000) }),
    });
    const session = fakeSession();
    const [result] = await new ToolExecutor(registry).executeAll(
      [{ callId: "c1", name: "noisy", args: {}, risk: "R0", concurrencySafe: true }],
      session as unknown as SessionStore,
      process.cwd(),
      new AbortController().signal,
    );
    expect(result?.artifactId).toMatch(/^sha256:/);
    expect(result?.content.length).toBeLessThan(20_000);
  });
});
