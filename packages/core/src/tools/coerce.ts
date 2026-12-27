import type { z } from "zod";

/**
 * Repairs the usual slips of small models before a call is rejected: arguments sent as
 * a JSON string, numbers and booleans sent as strings, a list or object sent as JSON text,
 * and a single value where the schema wants a one-item list. Only fields the schema
 * names as the wrong type are touched; the result is validated again by the caller.
 */
export function coerceToolArgs(schema: z.ZodType, args: unknown): unknown {
  let current = args;
  if (typeof current === "string") current = parseJson(current) ?? current;
  if (current === null || typeof current !== "object" || Array.isArray(current)) return current;

  // Each pass fixes the fields zod names; nested slips surface on the next pass.
  for (let pass = 0; pass < 3; pass++) {
    const parsed = schema.safeParse(current);
    if (parsed.success) return current;
    let changed = false;
    for (const issue of parsed.error.issues) {
      if (issue.code !== "invalid_type") continue;
      const expected = (issue as { expected?: string }).expected;
      const at = issue.path as Array<string | number>;
      if (at.length === 0 || !expected) continue;
      const value = getAt(current, at);
      const fixed = coerceValue(value, expected);
      if (fixed !== undefined) {
        current = setAt(current, at, fixed);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current;
}

function parseJson(text: string): unknown {
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function coerceValue(value: unknown, expected: string): unknown {
  if (typeof value === "string") {
    const t = value.trim();
    if (expected === "number" || expected === "int") {
      if (t !== "" && Number.isFinite(Number(t))) return Number(t);
    } else if (expected === "boolean") {
      if (/^true$/i.test(t)) return true;
      if (/^false$/i.test(t)) return false;
    } else if (expected === "array" || expected === "object" || expected === "record") {
      const parsed = parseJson(t);
      if (parsed !== undefined && Array.isArray(parsed) === (expected === "array")) return parsed;
      if (expected === "array") return [value];
    }
    return undefined;
  }
  if (expected === "array" && value !== undefined && value !== null && !Array.isArray(value)) {
    return [value];
  }
  if (expected === "string" && (typeof value === "number" || typeof value === "boolean")) {
    return String(value);
  }
  return undefined;
}

function getAt(root: unknown, at: Array<string | number>): unknown {
  let cur = root;
  for (const key of at) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

function setAt(root: unknown, at: Array<string | number>, value: unknown): unknown {
  const [head, ...rest] = at;
  if (head === undefined) return value;
  const copy: Record<string | number, unknown> = Array.isArray(root)
    ? ([...root] as unknown as Record<string | number, unknown>)
    : { ...(root as Record<string, unknown>) };
  copy[head] = setAt(copy[head], rest, value);
  return copy;
}
