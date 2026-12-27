import fs from "node:fs/promises";
import path from "node:path";
import type { VocabSource, VocabTerm, Vocabulary } from "../types.js";
import { isCommonWord } from "./common-words.js";
import { STATIC_TERMS } from "./static-terms.js";

const WEIGHTS: Record<VocabSource, number> = {
  custom: 100,
  model: 80,
  project: 75,
  branch: 70,
  dependency: 65,
  static: 40,
  symbol: 35,
  file: 30,
};

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "target",
  "venv",
  ".venv",
  "__pycache__",
  "coverage",
  ".tsbuild",
  "vendor",
  ".idea",
  ".vscode",
]);

const GENERIC_NAMES = new Set(
  "index main utils util types type test tests spec src lib app mod init readme license config setup helpers common shared core base index.d dist build docs doc scripts script assets public static".split(
    " ",
  ),
);

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|java|kt|rb|php|cs|swift)$/;

export interface BuildVocabularyExtras {
  /** User custom terms. `Written|spoken alias` form is accepted. Never evicted. */
  custom?: readonly string[];
  /** Configured model ids and provider names (`claude-sonnet-5-5`, `Qwen`). */
  modelIds?: readonly string[];
  projectName?: string;
  /** Git branch; read from .git/HEAD when omitted. */
  branch?: string;
  /** Identifiers from the caller's own index (for example the CLI repo map). */
  symbols?: readonly string[];
  /** Cap on files indexed. Default 6000. */
  maxFiles?: number;
  /** Cap on source files scanned for exported identifiers. Default 150. */
  maxSymbolFiles?: number;
  /** Skip the built-in static list (tests). */
  noStatic?: boolean;
}

/** Splits `getUserById`, `parse_config`, `Next.js`, `HTMLParser` into lowercase words. */
export function splitIdentifier(s: string): string[] {
  return s
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function isIdentifierLike(text: string): boolean {
  return (
    /[a-z][A-Z]/.test(text) ||
    /[_\-/]/.test(text) ||
    (/\d/.test(text) && /[a-z]/i.test(text) && !/^[A-Za-z]+\d+[A-Za-z]?$/.test(text))
  );
}

export function spelledAlias(text: string): string | undefined {
  if (!/^[A-Za-z]{2,5}$/.test(text)) return undefined;
  const upper = text.replace(/[^A-Z]/g, "").length;
  if (upper < text.length - 1 || upper < 2) return undefined;
  return text.toLowerCase().split("").join(" ");
}

export function makeTerm(
  text: string,
  source: VocabSource,
  aliases: string[] = [],
  weight: number = WEIGHTS[source],
): VocabTerm | undefined {
  const t = text.trim();
  if (t.length < 2 || t.length > 60) return undefined;
  const words = splitIdentifier(t);
  if (words.length === 0) return undefined;
  const spoken = words.join(" ");
  const sp = spelledAlias(t);
  const all = [...aliases];
  if (sp && !all.includes(sp)) all.push(sp);
  const term: VocabTerm = { text: t, spoken, source, weight };
  if (all.length) term.aliases = all;
  return term;
}

async function readText(file: string, max = 512 * 1024): Promise<string | undefined> {
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > max) return undefined;
    return await fs.readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

function pkgWords(name: string): string[] {
  // "@scope/name" gives "scope" and "name"; "lodash.merge" stays one term.
  const clean = name.replace(/^@/, "");
  const parts = clean.split("/");
  return parts.filter(Boolean);
}

async function manifestDeps(root: string): Promise<string[]> {
  const out: string[] = [];
  const pj = await readText(path.join(root, "package.json"));
  if (pj) {
    try {
      const j = JSON.parse(pj) as Record<string, unknown>;
      for (const k of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const v = j[k];
        if (v && typeof v === "object")
          for (const name of Object.keys(v)) out.push(...pkgWords(name));
      }
    } catch {
      /* invalid package.json: skip */
    }
  }
  const py = await readText(path.join(root, "pyproject.toml"));
  if (py) {
    for (const m of py.matchAll(/^\s*"?([A-Za-z][A-Za-z0-9_.-]*)"?\s*=\s*["{]/gm)) {
      const name = m[1];
      if (
        name &&
        !/^(python|name|version|description|readme|license|requires|build|authors|packages)$/i.test(
          name,
        )
      )
        out.push(name);
    }
    for (const m of py.matchAll(/["']([A-Za-z][A-Za-z0-9_.-]+)\s*(?:[<>=!~[;].*?)?["']\s*,?/g)) {
      if (m[1]) out.push(m[1]);
    }
  }
  const req = await readText(path.join(root, "requirements.txt"));
  if (req) {
    for (const line of req.split("\n")) {
      const m = /^([A-Za-z][A-Za-z0-9_.-]*)/.exec(line.trim());
      if (m?.[1]) out.push(m[1]);
    }
  }
  const gomod = await readText(path.join(root, "go.mod"));
  if (gomod) {
    for (const m of gomod.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[^\s]+)\s+v/gm)) {
      const segs = (m[1] ?? "").split("/").filter((s) => !/^v\d+$/.test(s));
      const last = segs.at(-1);
      if (last) out.push(last);
    }
    const mod = /^module\s+(\S+)/m.exec(gomod)?.[1]?.split("/").at(-1);
    if (mod) out.push(mod);
  }
  const cargo = await readText(path.join(root, "Cargo.toml"));
  if (cargo) {
    let inDeps = false;
    for (const line of cargo.split("\n")) {
      const sec = /^\s*\[([^\]]+)\]/.exec(line);
      if (sec) {
        inDeps = /dependencies/.test(sec[1] ?? "");
        const sub = /dependencies\.([A-Za-z0-9_-]+)/.exec(sec[1] ?? "");
        if (sub?.[1]) out.push(sub[1]);
        continue;
      }
      if (inDeps) {
        const m = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*=/.exec(line);
        if (m?.[1]) out.push(m[1]);
      }
    }
  }
  return out;
}

async function readBranch(root: string): Promise<string | undefined> {
  let gitPath = path.join(root, ".git");
  try {
    const st = await fs.stat(gitPath);
    if (st.isFile()) {
      const ref = /gitdir:\s*(.+)/.exec(await fs.readFile(gitPath, "utf8"))?.[1]?.trim();
      if (!ref) return undefined;
      gitPath = path.resolve(root, ref);
    }
    const head = (await fs.readFile(path.join(gitPath, "HEAD"), "utf8")).trim();
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return m?.[1];
  } catch {
    return undefined;
  }
}

async function walk(root: string, maxFiles: number): Promise<{ files: string[]; dirs: string[] }> {
  const files: string[] = [];
  const dirs: string[] = [];
  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  while (queue.length && files.length < maxFiles) {
    const cur = queue.shift();
    if (!cur) break;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(path.join(root, cur.rel), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const rel = cur.rel ? `${cur.rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || cur.depth >= 8) continue;
        if (e.name.startsWith(".") && ![".github", ".claude", ".rylow"].includes(e.name)) continue;
        dirs.push(rel);
        queue.push({ rel, depth: cur.depth + 1 });
      } else if (e.isFile()) {
        files.push(rel);
        if (files.length >= maxFiles) break;
      }
    }
  }
  return { files, dirs };
}

const SYMBOL_RES: RegExp[] = [
  /\bexport\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|abstract class)\s+([A-Za-z_$][\w$]*)/g,
  /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
  /^\s*class\s+([A-Za-z_$][\w$]*)/gm,
  /^\s*def\s+([A-Za-z_]\w*)/gm,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm,
  /^\s*(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_]\w*)/gm,
];

function extractSymbols(src: string): string[] {
  const names = new Set<string>();
  for (const re of SYMBOL_RES) {
    re.lastIndex = 0;
    for (const m of src.matchAll(re)) {
      const n = m[1];
      if (n && n.length >= 4 && !n.startsWith("_")) names.add(n);
    }
  }
  return [...names];
}

/** Terms worth keeping from file and folder names: not generic, not single plain words. */
function nameTerm(seg: string): string | undefined {
  const base = seg.replace(/\.[A-Za-z0-9]+$/, "");
  if (base.length < 4 || GENERIC_NAMES.has(base.toLowerCase())) return undefined;
  if (/^\d+$/.test(base)) return undefined;
  return base;
}

/**
 * Builds the per-workspace dictation vocabulary: dependency names, file and folder
 * names, exported identifiers, git branch, configured model ids, the curated static
 * list and the user's custom terms. Ranked by source weight; callers cap it per engine
 * with the helpers in `limits.ts`.
 */
export async function buildVocabulary(
  workspaceRoot: string,
  extras: BuildVocabularyExtras = {},
): Promise<Vocabulary> {
  const byKey = new Map<string, VocabTerm>();
  const put = (
    text: string | undefined,
    source: VocabSource,
    aliases: string[] = [],
    allowCommon = false,
  ) => {
    if (!text) return;
    const t = text.trim();
    if (!t) return;
    const single = splitIdentifier(t);
    if (!allowCommon && single.length === 1 && isCommonWord(t)) return;
    const term = makeTerm(t, source, aliases);
    if (!term) return;
    const key = term.text.toLowerCase();
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, term);
      return;
    }
    prev.weight = Math.max(prev.weight, term.weight) + 1; // seen twice: a little more important
    if (prev.text === prev.text.toLowerCase() && term.text !== term.text.toLowerCase()) {
      prev.text = term.text; // keep the properly cased spelling (Qwen3, not qwen3)
    }
    if (term.aliases) {
      const set = new Set([...(prev.aliases ?? []), ...term.aliases]);
      prev.aliases = [...set];
    }
    if (term.weight > WEIGHTS[prev.source]) prev.source = term.source;
  };

  // Custom terms first: they win ties on text.
  for (const c of extras.custom ?? []) {
    const [text, ...aliases] = c.split("|");
    put(text, "custom", aliases.map((a) => a.trim()).filter(Boolean), true);
  }
  for (const id of extras.modelIds ?? []) {
    put(id, "model", [], true);
    // "claude-sonnet-5-5": also the words people actually say
    for (const w of id.split(/[-_/:.]/)) if (w.length >= 4 && !/^\d+$/.test(w)) put(w, "model");
  }
  if (extras.projectName) put(extras.projectName, "project", [], true);

  const branch = extras.branch ?? (await readBranch(workspaceRoot));
  if (branch) {
    for (const seg of branch.split("/")) put(seg, "branch");
  }

  for (const d of await manifestDeps(workspaceRoot)) put(d, "dependency");

  if (!extras.noStatic) {
    for (const s of STATIC_TERMS) put(s.text, "static", s.aliases.slice(), true);
  }

  const { files, dirs } = await walk(workspaceRoot, extras.maxFiles ?? 6000);
  for (const d of dirs) put(nameTerm(d.split("/").at(-1) ?? ""), "file");
  for (const f of files) {
    const seg = f.split("/").at(-1) ?? "";
    put(nameTerm(seg), "file");
  }

  // Exported identifiers: shallow source files first, bounded work.
  const srcFiles = files
    .filter((f) => SOURCE_EXT.test(f))
    .sort((a, b) => a.split("/").length - b.split("/").length)
    .slice(0, extras.maxSymbolFiles ?? 150);
  for (const f of srcFiles) {
    const text = await readText(path.join(workspaceRoot, f), 200 * 1024);
    if (!text) continue;
    for (const n of extractSymbols(text)) put(n, "symbol");
  }
  for (const n of extras.symbols ?? []) put(n, "symbol");

  // A custom `Jason` must not be turned into JSON by the "jason" alias.
  const customs = new Set(
    [...byKey.values()].filter((t) => t.source === "custom").map((t) => t.text.toLowerCase()),
  );
  for (const t of byKey.values()) {
    if (t.aliases)
      t.aliases = t.aliases.filter((a) => !customs.has(a.toLowerCase()) || t.source === "custom");
  }

  const terms = [...byKey.values()].sort(
    (a, b) => b.weight - a.weight || a.text.localeCompare(b.text),
  );
  return { terms, files };
}

/** A vocabulary from plain strings, for tests and for callers that have no workspace. */
export function vocabularyFromTerms(
  list: readonly string[],
  files: readonly string[] = [],
  source: VocabSource = "custom",
): Vocabulary {
  const terms: VocabTerm[] = [];
  for (const c of list) {
    const [text, ...aliases] = c.split("|");
    const t = text ? makeTerm(text, source, aliases) : undefined;
    if (t) terms.push(t);
  }
  return { terms, files: [...files] };
}
