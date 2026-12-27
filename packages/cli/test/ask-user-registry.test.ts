import { describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../src/runtime/tools.js";

const ctx = (): never =>
  ({ session: {}, signal: new AbortController().signal, callId: "c1", projectRoot: "." }) as never;

describe("ask_user in the tool registry (UX2-I09)", () => {
  it("is registered, read-only, and advertised to the model with 2-4 options", () => {
    const registry = createDefaultToolRegistry();
    const tool = registry.get("ask_user");
    expect(tool?.contract.risk).toBe("R0");
    const spec = registry.toToolSpecs().find((s) => s.name === "ask_user");
    expect(spec).toBeDefined();
    const schema = JSON.stringify(spec);
    expect(schema).toContain("options");
    expect(schema).toContain("multiSelect");
  });

  it("asks through the injected handler", async () => {
    let asked: string | undefined;
    const registry = createDefaultToolRegistry({
      askUser: async (q) => {
        asked = q.question;
        return { answers: [q.options[1]?.label ?? ""] };
      },
    });
    const tool = registry.get("ask_user");
    const parsed = tool?.contract.inputSchema.parse({
      question: "Pick one",
      options: [{ label: "A" }, { label: "B" }],
    });
    const res = await tool?.execute(parsed, ctx());
    expect(asked).toBe("Pick one");
    expect(res).toEqual({ ok: true, data: { status: "answered", answers: ["B"] } });
  });

  it("without a handler (headless) the question is skipped, not failed", async () => {
    const tool = createDefaultToolRegistry().get("ask_user");
    const parsed = tool?.contract.inputSchema.parse({
      question: "Pick one",
      options: [{ label: "A" }, { label: "B" }],
    });
    const res = await tool?.execute(parsed, ctx());
    expect(res?.ok).toBe(true);
    expect((res?.data as { status: string } | undefined)?.status).toBe("skipped");
  });
});
