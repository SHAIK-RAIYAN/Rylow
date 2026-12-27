import { describe, expect, it } from "vitest";
import { buildAnthropicRequest } from "../src/codecs/anthropic-messages.js";
import { buildGeminiRequest, geminiFunctionParameters } from "../src/codecs/google-genai.js";
import { buildOpenAIChatRequest } from "../src/codecs/openai-chat.js";
import { buildOpenAIResponsesRequest } from "../src/codecs/openai-responses.js";
import {
  normalizeToolSchema,
  openAIToolParameters,
  sanitizeForAnthropic,
  sanitizeForGemini,
  sanitizeForOpenAI,
  sanitizeToolSchemaFor,
} from "../src/tool-schema.js";
import type { ModelInfo, NormalizedRequest } from "../src/types.js";

const withRefs = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  properties: {
    path: { type: "string", pattern: "^/", minLength: 1 },
    mode: { $ref: "#/$defs/Mode" },
    opts: { type: ["object", "null"], properties: { deep: { type: "boolean" } } },
    tags: { type: "array", items: { type: "string" }, maxItems: 3 },
    when: { type: "string", format: "date" },
    kind: { const: "file" },
    pick: { oneOf: [{ type: "string" }, { type: "number" }] },
    maybe: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["path"],
  additionalProperties: false,
  $defs: { Mode: { type: "string", enum: ["r", "w"] } },
};

describe("normalizeToolSchema", () => {
  it("inlines $ref, drops $defs/$schema, handles cycles and non-object roots", () => {
    const n = normalizeToolSchema(withRefs);
    expect(JSON.stringify(n)).not.toContain("$ref");
    expect(n.$defs).toBeUndefined();
    expect(n.$schema).toBeUndefined();
    expect((n.properties as Record<string, unknown>).mode).toEqual({
      type: "string",
      enum: ["r", "w"],
    });

    const cyclic = normalizeToolSchema({
      type: "object",
      properties: { node: { $ref: "#/$defs/N" } },
      $defs: { N: { type: "object", properties: { next: { $ref: "#/$defs/N" } } } },
    });
    expect(JSON.stringify(cyclic)).not.toContain("$ref");

    expect(normalizeToolSchema({ type: "string" })).toMatchObject({
      type: "object",
      required: ["value"],
    });
    expect(normalizeToolSchema(undefined)).toEqual({ type: "object", properties: {} });
  });
});

describe("sanitizeForOpenAI", () => {
  it("makes every property required, optionals nullable, no validation keywords", () => {
    const { schema, strict } = sanitizeForOpenAI(withRefs);
    expect(strict).toBe(true);
    const props = schema.properties as Record<string, Record<string, unknown>>;
    expect(schema.required).toEqual(Object.keys(props));
    expect(schema.additionalProperties).toBe(false);
    expect(props.path).toEqual({ type: "string" }); // required: stays plain, keywords gone
    expect(props.tags?.type).toEqual(["array", "null"]);
    expect(props.tags).not.toHaveProperty("maxItems");
    expect(props.when).not.toHaveProperty("format");
    expect(props.pick).toHaveProperty("anyOf");
    const opts = props.opts as { type: unknown; properties: Record<string, unknown> };
    // optional and already nullable: collapsed, then made nullable once
    expect(opts.type).toEqual(["object", "null"]);
  });

  it("an open map is not strict", () => {
    const r = sanitizeForOpenAI({
      type: "object",
      properties: { env: { type: "object", additionalProperties: { type: "string" } } },
    });
    expect(r.strict).toBe(false);
  });
});

describe("sanitizeForGemini", () => {
  it("applies the OpenAPI subset: const, unions, oneOf, allOf, formats, additionalProperties", () => {
    const s = sanitizeForGemini({
      ...withRefs,
      properties: {
        ...withRefs.properties,
        merged: { allOf: [{ type: "object", properties: { a: { type: "string" } } }] },
      },
    });
    const p = s.properties as Record<string, Record<string, unknown>>;
    expect(s).not.toHaveProperty("additionalProperties");
    expect(p.path).not.toHaveProperty("pattern");
    expect(p.when).not.toHaveProperty("format");
    expect(p.kind).toMatchObject({ enum: ["file"] });
    expect(p.opts).toMatchObject({ type: "object", nullable: true });
    expect(p.maybe).toMatchObject({ type: "string", nullable: true });
    expect(p.pick).toHaveProperty("anyOf");
    expect(p.pick).not.toHaveProperty("oneOf");
    expect(p.merged).toMatchObject({ type: "object" });
    expect(p.merged).not.toHaveProperty("allOf");
  });

  it("keeps date-time and enum formats", () => {
    const s = sanitizeForGemini({
      type: "object",
      properties: { t: { type: "string", format: "date-time" } },
    });
    expect((s.properties as Record<string, unknown>).t).toMatchObject({ format: "date-time" });
  });
});

describe("sanitizeForAnthropic and dispatch", () => {
  it("returns an object root with refs inlined", () => {
    const s = sanitizeForAnthropic(withRefs);
    expect(s.type).toBe("object");
    expect(JSON.stringify(s)).not.toContain("$ref");
    expect(sanitizeToolSchemaFor("anthropic", withRefs)).toEqual(s);
    expect(sanitizeToolSchemaFor("openai", withRefs).additionalProperties).toBe(false);
    expect(sanitizeToolSchemaFor("gemini", withRefs)).not.toHaveProperty("additionalProperties");
  });
});

describe("codecs sanitize every tool schema", () => {
  const model = (family: ModelInfo["family"], provider: string): ModelInfo => ({
    id: "m",
    name: "m",
    provider,
    family,
    contextWindow: 1,
    maxOutput: 1,
    caps: { tools: true, parallelTools: true, reasoning: false },
  });
  const req = (m: ModelInfo, strict?: boolean): NormalizedRequest =>
    ({
      model: m,
      system: [],
      messages: [{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [{ name: "t", description: "d", inputSchema: withRefs, strict }],
      toolChoice: "auto",
      maxOutputTokens: 100,
      metadata: { sessionId: "s", agentId: "main", role: "main" },
    }) as NormalizedRequest;

  it("openai chat and responses: refs inlined; strict only when asked and possible", () => {
    const chat = buildOpenAIChatRequest(req(model("openai-chat", "openai")), {});
    const params = chat.tools?.[0]?.function.parameters as Record<string, unknown>;
    expect(JSON.stringify(params)).not.toContain("$ref");
    // not strict: optional properties stay optional
    expect(params.required).toEqual(["path"]);

    const strictChat = buildOpenAIChatRequest(req(model("openai-chat", "openai"), true), {});
    expect(strictChat.tools?.[0]?.function.strict).toBe(true);
    expect(
      (strictChat.tools?.[0]?.function.parameters as Record<string, unknown> | undefined)
        ?.additionalProperties,
    ).toBe(false);

    const resp = buildOpenAIResponsesRequest(req(model("openai-responses", "openai")), {});
    expect(resp.tools?.[0]?.strict).toBe(false);
    expect(JSON.stringify(resp.tools?.[0]?.parameters)).not.toContain("$ref");
    expect(
      buildOpenAIResponsesRequest(req(model("openai-responses", "openai"), true), {}).tools?.[0]
        ?.strict,
    ).toBe(true);
  });

  it("strict requested on an open map falls back to non-strict", () => {
    const r = openAIToolParameters({
      inputSchema: {
        type: "object",
        properties: { e: { type: "object", additionalProperties: true } },
      },
      strict: true,
    });
    expect(r.strict).toBe(false);
  });

  it("anthropic: input_schema has no $ref and an object root", () => {
    const p = buildAnthropicRequest(req(model("anthropic-messages", "anthropic")));
    expect(JSON.stringify(p.tools?.[0]?.input_schema)).not.toContain("$ref");
    expect(p.tools?.[0]?.input_schema.type).toBe("object");
  });

  it("gemini: $ref resolved instead of leaving an untyped property", () => {
    const { usable, parameters } = geminiFunctionParameters(withRefs);
    expect(usable).toBe(true);
    expect((parameters?.properties as Record<string, unknown> | undefined)?.mode).toMatchObject({
      type: "string",
      enum: ["r", "w"],
    });
    const body = buildGeminiRequest(req(model("google-genai", "google"))).body;
    expect(JSON.stringify(body.tools)).not.toContain("$ref");
  });
});
