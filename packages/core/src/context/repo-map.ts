import { Parser } from "web-tree-sitter";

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

/**
 * Detect language by file extension.
 */
export function detectLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts"))
    return "typescript";
  if (lower.endsWith(".tsx")) return "tsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs"))
    return "javascript";
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".java")) return "java";
  return "unknown";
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
        /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/,
      );
      if (fnMatch?.[1]) {
        const fnName = fnMatch[1];
        const fnArgs = fnMatch[2]?.trim() ?? "";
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
      const defMatch = line.match(/^\s*def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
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
      // func
      const funcMatch = line.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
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
      // fn
      const fnMatch = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
      if (fnMatch?.[1]) {
        const fnName = fnMatch[1];
        const fnArgs = fnMatch[2]?.trim() ?? "";
        symbols.push({
          name: fnName,
          kind: "function",
          line: lineNum,
          signature: `fn ${fnName}(${fnArgs})`,
        });
        continue;
      }

      // struct / enum / trait
      const structMatch = line.match(/^\s*(?:pub\s+)?(struct|enum|trait)\s+([A-Za-z0-9_]+)/);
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
    }
  }

  return { symbols, imports };
}

/**
 * Lazy Tree-sitter WASM loader and parser manager.
 * Normative reference: docs/blueprint/TECH_STACK_DECISION.md spike S5
 */
export class TreeSitterGrammarLoader {
  private parser: Parser | null = null;
  private isInitialized = false;
  private initDurationMs = 0;

  async init(): Promise<number> {
    if (this.isInitialized && this.parser) {
      return this.initDurationMs;
    }

    const start = performance.now();
    await Parser.init();
    this.parser = new Parser();
    this.initDurationMs = performance.now() - start;
    this.isInitialized = true;
    return this.initDurationMs;
  }

  getInitDurationMs(): number {
    return this.initDurationMs;
  }

  isReady(): boolean {
    return this.isInitialized && this.parser !== null;
  }

  async extractSymbols(
    content: string,
    lang: string,
  ): Promise<{ symbols: ExtractedSymbol[]; imports: string[]; source: "tree-sitter" | "regex" }> {
    // If not initialized or language grammar is not yet wired, fall back to regex
    const regexResult = extractSymbolsRegex(content, lang);
    return {
      symbols: regexResult.symbols,
      imports: regexResult.imports,
      source: "regex",
    };
  }

  dispose(): void {
    if (this.parser) {
      this.parser.delete();
      this.parser = null;
      this.isInitialized = false;
    }
  }
}

/**
 * File reference and dependency graph for personalized PageRank ranking.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §6.4
 */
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

  /**
   * Personalized PageRank algorithm:
   * Damping factor default = 0.85, 20 iterations.
   * Teleport/personalization vector concentrates on seeds (e.g. working set, active files).
   */
  computePersonalizedPageRank(seeds: string[], options: PageRankOptions = {}): Map<string, number> {
    const damping = options.damping ?? 0.85;
    const iterations = options.iterations ?? 20;

    const paths = Array.from(this.nodes.keys());
    const n = paths.length;
    if (n === 0) return new Map();

    const validSeeds = seeds.filter((s) => this.nodes.has(s));
    const teleportSeeds = validSeeds.length > 0 ? validSeeds : paths;
    const teleportProb = 1.0 / teleportSeeds.length;

    // Teleport vector
    const teleport = new Map<string, number>();
    for (const p of paths) {
      teleport.set(p, teleportSeeds.includes(p) ? teleportProb : 0);
    }

    // Initial rank distribution
    let ranks = new Map<string, number>();
    const initialProb = 1.0 / n;
    for (const p of paths) {
      ranks.set(p, initialProb);
    }

    // Power iterations
    for (let iter = 0; iter < iterations; iter++) {
      const nextRanks = new Map<string, number>();
      for (const p of paths) {
        nextRanks.set(p, (1.0 - damping) * (teleport.get(p) ?? 0));
      }

      let sinkRank = 0;
      for (const src of paths) {
        const currentRank = ranks.get(src) ?? 0;
        const outEdges = Array.from(this.edges.get(src) ?? []).filter((dst) => this.nodes.has(dst));

        if (outEdges.length === 0) {
          sinkRank += currentRank;
        } else {
          const distributed = (damping * currentRank) / outEdges.length;
          for (const dst of outEdges) {
            nextRanks.set(dst, (nextRanks.get(dst) ?? 0) + distributed);
          }
        }
      }

      // Distribute sink rank across teleport vector
      if (sinkRank > 0) {
        for (const p of paths) {
          nextRanks.set(p, (nextRanks.get(p) ?? 0) + damping * sinkRank * (teleport.get(p) ?? 0));
        }
      }

      ranks = nextRanks;
    }

    return ranks;
  }
}

/**
 * Format repo-map slice for context injection.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §6.4
 */
export function formatRepoMapSlice(
  rankedFiles: Array<{ path: string; symbols: ExtractedSymbol[] }>,
  maxTokens: number = 1000,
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
