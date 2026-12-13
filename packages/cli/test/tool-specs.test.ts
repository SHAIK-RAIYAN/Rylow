import { getShellInfo } from "@rylow/sandbox";
import { describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";

type JsonSchema = {
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
};

/** Paths ("tool.field.[].sub") of every schema property without a description. */
function undescribed(tool: string, schema: JsonSchema, prefix = ""): string[] {
  const missing: string[] = [];
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (!prop.description?.trim()) missing.push(`${tool}.${prefix}${key}`);
    missing.push(...undescribed(tool, prop, `${prefix}${key}.`));
  }
  if (schema.items) missing.push(...undescribed(tool, schema.items, `${prefix}[].`));
  for (const variant of [
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
    ...(schema.allOf ?? []),
  ]) {
    missing.push(...undescribed(tool, variant, prefix));
  }
  return missing;
}

describe("tool specs sent to the model (P03-T05)", () => {
  const specs = createDefaultToolRegistry().toToolSpecs();

  it("every tool and every input property has a description", () => {
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) {
      expect(spec.description.trim(), spec.name).not.toBe("");
    }
    const missing = specs.flatMap((s) => undescribed(s.name, s.inputSchema as JsonSchema));
    expect(missing).toEqual([]);
  });

  it("the shell tool names the real shell and marks description as required", () => {
    const shell = specs.find((s) => s.name === "shell");
    const { name } = getShellInfo();
    const label =
      name === "pwsh"
        ? "PowerShell 7 (pwsh)"
        : name === "powershell"
          ? "Windows PowerShell 5.1"
          : name;
    expect(shell?.description).toContain(`Runs a command in ${label}`);
    const props = ((shell?.inputSchema ?? {}) as JsonSchema).properties ?? {};
    expect(props.command?.description).toContain(label);
    expect(props.description?.description).toMatch(/^REQUIRED\./);
    expect(((shell?.inputSchema ?? {}) as { required?: string[] }).required).toContain(
      "description",
    );
  });

  it("edit_file explains how to copy old text", () => {
    const edit = specs.find((s) => s.name === "edit_file");
    const edits = ((edit?.inputSchema ?? {}) as JsonSchema).properties?.edits;
    expect(edits?.items?.properties?.old?.description).toContain(
      "WITHOUT read_file line-number prefixes",
    );
  });
});
