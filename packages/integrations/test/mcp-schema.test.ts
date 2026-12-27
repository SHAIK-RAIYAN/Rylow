import { describe, expect, it } from "vitest";
import { normalizeMcpSchema } from "../src/mcp/schema.js";

// Shapes seen in the official GitHub, filesystem and postgres MCP servers.
const githubCreateIssue = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  additionalProperties: false,
  properties: {
    owner: { type: "string", description: "Repo owner" },
    repo: { type: "string" },
    title: { type: "string", minLength: 1 },
    labels: { type: "array", items: { type: "string" } },
    assignees: { type: ["array", "null"], items: { type: "string" } },
    milestone: { type: "number" },
    state: { type: "string", enum: ["open", "closed"] },
    when: { type: "string", format: "date-time" },
    url: { type: "string", format: "uri", pattern: "^https://" },
  },
  required: ["owner", "repo", "title"],
};

const filesystemReadMultiple = {
  type: "object",
  properties: {
    paths: { type: "array", items: { type: "string" } },
    head: { type: "number", description: "first N lines" },
  },
  required: ["paths"],
  $schema: "http://json-schema.org/draft-07/schema#",
};

const postgresQuery = {
  type: "object",
  properties: { sql: { type: "string" } },
  required: ["sql"],
};

const withRefs = {
  type: "object",
  properties: {
    edit: { $ref: "#/$defs/Edit" },
    edits: { type: "array", items: { $ref: "#/$defs/Edit" } },
    node: { $ref: "#/$defs/Node" },
  },
  $defs: {
    Edit: {
      type: "object",
      properties: { oldText: { type: "string" }, newText: { type: "string" } },
      required: ["oldText", "newText"],
    },
    Node: { type: "object", properties: { child: { $ref: "#/$defs/Node" } } },
  },
};

const hasKey = (v: unknown, key: string): boolean =>
  JSON.stringify(v, (k, val) => (k === key ? "__FOUND__" : val)).includes("__FOUND__");

describe("B7: MCP schema cleanup", () => {
  it("inlines refs, survives cycles, drops $schema and $defs", () => {
    const out = normalizeMcpSchema(withRefs);
    expect(hasKey(out, "$ref")).toBe(false);
    expect(hasKey(out, "$defs")).toBe(false);
    expect(JSON.stringify(out)).toContain("oldText");
    const props = out.properties as Record<string, { type: string }>;
    expect(props.node?.type).toBe("object");
  });

  it("wraps a non-object root and fills in empty properties", () => {
    expect(normalizeMcpSchema({ type: "string" }).type).toBe("object");
    expect(normalizeMcpSchema(undefined)).toEqual({ type: "object", properties: {} });
    expect(normalizeMcpSchema(postgresQuery)).toEqual(postgresQuery);
    expect(hasKey(normalizeMcpSchema(filesystemReadMultiple), "$schema")).toBe(false);
  });

  it("keeps a plain object schema intact apart from $schema", () => {
    const out = normalizeMcpSchema(githubCreateIssue);
    expect(hasKey(out, "$schema")).toBe(false);
    expect(out.required).toEqual(["owner", "repo", "title"]);
    expect((out.properties as Record<string, unknown>).title).toEqual({
      type: "string",
      minLength: 1,
    });
  });
});
