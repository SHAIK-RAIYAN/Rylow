import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Tools whose successful result is followed by a quick syntax check of the file they wrote. */
export const SYNTAX_CHECKED_TOOLS: ReadonlySet<string> = new Set([
  "edit_file",
  "write_file",
  "apply_patch",
]);

const MAX_BYTES = 1024 * 1024;
const TS_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);

type TsLike = {
  transpileModule: (
    code: string,
    opts: { fileName: string; reportDiagnostics: boolean; compilerOptions: object },
  ) => {
    diagnostics?: Array<{ messageText: unknown; start?: number }>;
  };
  flattenDiagnosticMessageText: (m: unknown, nl: string) => string;
};
let tsModule: Promise<TsLike | undefined> | undefined;

/** TypeScript's parser, only when it is installed next to the project or Rylow. Never required. */
function loadTypeScript(): Promise<TsLike | undefined> {
  const name = "typescript";
  tsModule ??= import(/* @vite-ignore */ name)
    .then((m: { default?: Partial<TsLike> } & Partial<TsLike>) => {
      const ts = m.default?.transpileModule ? m.default : m;
      // Newer native builds of TypeScript expose no transpile API: then there is no check.
      return typeof ts.transpileModule === "function" ? (ts as TsLike) : undefined;
    })
    .catch(() => undefined);
  return tsModule;
}

/** Files the call wrote, from its arguments. */
export function writtenPaths(tool: string, args: unknown): string[] {
  if (args === null || typeof args !== "object") return [];
  const a = args as Record<string, unknown>;
  if (tool === "apply_patch") {
    const patch =
      typeof a.patch === "string" ? a.patch : typeof a.input === "string" ? a.input : "";
    return [...patch.matchAll(/^\*\*\* (?:Update|Add) File:\s*(.+)$/gm)].map((m) =>
      (m[1] ?? "").trim(),
    );
  }
  return typeof a.path === "string" ? [a.path] : [];
}

function lineOf(code: string, pos: number | undefined): number {
  if (pos === undefined) return 1;
  let line = 1;
  for (let i = 0; i < pos && i < code.length; i++) if (code[i] === "\n") line++;
  return line;
}

/** One-line problem for a file, or undefined when it parses, the type is unknown, or no parser is available. */
export async function checkSyntax(file: string, code: string): Promise<string | undefined> {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file).toLowerCase();
  if (ext === ".json") {
    // tsconfig and similar files allow comments and trailing commas.
    if (/^(tsconfig|jsconfig|biome|\.eslintrc|\.babelrc)/.test(base) || base.endsWith("rc.json")) {
      return undefined;
    }
    try {
      JSON.parse(code);
    } catch (err) {
      return `invalid JSON: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`;
    }
    return undefined;
  }
  if (TS_EXT.has(ext)) {
    const ts = await loadTypeScript();
    if (!ts) return undefined;
    const out = ts.transpileModule(code, {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { allowJs: true, jsx: 1 },
    });
    const first = out.diagnostics?.[0];
    if (!first) return undefined;
    return `syntax error at line ${lineOf(code, first.start)}: ${ts.flattenDiagnosticMessageText(first.messageText, " ").slice(0, 120)}`;
  }
  return undefined;
}

/** Problems (one line each) in the files a successful write call touched. Never throws. */
export async function syntaxProblems(
  projectRoot: string,
  tool: string,
  args: unknown,
): Promise<string[]> {
  const out: string[] = [];
  for (const rel of writtenPaths(tool, args).slice(0, 5)) {
    try {
      const abs = path.resolve(projectRoot, rel);
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      const problem = await checkSyntax(abs, await fs.readFile(abs, "utf8"));
      if (problem) out.push(`${rel}: ${problem}`);
    } catch {
      // unreadable or gone: nothing to report
    }
  }
  return out;
}
