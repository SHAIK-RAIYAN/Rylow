/**
 * Tool input schema cleanup for MCP tools. Servers send arbitrary JSON Schema;
 * `normalizeMcpSchema` is the shared first step the bridge applies to every MCP tool. The
 * per-protocol rewrites (OpenAI strict, Gemini subset) run in the `ai` codecs
 * (packages/ai/src/tool-schema.ts); integrations cannot import `ai`, so this step has its own copy.
 */

export type JsonSchema = Record<string, unknown>;

const MAX_DEPTH = 12;
const MAX_REF_EXPANSIONS = 200;

function isObj(v: unknown): v is JsonSchema {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Resolves a local pointer such as #/$defs/Name or #/definitions/Name. */
function resolvePointer(root: JsonSchema, ref: string): JsonSchema | undefined {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObj(cur)) return undefined;
    cur = cur[key];
  }
  return isObj(cur) ? cur : undefined;
}

const STRUCTURAL_MAPS = ["properties", "patternProperties", "$defs", "definitions"] as const;

/**
 * Shared cleanup: inlines local $ref (cycles and deep trees become a plain object),
 * drops $schema/$id/$comment/$defs, makes sure the root is an object schema.
 */
export function normalizeMcpSchema(input: unknown): JsonSchema {
  const root: JsonSchema = isObj(input) ? input : { type: "object" };
  let expansions = 0;

  const walk = (node: unknown, depth: number, stack: string[]): unknown => {
    if (Array.isArray(node)) return node.map((n) => walk(n, depth + 1, stack));
    if (!isObj(node)) return node;
    if (typeof node.$ref === "string") {
      const ref = node.$ref;
      const target = resolvePointer(root, ref);
      if (
        !target ||
        stack.includes(ref) ||
        depth > MAX_DEPTH ||
        ++expansions > MAX_REF_EXPANSIONS
      ) {
        // Unknown, cyclic or too large: fall back to "any object".
        const description =
          typeof node.description === "string" ? { description: node.description } : {};
        return { type: "object", ...description };
      }
      const { $ref: _drop, ...siblings } = node;
      return walk({ ...target, ...siblings }, depth + 1, [...stack, ref]);
    }
    const out: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) {
      if (
        k === "$schema" ||
        k === "$id" ||
        k === "$comment" ||
        k === "$defs" ||
        k === "definitions"
      ) {
        continue;
      }
      if ((STRUCTURAL_MAPS as readonly string[]).includes(k) && isObj(v)) {
        const map: JsonSchema = {};
        for (const [name, sub] of Object.entries(v)) map[name] = walk(sub, depth + 1, stack);
        out[k] = map;
      } else if (depth > MAX_DEPTH && (k === "properties" || k === "items")) {
        // Too deep to send: leave the key out.
      } else {
        out[k] = walk(v, depth + 1, stack);
      }
    }
    return out;
  };

  const result = walk(root, 0, []) as JsonSchema;
  if (result.type !== "object") {
    // The API needs an object at the root; wrap anything else.
    return result.type === undefined && isObj(result.properties)
      ? { ...result, type: "object" }
      : { type: "object", properties: { value: result }, required: ["value"] };
  }
  if (!isObj(result.properties)) result.properties = {};
  return result;
}
