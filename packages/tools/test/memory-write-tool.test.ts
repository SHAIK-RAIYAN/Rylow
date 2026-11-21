import { describe, expect, it } from "vitest";
import { executeMemoryWrite, memoryWriteContract } from "../src/index.js";

describe("memory_write Tool (M2-T12)", () => {
  it("defines canonical contract with R1 risk and concurrencySafe false", () => {
    expect(memoryWriteContract.name).toBe("memory_write");
    expect(memoryWriteContract.risk).toBe("R1");
    expect(memoryWriteContract.concurrencySafe).toBe(false);
  });

  it("proposes memory fact and delegates to handler", async () => {
    let handlerCalled = false;
    const res = await executeMemoryWrite(
      {
        kind: "convention",
        text: "Always use strict TypeScript types",
        sources: ["packages/core/src/index.ts:1-10"],
      },
      {
        proposeFact: async (inp) => {
          handlerCalled = true;
          expect(inp.text).toBe("Always use strict TypeScript types");
          return {
            id: "mf_test_123",
            status: "proposed",
          };
        },
      },
    );

    expect(handlerCalled).toBe(true);
    expect(res.ok).toBe(true);
    expect(res.data?.id).toBe("mf_test_123");
    expect(res.data?.status).toBe("proposed");
  });

  it("handles fallback proposal when no handler is provided", async () => {
    const res = await executeMemoryWrite({
      kind: "gotcha",
      text: "Node.js SQLite requires Node 22.19+",
      sources: [],
    });

    expect(res.ok).toBe(true);
    expect(res.data?.id).toMatch(/^mf_/);
    expect(res.data?.status).toBe("proposed");
  });
});
