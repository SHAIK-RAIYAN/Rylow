import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, resolveInJail } from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";
import { isBinaryBuffer } from "../fs/diff-util.js";

const execFileAsync = promisify(execFile);

export const grepInputSchema = z.object({
  pattern: z
    .string()
    .describe(
      "Search pattern (regular expression by default, or literal string if regex is false).",
    ),
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative file or directory path to search (default '.')."),
  glob: z.string().optional().describe("Optional glob filter for included files (e.g. '*.ts')."),
  regex: z
    .boolean()
    .default(true)
    .describe("Interpret pattern as a regular expression when true, or fixed string when false."),
  caseInsensitive: z
    .boolean()
    .default(false)
    .describe("Perform case-insensitive matching when true."),
  mode: z
    .enum(["files", "content", "count"])
    .default("files")
    .describe(
      "Output mode: 'files' (matching paths), 'content' (matching lines), or 'count' (match counts).",
    ),
  context: z
    .number()
    .int()
    .min(0)
    .max(10)
    .default(0)
    .describe("Number of context lines before and after each content match (0 to 10)."),
  maxResults: z
    .number()
    .int()
    .max(2000)
    .default(200)
    .describe("Maximum number of matches to return (default 200, max 2000)."),
});
export type GrepInput = z.infer<typeof grepInputSchema>;

export const grepResultItemSchema = z.object({
  path: z.string(),
  line: z.number().optional(),
  text: z.string().optional(),
  count: z.number().optional(),
});
export type GrepResultItem = z.infer<typeof grepResultItemSchema>;

export const grepOutputSchema = z.object({
  engine: z.enum(["ripgrep", "js"]),
  results: z.array(grepResultItemSchema),
  truncated: z.boolean(),
});
export type GrepOutput = z.infer<typeof grepOutputSchema>;

export const grepContract: ToolContract<GrepInput, GrepOutput> = defineToolContract({
  name: "grep",
  description:
    "Searches for regex or fixed strings across files using ripgrep when available, with a pure JS fallback. Returns matching files, content lines, or match counts.",
  inputSchema: grepInputSchema,
  outputSchema: grepOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

let cachedRipgrepAvailable: boolean | null = null;

export async function isRipgrepAvailable(): Promise<boolean> {
  if (cachedRipgrepAvailable !== null) return cachedRipgrepAvailable;
  try {
    const { stdout } = await execFileAsync("rg", ["--version"]);
    cachedRipgrepAvailable = stdout.toLowerCase().includes("ripgrep");
  } catch {
    cachedRipgrepAvailable = false;
  }
  return cachedRipgrepAvailable;
}

/**
 * Pure JavaScript fallback grep implementation.
 */
export async function executeJsGrep(
  input: GrepInput,
  searchDir: string,
  workspaceRoot: string,
): Promise<GrepOutput> {
  const maxResults = input.maxResults ?? 200;
  const results: GrepResultItem[] = [];
  let truncated = false;

  let patternRegex: RegExp;
  try {
    const flags = input.caseInsensitive ? "i" : "";
    if (input.regex) {
      patternRegex = new RegExp(input.pattern, flags);
    } else {
      const escaped = input.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      patternRegex = new RegExp(escaped, flags);
    }
  } catch (err: unknown) {
    throw new Error(`Invalid regex pattern: ${(err as Error).message}`);
  }

  const globMatcher = input.glob ? picomatch(input.glob, { dot: true, matchBase: true }) : null;

  async function walk(currentDir: string): Promise<void> {
    if (results.length >= maxResults) {
      truncated = true;
      return;
    }

    let entries: string[];
    try {
      entries = await fs.readdir(currentDir);
    } catch {
      return;
    }

    // Sort entries for deterministic output
    entries.sort();

    for (const entry of entries) {
      if (entry === "node_modules" || entry === ".git" || entry === "dist" || entry === ".rylow") {
        continue;
      }

      const fullPath = path.join(currentDir, entry);
      if (isSecretPath(fullPath)) {
        continue;
      }

      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(fullPath);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        await walk(fullPath);
      } else {
        // Skip files > 1 MB in JS fallback
        if (stat.size > 1024 * 1024) continue;

        const relToWorkspace = path
          .relative(canonicalWorkspaceRoot(workspaceRoot), fullPath)
          .replace(/\\/g, "/");

        if (globMatcher && !globMatcher(relToWorkspace) && !globMatcher(entry)) {
          continue;
        }

        let buf: Buffer;
        try {
          buf = await fs.readFile(fullPath);
        } catch {
          continue;
        }

        if (isBinaryBuffer(buf)) continue;

        const content = buf.toString("utf8");
        const lines = content.split(/\r?\n/);
        let matchCount = 0;
        const matchingIndices: number[] = [];

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const lineText = lines[lineIdx] ?? "";
          if (patternRegex.test(lineText)) {
            matchCount += 1;
            matchingIndices.push(lineIdx);
          }
        }

        if (matchCount > 0) {
          if (input.mode === "files") {
            results.push({ path: relToWorkspace });
            if (results.length >= maxResults) {
              truncated = true;
              return;
            }
          } else if (input.mode === "count") {
            results.push({ path: relToWorkspace, count: matchCount });
            if (results.length >= maxResults) {
              truncated = true;
              return;
            }
          } else if (input.mode === "content") {
            const contextRadius = input.context ?? 0;
            const lineIndicesToInclude = new Set<number>();

            for (const matchIdx of matchingIndices) {
              const start = Math.max(0, matchIdx - contextRadius);
              const end = Math.min(lines.length - 1, matchIdx + contextRadius);
              for (let i = start; i <= end; i++) {
                lineIndicesToInclude.add(i);
              }
            }

            const sortedIndices = Array.from(lineIndicesToInclude).sort((a, b) => a - b);
            for (const idx of sortedIndices) {
              results.push({
                path: relToWorkspace,
                line: idx + 1,
                text: lines[idx] ?? "",
              });
              if (results.length >= maxResults) {
                truncated = true;
                return;
              }
            }
          }
        }
      }
    }
  }

  await walk(searchDir);

  return {
    engine: "js",
    results,
    truncated,
  };
}

interface RipgrepJsonLine {
  type?: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
    submatches?: Array<{ match?: { text?: string } }>;
  };
}

/**
 * Ripgrep implementation parsing JSON stream.
 */
export async function executeRipgrep(
  input: GrepInput,
  searchDir: string,
  workspaceRoot: string,
): Promise<GrepOutput> {
  const args = ["--json"];

  if (input.caseInsensitive) {
    args.push("-i");
  }
  if (!input.regex) {
    args.push("-F");
  }
  if (input.glob) {
    args.push("--glob", input.glob);
  }
  if (input.context > 0) {
    args.push("-C", String(input.context));
  }

  // Common ignores
  args.push("--glob", "!node_modules/**");
  args.push("--glob", "!.git/**");
  args.push("--glob", "!dist/**");
  args.push("--glob", "!.rylow/**");

  // Secret ignores
  args.push("--glob", "!.env*");
  args.push("--glob", "!*.key");
  args.push("--glob", "!*.pem");
  args.push("--glob", "!.npmrc");
  args.push("--glob", "!id_rsa*");
  args.push("--glob", "!id_ed25519*");

  args.push(input.pattern, searchDir);

  let stdout: string;
  try {
    const res = await execFileAsync("rg", args, { maxBuffer: 10 * 1024 * 1024 });
    stdout = res.stdout;
  } catch (err: unknown) {
    // ripgrep exits with code 1 if no matches found
    if ((err as { code?: number }).code === 1) {
      return {
        engine: "ripgrep",
        results: [],
        truncated: false,
      };
    }
    throw err;
  }

  const lines = stdout.split(/\r?\n/);
  const maxResults = input.maxResults ?? 200;
  const results: GrepResultItem[] = [];
  const filesSeen = new Set<string>();
  const fileCounts = new Map<string, number>();
  let truncated = false;

  for (const line of lines) {
    if (!line.trim()) continue;

    let parsed: RipgrepJsonLine;
    try {
      parsed = JSON.parse(line) as RipgrepJsonLine;
    } catch {
      continue;
    }

    const type = parsed.type;
    const rawPath = parsed.data?.path?.text;
    if (!rawPath) continue;

    const canonicalRoot = canonicalWorkspaceRoot(workspaceRoot);
    const fullPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(canonicalRoot, rawPath);

    if (isSecretPath(fullPath)) {
      continue;
    }

    const relPath = path.relative(canonicalRoot, fullPath).replace(/\\/g, "/");

    if (type === "match") {
      const lineNum = parsed.data?.line_number;
      const text = parsed.data?.lines?.text?.replace(/\r?\n$/, "");

      if (input.mode === "files") {
        if (!filesSeen.has(relPath)) {
          filesSeen.add(relPath);
          results.push({ path: relPath });
          if (results.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      } else if (input.mode === "count") {
        const cur = fileCounts.get(relPath) ?? 0;
        fileCounts.set(relPath, cur + 1);
      } else if (input.mode === "content") {
        results.push({
          path: relPath,
          line: lineNum,
          text,
        });
        if (results.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    } else if (type === "context" && input.mode === "content") {
      const lineNum = parsed.data?.line_number;
      const text = parsed.data?.lines?.text?.replace(/\r?\n$/, "");
      results.push({
        path: relPath,
        line: lineNum,
        text,
      });
      if (results.length >= maxResults) {
        truncated = true;
        break;
      }
    }
  }

  if (input.mode === "count") {
    // Sort keys for deterministic output
    const sortedPaths = Array.from(fileCounts.keys()).sort();
    for (const p of sortedPaths) {
      results.push({ path: p, count: fileCounts.get(p) ?? 0 });
      if (results.length >= maxResults) {
        truncated = true;
        break;
      }
    }
  }

  return {
    engine: "ripgrep",
    results,
    truncated,
  };
}

export interface ExecuteGrepOptions {
  forceEngine?: "ripgrep" | "js" | undefined;
}

export async function executeGrep(
  input: GrepInput,
  workspaceRoot: string,
  options?: ExecuteGrepOptions,
): Promise<ToolExecutionResult<GrepOutput>> {
  const check = resolveInJail(input.path || ".", { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (!existsSync(check.resolvedPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: Search path not found at '${input.path}'`,
      code: "NOT_FOUND",
    };
  }

  const forceEngine = options?.forceEngine;
  let useRg = false;

  if (forceEngine === "ripgrep") {
    useRg = true;
  } else if (forceEngine === "js") {
    useRg = false;
  } else {
    useRg = await isRipgrepAvailable();
  }

  try {
    if (useRg) {
      const rgOut = await executeRipgrep(input, check.resolvedPath, workspaceRoot);
      return {
        ok: true,
        data: rgOut,
      };
    }
    const jsOut = await executeJsGrep(input, check.resolvedPath, workspaceRoot);
    return {
      ok: true,
      data: jsOut,
    };
  } catch (err: unknown) {
    // If ripgrep failed unexpectedly and wasn't forced, fallback to pure JS
    if (useRg && forceEngine !== "ripgrep") {
      try {
        const jsOut = await executeJsGrep(input, check.resolvedPath, workspaceRoot);
        return {
          ok: true,
          data: jsOut,
        };
      } catch (jsErr: unknown) {
        return {
          ok: false,
          error: (jsErr as Error).message || String(jsErr),
          code: "GREP_FAILED",
        };
      }
    }

    return {
      ok: false,
      error: (err as Error).message || String(err),
      code: "GREP_FAILED",
    };
  }
}
