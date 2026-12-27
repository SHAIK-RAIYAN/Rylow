import { defineToolContract } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SessionStore } from "../src/session/store.js";
import { capToolOutput, ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";

function fakeSession() {
  const artifacts = new Map<string, Buffer>();
  return {
    artifacts,
    async saveArtifact(content: Buffer | string) {
      const id = `sha256:${String(artifacts.size).padStart(64, "0")}`;
      artifacts.set(id, Buffer.from(content));
      return id;
    },
  };
}

async function run(registry: ToolRegistry, name: string, session = fakeSession()) {
  const executor = new ToolExecutor(registry);
  const [res] = await executor.executeAll(
    [{ callId: "c1", name, args: {}, risk: "R0", concurrencySafe: true }],
    session as unknown as SessionStore,
    "/tmp",
    new AbortController().signal,
  );
  return { res, session };
}

const baseContract = {
  description: "d",
  inputSchema: z.object({}),
  risk: "R0" as const,
  concurrencySafe: true,
};

describe("tool render() contract (B4 G1)", () => {
  it("sends render().modelText instead of JSON and keeps the summary", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        ...baseContract,
        name: "texty",
        outputSchema: z.object({ a: z.number() }),
        render: (d) => ({ modelText: `value is ${d.a}`, summary: "one line" }),
      }),
      execute: async () => ({ ok: true, data: { a: 7 } }),
    });
    const { res } = await run(registry, "texty");
    expect(res?.content).toBe("value is 7");
    expect(res?.summary).toBe("one line");
  });

  it("falls back to JSON when render throws", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        ...baseContract,
        name: "bad",
        outputSchema: z.object({ a: z.number() }),
        render: () => {
          throw new Error("nope");
        },
      }),
      execute: async () => ({ ok: true, data: { a: 1 } }),
    });
    const { res } = await run(registry, "bad");
    expect(res?.ok).toBe(true);
    expect(res?.content).toBe('{"a":1}');
  });

  it("a rendered big result is cut as text, never as broken JSON, and spilled whole", async () => {
    const registry = new ToolRegistry();
    const big = Array.from({ length: 6000 }, (_, i) => `row ${i}`).join("\n");
    registry.register({
      contract: defineToolContract({
        ...baseContract,
        name: "big",
        outputSchema: z.object({ out: z.string() }),
        render: (d) => ({ modelText: `exit 0\n${d.out}` }),
      }),
      execute: async () => ({ ok: true, data: { out: big } }),
    });
    const { res, session } = await run(registry, "big");
    expect(res?.artifactId).toBeDefined();
    expect(res?.content.startsWith("exit 0\nrow 0")).toBe(true);
    expect(res?.content.endsWith("row 5999")).toBe(true);
    expect(() => JSON.parse(res?.content ?? "")).toThrow();
    expect(session.artifacts.get(res?.artifactId as string)?.toString()).toBe(`exit 0\n${big}`);
  });
});

describe("capToolOutput budget (B4)", () => {
  it("keeps 30% head and 70% tail and says how to page the middle", async () => {
    const session = fakeSession();
    const lines = Array.from({ length: 8000 }, (_, i) => `line ${i}`).join("\n");
    const res = await capToolOutput(lines, session);
    const marker = res.content.indexOf("…[");
    const markerEnd = res.content.indexOf("]…");
    const head = res.content.slice(0, marker);
    const tail = res.content.slice(markerEnd + 3);
    expect(tail.length).toBeGreaterThan(head.length * 1.8);
    expect(res.content).toContain("read_artifact with offset");
  });

  it("never splits a multi-byte character", async () => {
    const session = fakeSession();
    const text = "日本語のテキスト。".repeat(8000);
    const res = await capToolOutput(text, session);
    expect(res.content).not.toContain("�");
  });
});

describe("tool images", () => {
  it("passes a tool's images on next to the text result", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        ...baseContract,
        name: "pic",
        outputSchema: z.object({ note: z.string() }),
        render: (d) => ({ modelText: d.note }),
      }),
      execute: async () => ({
        ok: true,
        data: { note: "image attached" },
        images: [{ mediaType: "image/png", base64: "AAAA" }],
      }),
    });
    const { res } = await run(registry, "pic");
    expect(res?.content).toBe("image attached");
    expect(res?.images).toEqual([{ mediaType: "image/png", base64: "AAAA" }]);
  });
});
