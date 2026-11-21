import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  approvalModeSchema,
  CANONICAL_TOOL_NAMES,
  defineToolContract,
  type RiskLevel,
  riskLevelSchema,
  type ToolContract,
  toolDescriptorSchema,
  toolExecutionResultSchema,
} from "../src/tools.js";

describe("Tools module", () => {
  it("validates risk levels and approval modes", () => {
    expect(riskLevelSchema.parse("R0")).toBe("R0");
    expect(riskLevelSchema.parse("R1")).toBe("R1");
    expect(riskLevelSchema.parse("R2")).toBe("R2");
    expect(riskLevelSchema.parse("R3")).toBe("R3");
    expect(() => riskLevelSchema.parse("R4")).toThrow();

    expect(approvalModeSchema.parse("plan")).toBe("plan");
    expect(approvalModeSchema.parse("ask")).toBe("ask");
    expect(approvalModeSchema.parse("auto-edit")).toBe("auto-edit");
    expect(approvalModeSchema.parse("auto")).toBe("auto");
    expect(approvalModeSchema.parse("yolo")).toBe("yolo");
    expect(() => approvalModeSchema.parse("invalid-mode")).toThrow();
  });

  it("defines and validates a ToolContract", () => {
    const inputSchema = z.object({
      path: z.string(),
      lineRange: z.tuple([z.number(), z.number()]).optional(),
    });
    const outputSchema = z.object({ content: z.string(), totalLines: z.number() });

    const contract: ToolContract<
      z.infer<typeof inputSchema>,
      z.infer<typeof outputSchema>
    > = defineToolContract({
      name: "read_file",
      description: "Read file contents within workspace",
      inputSchema,
      outputSchema,
      risk: "R0",
      concurrencySafe: true,
    });

    expect(contract.name).toBe("read_file");
    expect(contract.risk).toBe("R0");
    expect(contract.concurrencySafe).toBe(true);
    expect(contract.inputSchema.parse({ path: "foo.txt" })).toEqual({ path: "foo.txt" });
    expect(contract.outputSchema.parse({ content: "hello", totalLines: 1 })).toEqual({
      content: "hello",
      totalLines: 1,
    });
  });

  it("validates tool descriptors and execution results", () => {
    const descriptor = {
      name: "read_file",
      description: "Read a file",
      risk: "R0" as const,
      concurrencySafe: true,
    };
    expect(toolDescriptorSchema.parse(descriptor)).toEqual(descriptor);

    const execResult = {
      ok: true,
      data: { content: "foo" },
    };
    expect(toolExecutionResultSchema.parse(execResult)).toEqual(execResult);
  });

  it("defines all canonical tools from the specification", () => {
    expect(CANONICAL_TOOL_NAMES.length).toBeGreaterThanOrEqual(40);
    expect(CANONICAL_TOOL_NAMES).toContain("read_file");
    expect(CANONICAL_TOOL_NAMES).toContain("write_file");
    expect(CANONICAL_TOOL_NAMES).toContain("edit_file");
    expect(CANONICAL_TOOL_NAMES).toContain("shell");
    expect(CANONICAL_TOOL_NAMES).toContain("checkpoint");
    expect(CANONICAL_TOOL_NAMES).toContain("delegate");
    expect(CANONICAL_TOOL_NAMES).toContain("recall");
    expect(CANONICAL_TOOL_NAMES).toContain("todo_write");
  });

  it("rejects invalid contracts", () => {
    expect(() =>
      defineToolContract({
        name: "",
        description: "desc",
        inputSchema: z.unknown(),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
    ).toThrow();

    expect(() =>
      defineToolContract({
        name: "test",
        description: "",
        inputSchema: z.unknown(),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
    ).toThrow();

    expect(() =>
      defineToolContract({
        name: "test",
        description: "desc",
        inputSchema: z.unknown(),
        outputSchema: z.unknown(),
        risk: "INVALID" as unknown as RiskLevel,
        concurrencySafe: true,
      }),
    ).toThrow();

    expect(() =>
      defineToolContract({
        name: "test",
        description: "desc",
        inputSchema: z.unknown(),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: "true" as unknown as boolean,
      }),
    ).toThrow();
  });
});
