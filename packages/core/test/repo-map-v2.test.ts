import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractSymbolsRegex,
  FileGraph,
  RepoMapIndex,
  walkWorkspaceFiles,
} from "../src/context/repo-map.js";

const names = (code: string, lang: string) =>
  extractSymbolsRegex(code, lang).symbols.map((s) => s.name);

describe("repo map extractors (UX3-B2)", () => {
  it("TS: generic functions and parameter lists that span lines", () => {
    const code = [
      "export function pick<T, K extends keyof T>(obj: T, key: K): T[K] {",
      "export async function build(",
      "  a: string,",
      "  b: number,",
      "): Promise<void> {",
    ].join("\n");
    const syms = extractSymbolsRegex(code, "typescript").symbols;
    expect(syms.map((s) => s.name)).toEqual(["pick", "build"]);
    expect(syms[1]?.signature).toContain("…");
  });

  it("Python: async def", () => {
    expect(names("async def fetch(x):\n    pass\ndef plain():\n    pass", "python")).toEqual([
      "fetch",
      "plain",
    ]);
  });

  it("Go: grouped imports and generic funcs", () => {
    const code = [
      "package main",
      "import (",
      '\t"fmt"',
      '\tlog "github.com/x/log"',
      ")",
      "func Map[T any](xs []T) []T {",
    ].join("\n");
    const r = extractSymbolsRegex(code, "go");
    expect(r.imports).toEqual(["fmt", "github.com/x/log"]);
    expect(r.symbols.map((s) => s.name)).toEqual(["Map"]);
  });

  it("C: no statements as functions, pointer-returning functions found", () => {
    const code = [
      "    return foo(x);",
      "    else bar();",
      "char *dup_string(const char *s) {",
    ].join("\n");
    expect(names(code, "c")).toEqual(["dup_string"]);
  });

  it("C#: partial types and generic returns with commas", () => {
    const code = [
      "public sealed partial class Widget",
      "    public Dictionary<string, int> Counts(int x)",
    ].join("\n");
    expect(names(code, "csharp")).toEqual(["Widget", "Counts"]);
  });

  it("Java: abstract methods, records, generic returns with commas", () => {
    const code = [
      "public sealed interface Shape",
      "record Point(int x, int y)",
      "    public abstract Map<String, List<Integer>> index(int n);",
    ].join("\n");
    expect(names(code, "java")).toEqual(["Shape", "Point", "index"]);
  });

  it("Rust: pub(crate), const/unsafe fns, generics", () => {
    const code = [
      "pub(crate) fn a<T: Clone>(x: T) -> T {",
      "pub const unsafe fn b() {",
      "pub(crate) struct S;",
    ].join("\n");
    expect(names(code, "rust")).toEqual(["a", "b", "S"]);
  });
});

describe("repo map graph (UX3-B2)", () => {
  it("resolves Python relative imports and links symbols by exact identifier", () => {
    const g = new FileGraph();
    g.addFile({ path: "pkg/a.py", lang: "python", symbols: [], imports: [".b", "..top"] });
    g.addFile({ path: "pkg/b.py", lang: "python", symbols: [], imports: [] });
    g.addFile({ path: "top.py", lang: "python", symbols: [], imports: [] });
    g.addFile({
      path: "src/use.ts",
      lang: "typescript",
      symbols: [],
      imports: ["./x", "@scope/lib/UniqueThing"],
    });
    g.addFile({
      path: "lib/def.ts",
      lang: "typescript",
      symbols: [{ name: "UniqueThing", kind: "class", line: 1 }],
      imports: [],
    });
    g.addFile({
      path: "lib/other.ts",
      lang: "typescript",
      symbols: [{ name: "Thing", kind: "class", line: 1 }],
      imports: [],
    });
    g.resolveEdges();
    const ranks = g.computePersonalizedPageRank(["pkg/a.py"]);
    expect((ranks.get("pkg/b.py") ?? 0) > (ranks.get("pkg/a.py") ?? 1) * 0.1).toBe(true);
    // "Thing" is a substring of "UniqueThing" but must not link to lib/other.ts.
    const edges = (g as unknown as { edges: Map<string, Set<string>> }).edges;
    expect([...(edges.get("pkg/a.py") ?? [])].sort()).toEqual(["pkg/b.py", "top.py"]);
    expect([...(edges.get("src/use.ts") ?? [])]).toEqual(["lib/def.ts"]);
  });
});

describe("repo map walking (UX3-B2)", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rm2-"));
    await fs.mkdir(path.join(root, "src", "gen"), { recursive: true });
    await fs.mkdir(path.join(root, "build"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), "export function alpha() {}\n");
    await fs.writeFile(path.join(root, "src", "gen", "g.ts"), "export function gen() {}\n");
    await fs.writeFile(path.join(root, "build", "out.ts"), "export function out() {}\n");
    await fs.writeFile(path.join(root, "keep.ts"), "export function keep() {}\n");
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it(".rylowignore supports negation, anchoring and dir-only patterns", async () => {
    await fs.writeFile(
      path.join(root, ".rylowignore"),
      "﻿# comment\n/build/\ngen/\n*.ts\n!keep.ts\n!src/a.ts\n",
    );
    const files = await walkWorkspaceFiles(root, { codeOnly: true });
    expect(files.sort()).toEqual(["keep.ts", "src/a.ts"]);
  });

  it("a subfolder build keeps root-relative paths and the whole-repo cache", async () => {
    await fs.writeFile(path.join(root, ".rylowignore"), "gen/\n");
    const index = new RepoMapIndex();
    const whole = await index.buildRepoMap(root, { codeOnly: true });
    expect(whole.map).toContain("src/a.ts");
    expect(whole.map).toContain("keep.ts");
    const sub = await index.buildRepoMap(root, { codeOnly: true, path: "src" });
    expect(sub.map).toContain("src/a.ts");
    expect(sub.map).not.toContain("gen/g.ts");
    // The subfolder build must not evict the rest of the repo.
    const again = await index.buildRepoMap(root, { codeOnly: true });
    expect(again.map).toContain("keep.ts");
  });

  it("rankFromCache re-ranks without a walk and follows the working set", async () => {
    const w = (p: string, code: string) => fs.writeFile(path.join(root, p), `${code}\n`);
    await w("src/b.ts", "import { alpha } from './a'; export function beta() { return alpha(); }");
    await w("lone.ts", "export function lonely() {}");
    const index = new RepoMapIndex();
    expect(index.rankFromCache({ maxTokens: 500 }).map).toBe("");
    await index.buildRepoMap(root, { codeOnly: true });
    // Files appear on disk afterwards: a cache re-rank must not see them.
    await w("late.ts", "export function late() {}");
    const a = index.rankFromCache({ maxTokens: 500, workingSet: ["lone.ts"] });
    expect(a.map).not.toContain("late.ts");
    expect(a.map.split("\n")[0]).toBe("lone.ts");
    const b = index.rankFromCache({ maxTokens: 500, workingSet: ["src/b.ts"] });
    expect(b.map.split("\n")[0]).not.toBe("lone.ts");
  });

  it("re-ranking reuses the import graph until a rebuild changes a file (UX5-P03)", async () => {
    const w = (p: string, code: string) => fs.writeFile(path.join(root, p), `${code}\n`);
    await w("hub.ts", "export function hub() {}");
    await w("x.ts", "export function x() {}");
    await w("use.ts", "import { x } from './x'; export function use() { return x(); }");
    const index = new RepoMapIndex();
    await index.buildRepoMap(root, { codeOnly: true });
    const graphOf = () => (index as unknown as { graph?: unknown }).graph;
    const before = graphOf();
    expect(before).toBeDefined();
    index.rankFromCache({ maxTokens: 500, workingSet: ["use.ts"] });
    expect(graphOf()).toBe(before);
    // use.ts now imports hub instead of x: the next rank must see the new edge.
    await new Promise((r) => setTimeout(r, 20));
    await w("use.ts", "import { hub } from './hub'; export function use() { return hub(); }");
    await index.buildRepoMap(root, { codeOnly: true });
    expect(graphOf()).not.toBe(before);
    const edges = (graphOf() as { edges: Map<string, Set<string>> }).edges;
    expect([...(edges.get("use.ts") ?? [])]).toEqual(["hub.ts"]);
  });
});
