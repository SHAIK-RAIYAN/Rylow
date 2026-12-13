import { describe, expect, it } from "vitest";
import { geminiFunctionParameters } from "../src/codecs/google-genai.js";

// Gemini rejects an OBJECT schema without `properties`, so free-form maps and
// parameterless tools must be pruned or omitted rather than sent as-is.

describe("geminiFunctionParameters", () => {
  it("omits parameters for a tool with no fields", () => {
    expect(
      geminiFunctionParameters({ type: "object", properties: {}, additionalProperties: false }),
    ).toEqual({ usable: true });
    expect(geminiFunctionParameters({ type: "object" })).toEqual({ usable: true });
  });

  it("drops an optional free-form map field", () => {
    const r = geminiFunctionParameters({
      type: "object",
      properties: {
        command: { type: "string" },
        env: { type: "object", propertyNames: { type: "string" }, additionalProperties: {} },
      },
      required: ["command"],
    });
    expect(r).toEqual({
      usable: true,
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    });
  });

  it("omits parameters when every field was an optional free-form map", () => {
    expect(
      geminiFunctionParameters({
        type: "object",
        properties: { env: { type: "object", additionalProperties: {} } },
      }),
    ).toEqual({ usable: true });
  });

  it("marks a tool unusable when a required field is a free-form map", () => {
    const r = geminiFunctionParameters({
      type: "object",
      properties: {
        calls: {
          type: "array",
          items: {
            type: "object",
            properties: { tool: { type: "string" }, input: { type: "object" } },
            required: ["tool", "input"],
          },
        },
      },
      required: ["calls"],
    });
    expect(r).toEqual({ usable: false });
  });

  it("keeps ordinary nested objects and arrays intact", () => {
    const schema = {
      type: "object",
      properties: {
        edits: {
          type: "array",
          items: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        },
      },
      required: ["edits"],
    };
    expect(geminiFunctionParameters(schema)).toEqual({ usable: true, parameters: schema });
  });
});
