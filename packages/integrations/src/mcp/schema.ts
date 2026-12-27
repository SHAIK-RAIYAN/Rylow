/**
 * Tool input schema cleanup. MCP servers send arbitrary JSON Schema; each model API accepts
 * only a subset. One function per target. `normalizeMcpSchema` is the shared first step
 * (what every target needs) and is what the bridge applies to every MCP tool.
 */

export type JsonSchema = Record<string, unknown>;
export type SchemaTarget = "openai" | "anthropic" | "gemini";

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

/** type: ["string","null"] -> type: "string" plus nullable (Gemini) or kept as an anyOf (OpenAI). */
function collapseTypeUnion(node: JsonSchema, nullableFlag: boolean): void {
  if (!Array.isArray(node.type)) return;
  const types = node.type.filter((t): t is string => typeof t === "string");
  const nonNull = types.filter((t) => t !== "null");
  if (nonNull.length === 0) {
    node.type = "string";
  } else if (nonNull.length === 1) {
    node.type = nonNull[0];
    if (nullableFlag && types.includes("null")) node.nullable = true;
  } else {
    // Several real types cannot be expressed: take the first, say so in the description.
    node.type = nonNull[0];
    node.description = `${typeof node.description === "string" ? `${node.description} ` : ""}(accepts ${nonNull.join(" or ")})`;
  }
}

/** anyOf/oneOf with one real branch (plus null) collapses to that branch. */
function collapseUnion(node: JsonSchema, key: "anyOf" | "oneOf", nullableFlag: boolean): void {
  const branches = node[key];
  if (!Array.isArray(branches)) return;
  const real = branches.filter((b) => !(isObj(b) && b.type === "null"));
  const hadNull = real.length !== branches.length;
  if (real.length === 1 && isObj(real[0])) {
    delete node[key];
    Object.assign(node, { ...real[0], ...node });
    if (nullableFlag && hadNull) node.nullable = true;
  }
}

function mapChildren(node: JsonSchema, fn: (child: JsonSchema) => JsonSchema): void {
  for (const key of ["properties", "patternProperties"]) {
    const m = node[key];
    if (isObj(m)) for (const k of Object.keys(m)) if (isObj(m[k])) m[k] = fn(m[k] as JsonSchema);
  }
  if (isObj(node.items)) node.items = fn(node.items);
  else if (Array.isArray(node.items)) node.items = node.items.map((i) => (isObj(i) ? fn(i) : i));
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const arr = node[key];
    if (Array.isArray(arr)) node[key] = arr.map((i) => (isObj(i) ? fn(i) : i));
  }
  if (isObj(node.additionalProperties)) node.additionalProperties = fn(node.additionalProperties);
}

/** Anthropic input_schema: standard JSON Schema is fine; only the shared cleanup is needed. */
export function sanitizeForAnthropic(schema: unknown): JsonSchema {
  return normalizeMcpSchema(schema);
}

const OPENAI_DROP = new Set([
  "pattern",
  "format",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "patternProperties",
  "propertyNames",
  "minProperties",
  "maxProperties",
  "default",
  "examples",
  "allOf",
  "not",
  "if",
  "then",
  "else",
]);

/**
 * OpenAI strict mode: every object has additionalProperties:false and lists all properties as
 * required (optional ones become nullable), and validation keywords are not allowed.
 * Returns strict:false-safe output when a schema cannot be made strict (open maps).
 */
export function sanitizeForOpenAI(schema: unknown): { schema: JsonSchema; strict: boolean } {
  let strict = true;
  const fix = (input: JsonSchema): JsonSchema => {
    const node: JsonSchema = {};
    for (const [k, v] of Object.entries(input)) if (!OPENAI_DROP.has(k)) node[k] = v;
    collapseTypeUnion(node, false);
    collapseUnion(node, "oneOf", false);
    if (Array.isArray(node.oneOf)) {
      node.anyOf = node.oneOf;
      delete node.oneOf;
    }
    mapChildren(node, fix);
    if (node.type === "object") {
      const props = isObj(node.properties) ? node.properties : {};
      if (isObj(node.additionalProperties) || node.additionalProperties === true) {
        // An open map cannot be strict.
        strict = false;
        return node;
      }
      const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
      for (const name of Object.keys(props)) {
        if (!required.has(name)) {
          const p = props[name];
          if (isObj(p)) {
            props[name] =
              typeof p.type === "string"
                ? { ...p, type: [p.type, "null"] }
                : { anyOf: [p, { type: "null" }] };
          }
        }
      }
      node.properties = props;
      node.required = Object.keys(props);
      node.additionalProperties = false;
    }
    return node;
  };
  const out = fix(normalizeMcpSchema(schema));
  return { schema: out, strict };
}

const GEMINI_ALLOWED = new Set([
  "type",
  "format",
  "description",
  "nullable",
  "enum",
  "items",
  "properties",
  "required",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "anyOf",
  "title",
]);
const GEMINI_FORMATS = new Set(["enum", "date-time"]);

/** Gemini accepts an OpenAPI subset: no additionalProperties/pattern/const/oneOf, few formats. */
export function sanitizeForGemini(schema: unknown): JsonSchema {
  const fix = (input: JsonSchema): JsonSchema => {
    const node: JsonSchema = { ...input };
    if ("const" in node) {
      node.enum = [node.const];
      delete node.const;
    }
    collapseTypeUnion(node, true);
    collapseUnion(node, "anyOf", true);
    collapseUnion(node, "oneOf", true);
    if (Array.isArray(node.oneOf)) {
      node.anyOf = node.oneOf;
      delete node.oneOf;
    }
    if (Array.isArray(node.allOf)) {
      for (const part of node.allOf) if (isObj(part)) Object.assign(node, { ...part, ...node });
      delete node.allOf;
    }
    if (typeof node.format === "string" && !GEMINI_FORMATS.has(node.format)) delete node.format;
    for (const k of Object.keys(node)) if (!GEMINI_ALLOWED.has(k)) delete node[k];
    mapChildren(node, fix);
    // Gemini wants string enums.
    if (Array.isArray(node.enum)) {
      node.enum = node.enum.map(String);
      node.type = "string";
    }
    if (
      node.type === "object" &&
      isObj(node.properties) &&
      Object.keys(node.properties).length === 0
    ) {
      delete node.properties;
    }
    if (Array.isArray(node.required) && isObj(node.properties)) {
      node.required = node.required.filter(
        (r) => typeof r === "string" && r in (node.properties as JsonSchema),
      );
      if ((node.required as unknown[]).length === 0) delete node.required;
    }
    return node;
  };
  return fix(normalizeMcpSchema(schema));
}

export function sanitizeSchemaFor(target: SchemaTarget, schema: unknown): JsonSchema {
  if (target === "openai") return sanitizeForOpenAI(schema).schema;
  if (target === "gemini") return sanitizeForGemini(schema);
  return sanitizeForAnthropic(schema);
}
