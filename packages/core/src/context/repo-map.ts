import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { GitIgnore, isSecretPath, parseGitignore } from "@rylow/sandbox";
import picomatch from "picomatch";

export interface ExtractedSymbol {
  name: string;
  kind: "function" | "class" | "method" | "interface" | "type" | "variable" | "export";
  line: number;
  signature?: string | undefined;
}

export interface FileNode {
  path: string;
  lang: string;
  symbols: ExtractedSymbol[];
  imports: string[];
}

export interface PageRankOptions {
  damping?: number | undefined;
  iterations?: number | undefined;
}

export interface RepoMapBuildOptions {
  path?: string | undefined;
  query?: string | undefined;
  workingSet?: string[] | undefined;
  maxTokens?: number | undefined;
  maxFiles?: number | undefined;
  codeOnly?: boolean | undefined;
  exclude?: string[] | undefined;
  forceFullRebuild?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface RepoMapResult {
  map: string;
  files: number;
  /** Symbol extraction is regex-based (see DECISIONS.md DEC on tree-sitter removal). */
  engine: "regex";
  stale: boolean;
  durationMs: number;
}

export interface WalkOptions {
  /** Workspace root whose .gitignore files apply when walking a subdirectory (default: the walked dir). */
  root?: string | undefined;
  exclude?: string[] | undefined;
  maxFiles?: number | undefined;
  /** When true, only code extensions supported by detectLanguage() are visited (skips reading unknown files). */
  codeOnly?: boolean | undefined;
  signal?: AbortSignal | undefined;
  /** Optional stat sink populated during traversal to avoid duplicate fs.stat syscalls. */
  statCache?: Map<string, { mtimeMs: number; size: number }> | undefined;
}

const DEFAULT_IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".cache",
  ".turbo",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".output",
  ".vite",
  ".parcel-cache",
  ".tsbuild",
  ".npm",
  ".bun",
  ".pnpm-store",
  ".yarn",
  ".cargo",
  ".rustup",
  ".gradle",
  ".m2",
  ".agents",
  ".claude",
  ".gemini",
  ".vscode",
  ".idea",
  ".rylow",
  "AppData",
  "coverage",
]);

/**
 * Detect language by file extension.
 * Supports TS, JS, TSX, JSX, Python, Go, Rust, Java, C/C++, C#.
 */
export function detectLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return "typescript";
  }
  if (lower.endsWith(".tsx")) return "tsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "javascript";
  }
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".java")) return "java";
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (
    lower.endsWith(".cpp") ||
    lower.endsWith(".hpp") ||
    lower.endsWith(".cc") ||
    lower.endsWith(".cxx")
  ) {
    return "cpp";
  }
  if (lower.endsWith(".cs")) return "csharp";
  return "unknown";
}

/**
 * Checks if a buffer contains null bytes (binary check).
 */
export function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Checks if content is likely minified (average line length > 300).
 */
export function isMinifiedContent(content: string): boolean {
  const lines = content.split(/\r?\n/, 50);
  if (lines.length === 0) return false;
  let totalLength = 0;
  for (const line of lines) {
    totalLength += line.length;
  }
  return totalLength / lines.length > 300;
}

/**
 * Regex-based symbol and import extraction.
 * Fast, offline, zero-startup-overhead fallback.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §6.3
 */
export function extractSymbolsRegex(
  content: string,
  lang: string,
): { symbols: ExtractedSymbol[]; imports: string[] } {
  const symbols: ExtractedSymbol[] = [];
  const imports: string[] = [];
  const lines = content.split(/\r?\n/);
  let goImportBlock = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line === undefined) continue;
    const lineNum = idx + 1;

    if (lang === "typescript" || lang === "tsx" || lang === "javascript" || lang === "jsx") {
      // Imports
      const importMatch = line.match(/(?:import|from)\s+['"]([^'"]+)['"]/);
      if (importMatch?.[1]) {
        imports.push(importMatch[1]);
      }

      // Functions: (export)? (async)? function name(...)
      const fnMatch = line.match(
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z0-9_$]+)\s*(?:<[^()]*>)?\s*\(([^)]*)(\))?/,
      );
      if (fnMatch?.[1]) {
        const fnName = fnMatch[1];
        // A parameter list that continues on the next lines (Prettier output) is shown cut.
        const fnArgs = `${fnMatch[2]?.trim() ?? ""}${fnMatch[3] ? "" : "…"}`;
        symbols.push({
          name: fnName,
          kind: "function",
          line: lineNum,
          signature: `function ${fnName}(${fnArgs})`,
        });
        continue;
      }

      // Classes: (export)? class Name
      const classMatch = line.match(/^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_$]+)/);
      if (classMatch?.[1]) {
        const className = classMatch[1];
        symbols.push({
          name: className,
          kind: "class",
          line: lineNum,
          signature: `class ${className}`,
        });
        continue;
      }

      // Interfaces / Types: (export)? (interface|type) Name
      const typeMatch = line.match(/^\s*(?:export\s+)?(interface|type)\s+([A-Za-z0-9_$]+)/);
      if (typeMatch?.[1] && typeMatch[2]) {
        const typeKind = typeMatch[1];
        const typeName = typeMatch[2];
        symbols.push({
          name: typeName,
          kind: typeKind === "interface" ? "interface" : "type",
          line: lineNum,
          signature: `${typeKind} ${typeName}`,
        });
        continue;
      }

      // Exported const/let
      const constMatch = line.match(/^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/);
      if (constMatch?.[1]) {
        const constName = constMatch[1];
        symbols.push({
          name: constName,
          kind: "export",
          line: lineNum,
          signature: `export const ${constName}`,
        });
      }
    } else if (lang === "python") {
      // Imports
      const pyImport = line.match(
        /^\s*(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/,
      );
      if (pyImport) {
        const pyMod = pyImport[1] ?? pyImport[2];
        if (pyMod) {
          imports.push(pyMod);
        }
      }

      // def
      const defMatch = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)?/);
      if (defMatch?.[1]) {
        const defName = defMatch[1];
        const defArgs = defMatch[2]?.trim() ?? "";
        symbols.push({
          name: defName,
          kind: "function",
          line: lineNum,
          signature: `def ${defName}(${defArgs})`,
        });
        continue;
      }

      // class
      const classMatch = line.match(/^\s*class\s+([A-Za-z0-9_]+)/);
      if (classMatch?.[1]) {
        const className = classMatch[1];
        symbols.push({
          name: className,
          kind: "class",
          line: lineNum,
          signature: `class ${className}`,
        });
      }
    } else if (lang === "go") {
      // Imports: single (import "x", import alias "x") and grouped (import ( ... ))
      if (goImportBlock) {
        if (/^\s*\)/.test(line)) {
          goImportBlock = false;
        } else {
          const grouped = line.match(/^\s*(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/);
          if (grouped?.[1]) imports.push(grouped[1]);
        }
        continue;
      }
      if (/^\s*import\s*\(\s*$/.test(line)) {
        goImportBlock = true;
        continue;
      }
      const goImport = line.match(/^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/);
      if (goImport?.[1]) {
        imports.push(goImport[1]);
      }

      // func (generic type parameters allowed after the name)
      const funcMatch = line.match(
        /^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)/,
      );
      if (funcMatch?.[1]) {
        const funcName = funcMatch[1];
        const funcArgs = funcMatch[2]?.trim() ?? "";
        symbols.push({
          name: funcName,
          kind: "function",
          line: lineNum,
          signature: `func ${funcName}(${funcArgs})`,
        });
        continue;
      }

      // type
      const typeMatch = line.match(/^\s*type\s+([A-Za-z0-9_]+)\s+(struct|interface)/);
      if (typeMatch?.[1] && typeMatch[2]) {
        const typeName = typeMatch[1];
        const structOrInterface = typeMatch[2];
        symbols.push({
          name: typeName,
          kind: structOrInterface === "struct" ? "class" : "interface",
          line: lineNum,
          signature: `type ${typeName} ${structOrInterface}`,
        });
      }
    } else if (lang === "rust") {
      // Imports
      const rustImport = line.match(/^\s*(?:pub\s+)?use\s+([^;]+);/);
      if (rustImport?.[1]) {
        imports.push(rustImport[1].trim());
      }

      // fn
      const fnMatch = line.match(
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z0-9_]+)\s*(?:<[^()]*>)?\s*\(([^)]*)(\))?/,
      );
      if (fnMatch?.[1]) {
        const fnName = fnMatch[1];
        const fnArgs = `${fnMatch[2]?.trim() ?? ""}${fnMatch[3] ? "" : "…"}`;
        symbols.push({
          name: fnName,
          kind: "function",
          line: lineNum,
          signature: `fn ${fnName}(${fnArgs})`,
        });
        continue;
      }

      // struct / enum / trait
      const structMatch = line.match(
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(struct|enum|trait)\s+([A-Za-z0-9_]+)/,
      );
      if (structMatch?.[1] && structMatch[2]) {
        const kindStr = structMatch[1];
        const nameStr = structMatch[2];
        symbols.push({
          name: nameStr,
          kind: kindStr === "trait" ? "interface" : "class",
          line: lineNum,
          signature: `${kindStr} ${nameStr}`,
        });
      }
    } else if (lang === "java") {
      // Imports: import com.example.Foo;
      const javaImport = line.match(/^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+);/);
      if (javaImport?.[1]) {
        imports.push(javaImport[1]);
      }

      // class / interface / enum
      const classMatch = line.match(
        /^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp)\s+)*(class|interface|enum|record|@interface)\s+([A-Za-z0-9_$]+)/,
      );
      if (classMatch?.[1] && classMatch[2]) {
        const k = classMatch[1];
        const name = classMatch[2];
        symbols.push({
          name,
          kind: k === "interface" ? "interface" : "class",
          line: lineNum,
          signature: `${k} ${name}`,
        });
        continue;
      }

      // methods: public static void doSomething(...)
      const methodMatch = line.match(
        /^\s*(?:(?:public|protected|private|static|final|abstract|synchronized|default|native)\s+)+(?:<[^()]+>\s+)?([A-Za-z0-9_$.[\]]+(?:<[^()]*>)?(?:\[\])*)\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/,
      );
      if (methodMatch?.[2]) {
        const methodName = methodMatch[2];
        const ignored = new Set(["if", "for", "while", "catch", "switch", "return"]);
        if (!ignored.has(methodName)) {
          const retType = methodMatch[1] ?? "";
          const args = methodMatch[3]?.trim() ?? "";
          symbols.push({
            name: methodName,
            kind: "method",
            line: lineNum,
            signature: `${retType} ${methodName}(${args})`,
          });
        }
      }
    } else if (lang === "c" || lang === "cpp") {
      // Includes: #include <...> or #include "..."
      const incMatch = line.match(/^\s*#include\s+[<"]([^>"]+)[>"]/);
      if (incMatch?.[1]) {
        imports.push(incMatch[1]);
      }

      // class / struct
      const classMatch = line.match(/^\s*(?:class|struct)\s+([A-Za-z0-9_]+)/);
      if (classMatch?.[1]) {
        const name = classMatch[1];
        symbols.push({
          name,
          kind: "class",
          line: lineNum,
          signature: `class ${name}`,
        });
        continue;
      }

      // function: ReturnType name(args); statements (return foo(x);) are not definitions
      const isStatement =
        /^\s*(?:return|else|delete|throw|case|goto|new|using|typedef|co_return)\b/.test(line);
      const fnMatch = isStatement
        ? null
        : line.match(
            /^\s*(?:(?:inline|static|virtual|explicit|constexpr|extern)\s+)*(?:[A-Za-z0-9_:<>&*]+\s+)+[*&\s]*([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*(?:const)?\s*(?:\{|;)?$/,
          );
      if (fnMatch?.[1]) {
        const fnName = fnMatch[1];
        const ignored = new Set(["if", "for", "while", "switch", "return"]);
        if (!ignored.has(fnName)) {
          const fnArgs = fnMatch[2]?.trim() ?? "";
          symbols.push({
            name: fnName,
            kind: "function",
            line: lineNum,
            signature: `${fnName}(${fnArgs})`,
          });
        }
      }
    } else if (lang === "csharp") {
      // Usings: using System.IO;
      const usingMatch = line.match(/^\s*using\s+([A-Za-z0-9_.]+);/);
      if (usingMatch?.[1]) {
        imports.push(usingMatch[1]);
      }

      // class / interface / struct / enum
      const classMatch = line.match(
        /^\s*(?:(?:public|protected|private|internal|abstract|sealed|static|partial|readonly|ref|unsafe|new|file)\s+)*(class|interface|struct|enum|record)\s+([A-Za-z0-9_]+)/,
      );
      if (classMatch?.[1] && classMatch[2]) {
        const k = classMatch[1];
        const name = classMatch[2];
        symbols.push({
          name,
          kind: k === "interface" ? "interface" : "class",
          line: lineNum,
          signature: `${k} ${name}`,
        });
        continue;
      }

      // methods
      const methodMatch = line.match(
        /^\s*(?:(?:public|protected|private|internal|static|async|virtual|override|abstract|sealed|extern|unsafe|new|partial)\s+)+([A-Za-z0-9_?.[\]]+(?:<[^()]*>)?(?:\[\])*\??)\s+([A-Za-z0-9_]+)\s*(?:<[^()]*>)?\s*\(([^)]*)\)/,
      );
      if (methodMatch?.[2]) {
        const methodName = methodMatch[2];
        const ignored = new Set(["if", "for", "while", "catch", "switch", "return"]);
        if (!ignored.has(methodName)) {
          const retType = methodMatch[1] ?? "";
          const args = methodMatch[3]?.trim() ?? "";
          symbols.push({
            name: methodName,
            kind: "method",
            line: lineNum,
            signature: `${retType} ${methodName}(${args})`,
          });
        }
      }
    }
  }

  return { symbols, imports };
}

/**
 * File reference and dependency graph for personalized PageRank ranking.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §6.4
 */
/** Python "from ..pkg.mod import x": leading dots climb parents, the rest are folders. */
function resolvePythonRelative(dir: string, spec: string): string {
  const dots = spec.length - spec.replace(/^\.+/, "").length;
  const rest = spec.slice(dots).split(".").filter(Boolean).join("/");
  let base = dir;
  for (let i = 1; i < dots; i++) base = path.dirname(base);
  return path.normalize(path.join(base, rest));
}

export class FileGraph {
  private readonly nodes = new Map<string, FileNode>();
  private readonly edges = new Map<string, Set<string>>(); // src -> destinations

  addFile(file: FileNode): void {
    this.nodes.set(file.path, file);
    if (!this.edges.has(file.path)) {
      this.edges.set(file.path, new Set());
    }
  }

  addEdge(src: string, dst: string): void {
    let out = this.edges.get(src);
    if (!out) {
      out = new Set();
      this.edges.set(src, out);
    }
    out.add(dst);
  }

  getNodes(): Map<string, FileNode> {
    return this.nodes;
  }

  /**
   * Resolves inter-file import and unique symbol references.
   */
  resolveEdges(): void {
    const symbolToFiles = new Map<string, string[]>();
    const baseNameToPaths = new Map<string, string[]>();

    // Index unique symbols and file basenames once
    for (const [filePath, node] of this.nodes) {
      const baseName = path.basename(filePath, path.extname(filePath));
      let baseList = baseNameToPaths.get(baseName);
      if (!baseList) {
        baseList = [];
        baseNameToPaths.set(baseName, baseList);
      }
      baseList.push(filePath);

      for (const sym of node.symbols) {
        let fileList = symbolToFiles.get(sym.name);
        if (!fileList) {
          fileList = [];
          symbolToFiles.set(sym.name, fileList);
        }
        if (!fileList.includes(filePath)) {
          fileList.push(filePath);
        }
      }
    }

    const uniqueSymbolFile = new Map<string, string>();
    const uniqueTargetFullBaseToPaths = new Map<string, Set<string>>();
    for (const [symName, definingFiles] of symbolToFiles) {
      if (definingFiles.length === 1 && definingFiles[0]) {
        const targetPath = definingFiles[0];
        uniqueSymbolFile.set(symName, targetPath);
        const fullBase = path.basename(targetPath);
        let targets = uniqueTargetFullBaseToPaths.get(fullBase);
        if (!targets) {
          targets = new Set();
          uniqueTargetFullBaseToPaths.set(fullBase, targets);
        }
        targets.add(targetPath);
      }
    }

    const extensions = [
      "",
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      "/index.ts",
      "/index.js",
      "/__init__.py",
      ".py",
      ".go",
      ".rs",
      ".java",
      ".c",
      ".h",
      ".cpp",
    ];

    // Resolve imports and references
    for (const [filePath, node] of this.nodes) {
      if (node.imports.length === 0) continue;
      const dir = path.dirname(filePath);

      // 1. Resolve direct imports
      for (const rawImport of node.imports) {
        if (rawImport.startsWith(".")) {
          const candidateBase = (
            node.lang === "python"
              ? resolvePythonRelative(dir, rawImport)
              : path.normalize(path.join(dir, rawImport))
          ).replace(/\\/g, "/");
          for (const ext of extensions) {
            const candidate = candidateBase + ext;
            if (this.nodes.has(candidate)) {
              this.addEdge(filePath, candidate);
              break;
            }
          }
        } else {
          const slashIdx = rawImport.lastIndexOf("/");
          const importBase = slashIdx === -1 ? rawImport : rawImport.slice(slashIdx + 1);
          const matches = baseNameToPaths.get(importBase);
          if (matches) {
            for (const targetPath of matches) {
              this.addEdge(filePath, targetPath);
            }
          }
          // Check full-basename match for files with unique symbols
          const fullBaseTargets = uniqueTargetFullBaseToPaths.get(importBase);
          if (fullBaseTargets) {
            for (const targetPath of fullBaseTargets) {
              if (targetPath !== filePath) {
                this.addEdge(filePath, targetPath);
              }
            }
          }
        }
      }

      // 2. Resolve unique symbol references: identifiers in import text, exact match
      const seenIdents = new Set<string>();
      for (const spec of node.imports) {
        for (const ident of spec.split(/[^A-Za-z0-9_$]+/)) {
          if (ident.length < 2 || seenIdents.has(ident)) continue;
          seenIdents.add(ident);
          const targetPath = uniqueSymbolFile.get(ident);
          if (targetPath && targetPath !== filePath) this.addEdge(filePath, targetPath);
        }
      }
    }
  }

  /**
   * Personalized PageRank algorithm:
   * Damping factor default = 0.85, 20 iterations.
   * Teleport/personalization vector concentrates on seeds (e.g. working set, active files, query hits).
   */
  computePersonalizedPageRank(seeds: string[], options: PageRankOptions = {}): Map<string, number> {
    const damping = options.damping ?? 0.85;
    const iterations = options.iterations ?? 20;

    const paths = Array.from(this.nodes.keys());
    const n = paths.length;
    if (n === 0) return new Map();

    const idxByPath = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const p = paths[i];
      if (p !== undefined) idxByPath.set(p, i);
    }

    const seedIndices: number[] = [];
    for (const s of seeds) {
      const idx = idxByPath.get(s);
      if (idx !== undefined) seedIndices.push(idx);
    }

    const teleport = new Float64Array(n);
    if (seedIndices.length > 0) {
      const prob = 1.0 / seedIndices.length;
      for (const idx of seedIndices) teleport[idx] = prob;
    } else {
      teleport.fill(1.0 / n);
    }

    const outEdges: number[][] = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = paths[i] ?? "";
      const targets: number[] = [];
      for (const dst of this.edges.get(p) ?? []) {
        const dstIdx = idxByPath.get(dst);
        if (dstIdx !== undefined) targets.push(dstIdx);
      }
      outEdges[i] = targets;
    }

    let ranks = new Float64Array(n);
    ranks.fill(1.0 / n);
    let nextRanks = new Float64Array(n);

    // Power iterations over dense typed arrays (avoids per-iteration Map/string churn).
    for (let iter = 0; iter < iterations; iter++) {
      for (let i = 0; i < n; i++) {
        nextRanks[i] = (1.0 - damping) * (teleport[i] ?? 0);
      }

      let sinkRank = 0;
      for (let src = 0; src < n; src++) {
        const currentRank = ranks[src] ?? 0;
        const edges = outEdges[src];
        if (!edges || edges.length === 0) {
          sinkRank += currentRank;
        } else {
          const distributed = (damping * currentRank) / edges.length;
          for (let j = 0; j < edges.length; j++) {
            const dst = edges[j] as number;
            nextRanks[dst] = (nextRanks[dst] ?? 0) + distributed;
          }
        }
      }

      if (sinkRank > 0) {
        const sinkContrib = damping * sinkRank;
        for (let i = 0; i < n; i++) {
          nextRanks[i] = (nextRanks[i] ?? 0) + sinkContrib * (teleport[i] ?? 0);
        }
      }

      const swap = ranks;
      ranks = nextRanks;
      nextRanks = swap;
    }

    const result = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const p = paths[i];
      if (p !== undefined) result.set(p, ranks[i] ?? 0);
    }
    return result;
  }
}

/**
 * Format repo-map slice for context injection.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §6.4
 */
export function formatRepoMapSlice(
  rankedFiles: Array<{ path: string; symbols: ExtractedSymbol[] }>,
  maxTokens: number = 2000,
): string {
  const lines: string[] = [];
  let tokenEstimate = 0;

  for (const file of rankedFiles) {
    const fileHeader = file.path;
    const headerTokens = Math.ceil(fileHeader.length / 4);

    if (tokenEstimate + headerTokens > maxTokens && lines.length > 0) {
      break;
    }

    lines.push(fileHeader);
    tokenEstimate += headerTokens;

    for (const sym of file.symbols) {
      const lineStr = `  ${sym.signature ?? sym.name}`;
      const lineTokens = Math.ceil(lineStr.length / 4);

      if (tokenEstimate + lineTokens > maxTokens) {
        break;
      }

      lines.push(lineStr);
      tokenEstimate += lineTokens;
    }
  }

  return lines.join("\n");
}

/**
 * Recursively walks workspace files respecting ignore files, size caps, and secret exclusions.
 */
export async function walkWorkspaceFiles(
  workspaceRoot: string,
  options?: WalkOptions,
): Promise<string[]> {
  const result: string[] = [];
  const maxFiles = options?.maxFiles ?? 10000;
  const customExcludeMatchers = (options?.exclude ?? []).map((pattern) =>
    picomatch(pattern, { dot: true }),
  );

  // Paths and ignore rules are relative to the real workspace root even when a subfolder is walked.
  const root = options?.root ?? workspaceRoot;
  // .gitignore applies per directory (nested files, negation); .rylowignore is a root-level extra
  // with the same syntax (negation, anchoring, directory-only patterns).
  let rylowRules: ReturnType<typeof parseGitignore> = [];
  try {
    const rylowignoreContent = await fs.readFile(path.join(root, ".rylowignore"), "utf-8");
    rylowRules = parseGitignore(rylowignoreContent.replace(/^\uFEFF/, ""), root);
  } catch {
    // No .rylowignore
  }
  const rylowIgnores = (absPath: string, isDir: boolean): boolean => {
    let ignored = false;
    for (const rule of rylowRules) {
      if (rule.dirOnly && !isDir) continue;
      const rel = path.relative(rule.base, absPath).replace(/\\/g, "/");
      if (rel === "" || rel.startsWith("..")) continue;
      if (rule.match(rel)) ignored = !rule.negate;
    }
    return ignored;
  };

  async function walk(currentDir: string, gitignore: GitIgnore): Promise<void> {
    if (options?.signal?.aborted || result.length >= maxFiles) return;

    let dirents: Dirent[];
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));

    for (const dirent of dirents) {
      if (options?.signal?.aborted || result.length >= maxFiles) return;
      const entry = dirent.name;
      if (DEFAULT_IGNORE_DIRS.has(entry)) continue;
      // Links are never followed: loops end and nothing outside the workspace is read.
      if (dirent.isSymbolicLink()) continue;

      const fullPath = path.join(currentDir, entry);
      const relPath = path.relative(root, fullPath).replace(/\\/g, "/");

      // Check hard secret exclusions
      if (isSecretPath(fullPath)) continue;

      const isDir = dirent.isDirectory();
      const isFile = dirent.isFile();

      // Check ignore matchers
      const isIgnored =
        gitignore.ignores(fullPath, isDir) ||
        rylowIgnores(fullPath, isDir) ||
        customExcludeMatchers.some((m) => m(relPath) || m(entry));
      if (isIgnored) continue;

      if (isDir) {
        const childIgnore = await gitignore.descend(fullPath);
        if (options?.signal?.aborted) return;
        await walk(fullPath, childIgnore);
        continue;
      }

      if (!isFile) {
        let fallbackStat: import("node:fs").Stats;
        try {
          fallbackStat = await fs.stat(fullPath);
        } catch {
          continue;
        }
        if (options?.signal?.aborted) return;
        if (fallbackStat.isDirectory()) {
          const childIgnore = await gitignore.descend(fullPath);
          if (options?.signal?.aborted) return;
          await walk(fullPath, childIgnore);
          continue;
        }
        if (!fallbackStat.isFile()) continue;
      }

      const lang = detectLanguage(entry);
      if (options?.codeOnly && lang === "unknown") continue;

      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(fullPath);
      } catch {
        continue;
      }
      if (options?.signal?.aborted) return;

      // Skip files > 1 MB
      if (stat.size > 1024 * 1024) continue;
      options?.statCache?.set(relPath, { mtimeMs: stat.mtimeMs, size: stat.size });

      // Check binary for unknown file extensions
      if (lang === "unknown") {
        let fd: fs.FileHandle | null = null;
        try {
          fd = await fs.open(fullPath, "r");
          const buffer = Buffer.alloc(8192);
          const { bytesRead } = await fd.read(buffer, 0, 8192, 0);
          if (isBinaryBuffer(buffer.subarray(0, bytesRead))) {
            continue;
          }
        } catch {
          continue;
        } finally {
          await fd?.close();
        }
      }

      result.push(relPath);
      if (result.length >= maxFiles) return;
    }
  }

  await walk(workspaceRoot, await GitIgnore.forDir(options?.root ?? workspaceRoot, workspaceRoot));
  return result;
}

interface CachedFileInfo {
  mtimeMs: number;
  size: number;
  node: FileNode;
}

/**
 * In-memory repository map cache and incremental indexer.
 * Guarantees P11 (cold build < 10s for 5k) and P12 (incremental < 300ms for 10 files).
 */
export class RepoMapIndex {
  private readonly fileCache = new Map<string, CachedFileInfo>();
  /** The resolved import graph of fileCache; rebuilt only after the cache changes. */
  private graph: FileGraph | undefined;
  clear(): void {
    this.fileCache.clear();
    this.graph = undefined;
  }

  /**
   * Builds repo map slice with personalized PageRank.
   */
  async buildRepoMap(workspaceRoot: string, options?: RepoMapBuildOptions): Promise<RepoMapResult> {
    const startTime = performance.now();

    if (options?.forceFullRebuild) {
      this.clear();
    }

    // 1. Walk workspace files (collecting stats in the same pass to skip duplicate stat calls)
    const targetDir = options?.path ? path.resolve(workspaceRoot, options.path) : workspaceRoot;
    const statCache = new Map<string, { mtimeMs: number; size: number }>();
    const allFiles = await walkWorkspaceFiles(targetDir, {
      root: workspaceRoot,
      exclude: options?.exclude,
      maxFiles: options?.maxFiles,
      codeOnly: options?.codeOnly,
      signal: options?.signal,
      statCache,
    });
    if (options?.signal?.aborted) {
      return {
        map: "",
        files: 0,
        engine: "regex",
        stale: true,
        durationMs: performance.now() - startTime,
      };
    }

    const currentFileSet = new Set(allFiles);

    // 2. Incremental stat & parse (bounded concurrency to avoid sequential I/O latency & EMFILE)
    const STAT_BATCH = 32;
    for (let i = 0; i < allFiles.length; i += STAT_BATCH) {
      if (options?.signal?.aborted) {
        return {
          map: "",
          files: 0,
          engine: "regex",
          stale: true,
          durationMs: performance.now() - startTime,
        };
      }
      const batch = allFiles.slice(i, i + STAT_BATCH);
      await Promise.all(
        batch.map(async (relPath) => {
          if (options?.signal?.aborted) return;
          const fullPath = path.join(workspaceRoot, relPath);
          let stat = statCache.get(relPath);
          if (!stat) {
            try {
              const s = await fs.stat(fullPath);
              stat = { mtimeMs: s.mtimeMs, size: s.size };
            } catch {
              return;
            }
          }

          const cached = this.fileCache.get(relPath);
          if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return;
          }

          const lang = detectLanguage(relPath);
          if (lang === "unknown") {
            // Non-code files yield no symbols or imports; skip reading up to 1 MB per file.
            this.graph = undefined;
            this.fileCache.set(relPath, {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              node: { path: relPath, lang, symbols: [], imports: [] },
            });
            return;
          }

          try {
            const content = await fs.readFile(fullPath, {
              encoding: "utf-8",
              signal: options?.signal,
            });
            if (options?.signal?.aborted) return;
            if (isMinifiedContent(content)) {
              // Cached as an empty node so it is not re-read on every build.
              this.graph = undefined;
              this.fileCache.set(relPath, {
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                node: { path: relPath, lang, symbols: [], imports: [] },
              });
              return;
            }
            const { symbols, imports } = extractSymbolsRegex(content, lang);
            this.graph = undefined;
            this.fileCache.set(relPath, {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              node: {
                path: relPath,
                lang,
                symbols,
                imports,
              },
            });
          } catch {
            // Read or parse failure, skip
          }
        }),
      );
    }
    if (options?.signal?.aborted) {
      return {
        map: "",
        files: 0,
        engine: "regex",
        stale: true,
        durationMs: performance.now() - startTime,
      };
    }

    // Prune deleted files. A subfolder build only knows its own prefix: entries elsewhere stay.
    const prefix = options?.path
      ? `${path.relative(workspaceRoot, targetDir).replace(/\\/g, "/")}/`
      : "";
    for (const cachedPath of this.fileCache.keys()) {
      if (prefix && !cachedPath.startsWith(prefix)) continue;
      if (!currentFileSet.has(cachedPath)) {
        this.graph = undefined;
        this.fileCache.delete(cachedPath);
      }
    }

    return this.rank(options, startTime);
  }

  /**
   * Re-ranks the files already indexed, without walking the disk: cheap enough
   * to run every turn with the files read, edited or mentioned so far as seeds.
   * Returns an empty map when nothing has been indexed yet.
   */
  rankFromCache(options?: RepoMapBuildOptions): RepoMapResult {
    return this.rank(options, performance.now());
  }

  private rank(options: RepoMapBuildOptions | undefined, startTime: number): RepoMapResult {
    // 3. Build graph (once per index change: re-ranking a turn reuses it)
    let graph = this.graph;
    if (!graph) {
      graph = new FileGraph();
      for (const cached of this.fileCache.values()) {
        graph.addFile(cached.node);
      }
      graph.resolveEdges();
      this.graph = graph;
    }

    // 4. Determine seeds for personalized PageRank
    const seeds: string[] = [];

    // Query term seeds
    if (options?.query && options.query.trim().length > 0) {
      const queryTerms = options.query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 3);
      for (const [relPath, cached] of this.fileCache) {
        const lowerPath = relPath.toLowerCase();
        let matchCount = 0;
        for (const term of queryTerms) {
          if (lowerPath.includes(term)) matchCount++;
          if (cached.node.symbols.some((s) => s.name.toLowerCase().includes(term))) {
            matchCount += 2;
          }
        }
        if (matchCount > 0) {
          seeds.push(relPath);
        }
      }
    }

    // Working set seeds
    if (options?.workingSet) {
      for (const ws of options.workingSet) {
        const norm = ws.replace(/\\/g, "/");
        if (this.fileCache.has(norm) && !seeds.includes(norm)) {
          seeds.push(norm);
        }
      }
    }

    // Entry point seeds fallback
    if (seeds.length === 0) {
      const entryPoints = [
        "index.ts",
        "index.js",
        "src/index.ts",
        "src/index.js",
        "main.py",
        "app.py",
        "main.go",
        "main.rs",
        "src/main.rs",
        "App.java",
        "Program.cs",
      ];
      for (const ep of entryPoints) {
        if (this.fileCache.has(ep)) {
          seeds.push(ep);
        }
      }
    }

    // 5. Compute PageRank
    const ranks = graph.computePersonalizedPageRank(seeds, {
      damping: 0.85,
      iterations: 20,
    });

    // 6. Rank files by score desc
    const rankedFiles = Array.from(this.fileCache.values())
      .map((cached) => ({
        path: cached.node.path,
        symbols: cached.node.symbols,
        rank: ranks.get(cached.node.path) ?? 0,
      }))
      .sort((a, b) => b.rank - a.rank);

    // 7. Format slice
    const maxTokens = options?.maxTokens ?? 2000;
    const mapSlice = formatRepoMapSlice(rankedFiles, maxTokens);
    const durationMs = performance.now() - startTime;

    return {
      map: mapSlice,
      files: this.fileCache.size,
      engine: "regex",
      stale: false,
      durationMs,
    };
  }

  dispose(): void {
    this.clear();
  }
}

let defaultRepoMapIndex: RepoMapIndex | null = null;

/**
 * Convenience helper to build or query the repository map.
 */
export async function buildRepoMap(
  workspaceRoot: string,
  options?: RepoMapBuildOptions,
): Promise<RepoMapResult> {
  if (!defaultRepoMapIndex) {
    defaultRepoMapIndex = new RepoMapIndex();
  }
  return defaultRepoMapIndex.buildRepoMap(workspaceRoot, options);
}
