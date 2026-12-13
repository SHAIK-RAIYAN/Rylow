// Pure renderers for the generated tables in guide/*.md. No file or build access here,
// so the generator script (from .tsbuild) and the sync test (from src) share one implementation.

const esc = (s) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;

/** Markdown table of the interactive slash commands (DEFAULT_SLASH_COMMANDS). */
export function renderSlashTable(items) {
  const rows = ["| Command | Arguments | What it does |", "| --- | --- | --- |"];
  for (const c of items) {
    rows.push(`| ${code(c.command)} | ${c.args ? code(c.args) : ""} | ${esc(c.description)} |`);
  }
  return rows.join("\n");
}

/** Markdown table of the shell subcommands (COMMAND_REGISTRY). */
export function renderCliTable(registry) {
  const rows = ["| Command | Subcommands | Flags | What it does |", "| --- | --- | --- | --- |"];
  for (const name of Object.keys(registry).sort()) {
    const c = registry[name];
    const subs = (c.subcommands ?? []).map(code).join(" ");
    const flags = (c.flags ?? []).map(code).join(" ");
    rows.push(`| ${code(`rylow ${c.name}`)} | ${subs} | ${flags} | ${esc(c.description)} |`);
  }
  return rows.join("\n");
}

function typeOf(node) {
  if (!node) return "";
  if (node.enum) return node.enum.map((v) => JSON.stringify(v)).join(" \\| ");
  if (node.anyOf) {
    return node.anyOf
      .map(typeOf)
      .filter((t) => t && t !== "null")
      .concat(node.anyOf.some((n) => n.type === "null") ? ["null"] : [])
      .join(" \\| ");
  }
  if (node.type === "array") return `${typeOf(node.items) || "any"}[]`;
  if (node.type === "object") return "object";
  return node.type ?? "";
}

function show(value) {
  if (value === undefined) return "";
  const text = JSON.stringify(value);
  return code(text.length > 60 ? `${text.slice(0, 57)}...` : text);
}

/**
 * Markdown table of every setting: dotted key, type or allowed values, default.
 * `schema` is the JSON schema of the settings zod schema; `defaults` is DEFAULT_SETTINGS.
 */
export function renderSettingsTable(schema, defaults) {
  const rows = ["| Setting | Type / allowed values | Default |", "| --- | --- | --- |"];
  const walk = (node, keyPath, defaultValue) => {
    if (node.type === "object" && node.properties) {
      for (const key of Object.keys(node.properties)) {
        if (key === "$schema") continue;
        const child = node.properties[key];
        const childDefault =
          defaultValue && typeof defaultValue === "object" ? defaultValue[key] : undefined;
        walk(child, keyPath ? `${keyPath}.${key}` : key, childDefault);
      }
      return;
    }
    rows.push(`| ${code(keyPath)} | ${typeOf(node)} | ${show(defaultValue)} |`);
  };
  walk(schema, "", defaults);
  return rows.join("\n");
}

const begin = (name) => `<!-- BEGIN GENERATED:${name} -->`;
const end = (name) => `<!-- END GENERATED:${name} -->`;

/** Text between the BEGIN/END markers of block `name`, or undefined when the markers are missing. */
export function extractBlock(text, name) {
  const a = text.indexOf(begin(name));
  const b = text.indexOf(end(name));
  if (a === -1 || b === -1 || b < a) return undefined;
  return text.slice(a + begin(name).length, b).trim();
}

/** Returns `text` with block `name` replaced by `body`. Throws when the markers are missing. */
export function injectBlock(text, name, body) {
  const a = text.indexOf(begin(name));
  const b = text.indexOf(end(name));
  if (a === -1 || b === -1 || b < a) throw new Error(`missing generated block markers: ${name}`);
  return `${text.slice(0, a + begin(name).length)}\n${body}\n${text.slice(b)}`;
}
