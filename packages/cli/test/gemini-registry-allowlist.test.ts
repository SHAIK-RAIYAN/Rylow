import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { buildGeminiRequest } from "@rylow/ai";
import type { SessionStore } from "@rylow/core";
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from "@rylow/protocol";
import { createFakeMcpServerScript } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolRegistry } from "../src/runtime/tools.js";

// Gemini rejects any schema field outside its OpenAPI subset with a 400 that
// lists every offender ("Unknown name ... Cannot find field"). Allow-list the
// documented fields instead of black-listing the ones we have seen, and run
// it over the FULL runtime registry (built-ins + web + lsp + agents + MCP).

const ALLOWED = new Set([
  "type",
  "format",
  "title",
  "description",
  "nullable",
  "enum",
  "maxItems",
  "minItems",
  "properties",
  "required",
  "minLength",
  "maxLength",
  "pattern",
  "anyOf",
  "items",
  "minimum",
  "maximum",
]);

/** Every violation found anywhere inside one parameters schema. */
function violations(schema: unknown, at: string): string[] {
  if (Array.isArray(schema)) return schema.flatMap((v, i) => violations(v, `${at}[${i}]`));
  if (!schema || typeof schema !== "object") return [];
  const node = schema as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(node)) {
    if (!ALLOWED.has(key)) out.push(`${at}: unsupported keyword "${key}"`);
  }
  // Gemini rejects OBJECT schemas without properties.
  if (node.type === "object") {
    const props = node.properties;
    if (!props || typeof props !== "object" || Object.keys(props).length === 0) {
      out.push(`${at}: type "object" has no properties`);
    }
  }
  if (node.type === "array" && node.items === undefined) {
    out.push(`${at}: type "array" has no items`);
  }
  if (node.properties && typeof node.properties === "object") {
    for (const [name, sub] of Object.entries(node.properties)) {
      out.push(...violations(sub, `${at}.${name}`));
    }
  }
  if (node.items) out.push(...violations(node.items, `${at}[]`));
  if (Array.isArray(node.anyOf)) out.push(...violations(node.anyOf, `${at}.anyOf`));
  return out;
}

let dir: string;
const disposers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-gem-"));
});
afterEach(async () => {
  for (const d of disposers.splice(0)) await d();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("every runtime tool schema is valid for Gemini", () => {
  it("full registry, including MCP tools, passes the Gemini field allow-list", async () => {
    const script = await createFakeMcpServerScript(path.join(dir, "fake-mcp.mjs"));
    const cfg = { type: "stdio", command: process.execPath, args: [script] };
    const settings = settingsSchema.parse({
      ...DEFAULT_SETTINGS,
      mcp: {
        ...DEFAULT_SETTINGS.mcp,
        servers: { fake: cfg },
      },
    }) as Settings;
    const built = await createToolRegistry({
      workspaceRoot: dir,
      settings,
      session: {} as SessionStore,
      onWarning: () => {},
      mcpStartTimeoutMs: 15_000,
    });
    disposers.push(built.dispose);

    const specs = built.registry.toToolSpecs();
    expect(specs.length).toBeGreaterThan(20);

    const { body } = buildGeminiRequest({
      model: {
        id: "gemini-3.8-flash",
        name: "Gemini",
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
    const bad = decls.flatMap((d) => violations(d.parameters, d.name));
    expect(bad).toEqual([]);
  });
});
