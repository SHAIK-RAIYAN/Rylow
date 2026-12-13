import type { SessionStore } from "@rylow/core";
import { DEFAULT_SETTINGS, defineToolContract, type Settings } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createToolRegistry, wrapIntegrationTool } from "../src/runtime/tools.js";

const session = {} as SessionStore;
const ctx = (signal = new AbortController().signal) =>
  ({ session, signal, callId: "c1", projectRoot: process.cwd() }) as never;

describe("createToolRegistry (P09-T01)", () => {
  it("contains every built-in tool and a dispose hook", async () => {
    const warnings: string[] = [];
    const built = await createToolRegistry({
      workspaceRoot: process.cwd(),
      settings: DEFAULT_SETTINGS as Settings,
      session,
      onWarning: (m) => warnings.push(m),
    });
    const builtin = createDefaultToolRegistry()
      .list()
      .map((t) => t.contract.name);
    const names = built.registry.list().map((t) => t.contract.name);
    for (const n of builtin) expect(names).toContain(n);
    await built.dispose();
    await built.dispose();
  });

  it("wrapIntegrationTool maps returns to ok and throws to error", async () => {
    const contract = defineToolContract({
      name: "x_tool",
      description: "x",
      inputSchema: z.object({ a: z.string() }),
      outputSchema: z.any(),
      risk: "R2",
      concurrencySafe: false,
    });
    const good = wrapIntegrationTool({ contract, execute: async (i) => ({ echoed: i.a }) });
    expect(await good.execute({ a: "hi" }, ctx())).toEqual({ ok: true, data: { echoed: "hi" } });
    expect(good.contract.risk).toBe("R2");
    const bad = wrapIntegrationTool({
      contract,
      execute: async () => {
        throw new Error("boom");
      },
    });
    expect(await bad.execute({ a: "hi" }, ctx())).toEqual({ ok: false, error: "boom" });
  });

  it("a jsonSchema override replaces the zod-derived schema in tool specs", async () => {
    const built = await createToolRegistry({
      workspaceRoot: process.cwd(),
      settings: DEFAULT_SETTINGS as Settings,
      session,
      onWarning: () => {},
    });
    const schema = { type: "object", properties: { text: { type: "string" } } };
    built.registry.register(
      wrapIntegrationTool({
        contract: defineToolContract({
          name: "raw_schema",
          description: "d",
          inputSchema: z.record(z.string(), z.unknown()),
          outputSchema: z.any(),
          risk: "R2",
          concurrencySafe: false,
          jsonSchema: schema,
        }),
        execute: async () => ({}),
      }),
    );
    const spec = built.registry.toToolSpecs().find((s) => s.name === "raw_schema");
    expect(spec?.inputSchema).toEqual(schema);
    await built.dispose();
  });
});
