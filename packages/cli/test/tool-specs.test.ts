import { describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";

function collectPropertiesWithoutDescription(
  schema: unknown,
  pathPrefix: string,
  missing: string[],
): void {
  if (!schema || typeof schema !== "object") return;
  const obj = schema as Record<string, unknown>;

  if (obj.properties && typeof obj.properties === "object") {
    for (const [propName, propSchema] of Object.entries(
      obj.properties as Record<string, unknown>,
    )) {
      const fullPath = `${pathPrefix}.${propName}`;
      const ps = propSchema as Record<string, unknown> | undefined;
      if (!ps || typeof ps.description !== "string" || ps.description.trim().length === 0) {
        missing.push(fullPath);
      }
      collectPropertiesWithoutDescription(ps, fullPath, missing);
    }
  }

  if (obj.items) {
    collectPropertiesWithoutDescription(obj.items, `${pathPrefix}[]`, missing);
  }
}

describe("Tool Descriptions & Schema Clarity (P03-T05)", () => {
  it("gives every property of every registered tool a non-empty description", () => {
    const registry = createDefaultToolRegistry();
    const specs = registry.toToolSpecs();
    expect(specs.length).toBeGreaterThanOrEqual(20);

    const missing: string[] = [];
    for (const spec of specs) {
      expect(spec.description.trim().length).toBeGreaterThan(0);
      collectPropertiesWithoutDescription(spec.inputSchema, spec.name, missing);
    }

    expect(missing).toEqual([]);
  });

  it("builds dynamic shell description mentioning the resolved shell", () => {
    const registry = createDefaultToolRegistry();
    const shellSpec = registry.toToolSpecs().find((s) => s.name === "shell");
    expect(shellSpec).toBeDefined();
    expect(shellSpec?.description).toContain("Runs a command in");
    expect(shellSpec?.description).toContain("Output capped at 30 KB");
    if (process.platform === "win32") {
      expect(shellSpec?.description).toMatch(/PowerShell/);
    }
    const props = (shellSpec?.inputSchema.properties ?? {}) as Record<
      string,
      { description?: string }
    >;
    expect(props.description?.description).toContain("REQUIRED");
  });
});
