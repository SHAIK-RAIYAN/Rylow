import { buildGeminiRequest, sanitizeSchemaForGemini } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";

// P06-T07: every Gemini request with tools returned 400 because zod emits
// JSON Schema keywords Gemini's function `parameters` subset rejects.

const FORBIDDEN = [
  "$schema",
  "additionalProperties",
  "propertyNames",
  "default",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "$ref",
  "$defs",
  "examples",
  "const",
];

/** Every key used anywhere inside a schema, with its path. */
function keysDeep(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => keysDeep(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    out.push(`${path}.${k}`);
    // Property names are user-defined, not schema keywords.
    if (k === "properties" && v && typeof v === "object") {
      for (const [name, sub] of Object.entries(v))
        out.push(...keysDeep(sub, `${path}.${k}.${name}`));
    } else {
      out.push(...keysDeep(v, `${path}.${k}`));
    }
  }
  return out;
}
const offending = (schema: unknown) =>
  keysDeep(schema).filter((p) => FORBIDDEN.includes(p.slice(p.lastIndexOf(".") + 1)));

describe("tool schemas for Gemini (P06-T07)", () => {
  const specs = createDefaultToolRegistry().toToolSpecs();

  it("no tool spec carries a $schema anywhere", () => {
    expect(specs.length).toBeGreaterThan(0);
    expect(JSON.stringify(specs)).not.toContain('"$schema"');
  });

  it("the shell tool schema has no Gemini-forbidden keys after sanitizing", () => {
    const shell = specs.find((s) => s.name === "shell");
    expect(shell).toBeDefined();
    expect(offending(sanitizeSchemaForGemini(shell?.inputSchema))).toEqual([]);
  });

  it("every encoded Gemini function declaration is clean", () => {
    const { body } = buildGeminiRequest({
      model: {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        provider: "google",
        family: "google-genai",
        contextWindow: 1_000_000,
        maxOutput: 65_536,
        caps: { tools: true, parallelTools: true, reasoning: true },
      },
      system: [],
      messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: specs,
      toolChoice: "auto",
      maxOutputTokens: 1024,
      metadata: { sessionId: "s", agentId: "main", role: "main" },
    });
    const decls = body.tools?.[0]?.functionDeclarations ?? [];
    // batch needs a required free-form object Gemini cannot express, so it is
    // left out of the request instead of failing every call with a 400.
    const declared = new Set(decls.map((d) => d.name));
    expect(specs.map((s) => s.name).filter((n) => !declared.has(n))).toEqual(["batch"]);
    for (const d of decls) expect(offending(d.parameters)).toEqual([]);
  });

  it("sanitizes the keyword forms zod emits", () => {
    expect(
      sanitizeSchemaForGemini({
        $schema: "x",
        type: "object",
        additionalProperties: false,
        properties: {
          mode: { const: "fast" },
          n: { type: "integer", minimum: -9007199254740991, maximum: 10, default: 1 },
          paths: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
          default: { type: "string" },
        },
      }),
    ).toEqual({
      type: "object",
      properties: {
        mode: { enum: ["fast"] },
        n: { type: "integer", maximum: 10 },
        paths: { type: "string" },
        default: { type: "string" },
      },
    });
  });
});
