/**
 * Tool input schemas, per protocol. Built-in tools and MCP servers send arbitrary JSON Schema;
 * each model API accepts a subset. Codecs run every tool schema through the function for
 * their protocol. The integrations package keeps only the shared first step for MCP bridging
 * (`normalizeMcpSchema`): layering forbids it from importing `ai`.
 */

export type JsonSchema = Record<string, unknown>;

const MAX_DEPTH = 12;
const MAX_REF_EXPANSIONS = 200;

const isObj = (v: unknown): v is JsonSchema =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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

const MAPS = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const META = new Set(["$schema", "$id", "$comment", "$defs", "definitions"]);

/**
 * Shared first step: inlines local `$ref` (unknown, cyclic or very deep references become a plain
 * object), drops `$schema`/`$id`/`$comment`/`$defs`, and makes the root an object schema.
 */
export function normalizeToolSchema(input: unknown): JsonSchema {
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
        const description =
          typeof node.description === "string" ? { description: node.description } : {};
        return { type: "object", ...description };
      }
      const { $ref: _drop, ...siblings } = node;
      return walk({ ...target, ...siblings }, depth + 1, [...stack, ref]);
    }
    const out: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) {
      if (META.has(k)) continue;
      if (MAPS.has(k) && isObj(v)) {
        const map: JsonSchema = {};
        for (const [name, sub] of Object.entries(v)) map[name] = walk(sub, depth + 1, stack);
        out[k] = map;
      } else {
        out[k] = walk(v, depth + 1, stack);
      }
    }
    return out;
  };

  const result = walk(root, 0, []) as JsonSchema;
  if (result.type !== "object") {
    return result.type === undefined && isObj(result.properties)
      ? { ...result, type: "object" }
      : { type: "object", properties: { value: result }, required: ["value"] };
  }
  if (!isObj(result.properties)) result.properties = {};
  return result;
}

/** type: ["string","null"] -> type "string" (+ nullable for Gemini). */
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
    node.type = nonNull[0];
    node.description = `${typeof node.description === "string" ? `${node.description} ` : ""}(accepts ${nonNull.join(" or ")})`;
  }
}

/** anyOf/oneOf with one real branch (plus null) becomes that branch. */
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

/** Anthropic `input_schema`: standard JSON Schema with an object root. */
export function sanitizeForAnthropic(schema: unknown): JsonSchema {
  return normalizeToolSchema(schema);
}

const OPENAI_STRICT_DROP = new Set([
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
 * OpenAI strict mode: every object lists all its properties as required (optional ones become
 * nullable), has `additionalProperties:false`, and carries no validation keywords. A schema
 * with an open map (`additionalProperties` true or a schema) cannot be strict: the result then
 * has `strict:false` and the schema keeps what it has.
 */
export function sanitizeForOpenAI(schema: unknown): { schema: JsonSchema; strict: boolean } {
  let strict = true;
  const fix = (input: JsonSchema): JsonSchema => {
    const node: JsonSchema = {};
    for (const [k, v] of Object.entries(input)) if (!OPENAI_STRICT_DROP.has(k)) node[k] = v;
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
        strict = false;
        return node;
      }
      const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
      for (const name of Object.keys(props)) {
        const p = props[name];
        if (!required.has(name) && isObj(p)) {
          props[name] =
            typeof p.type === "string"
              ? { ...p, type: [p.type, "null"] }
              : { anyOf: [p, { type: "null" }] };
        }
      }
      node.properties = props;
      node.required = Object.keys(props);
      node.additionalProperties = false;
    }
    return node;
  };
  return { schema: fix(normalizeToolSchema(schema)), strict };
}

/**
 * Pre-pass for Gemini's OpenAPI subset: const -> enum, type unions and single-branch unions ->
 * `nullable`, oneOf -> anyOf, allOf merged, open `additionalProperties` and unsupported formats
 * dropped. The codec's own keyword pruning runs after this.
 */
export function sanitizeForGemini(schema: unknown): JsonSchema {
  const GEMINI_FORMATS = new Set(["enum", "date-time"]);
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
    delete node.additionalProperties;
    delete node.pattern;
    if (typeof node.format === "string" && !GEMINI_FORMATS.has(node.format)) delete node.format;
    mapChildren(node, fix);
    return node;
  };
  return fix(normalizeToolSchema(schema));
}

export type SchemaTarget = "openai" | "anthropic" | "gemini";

export function sanitizeToolSchemaFor(target: SchemaTarget, schema: unknown): JsonSchema {
  if (target === "openai") return sanitizeForOpenAI(schema).schema;
  if (target === "gemini") return sanitizeForGemini(schema);
  return sanitizeForAnthropic(schema);
}

/**
 * Parameters and `strict` flag for an OpenAI tool. A tool that asks for strict gets the strict
 * rewrite when its schema allows it; every other tool only gets the shared cleanup (refs
 * inlined, object root), so optional parameters stay optional.
 */
export function openAIToolParameters(tool: {
  inputSchema: unknown;
  strict?: boolean | undefined;
}): {
  parameters: JsonSchema;
  strict: boolean;
} {
  if (tool.strict === true) {
    const { schema, strict } = sanitizeForOpenAI(tool.inputSchema);
    if (strict) return { parameters: schema, strict: true };
  }
  return { parameters: normalizeToolSchema(tool.inputSchema), strict: false };
}
