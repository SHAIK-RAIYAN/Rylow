import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as readline from "node:readline";
import { promisify } from "node:util";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import {
  canonicalWorkspaceRoot,
  isSecretPath,
  redactSecrets,
  resolveInJail,
  walkFiles,
} from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";
import { isBinaryBuffer } from "../fs/diff-util.js";

const execFileAsync = promisify(execFile);

export const grepInputSchema = z.object({
  pattern: z
    .string()
    .describe("Text to search for: a regular expression, or a literal string when regex is false."),
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative file or directory to search (default: workspace root)."),
  glob: z.string().optional().describe("Only search files matching this glob, e.g. '*.ts'."),
  regex: z
    .boolean()
    .default(true)
    .describe("Treat pattern as a regular expression (default true); false for a fixed string."),
  caseInsensitive: z.boolean().default(false).describe("Ignore letter case when matching."),
  mode: z
    .enum(["files", "content", "count"])
    .default("files")
    .describe(
      "'files' lists matching files, 'content' returns matching lines, 'count' returns match counts per file.",
    ),
  context: z
    .number()
    .int()
    .min(0)
    .max(10)
    .default(0)
    .describe("Lines of context around each match in 'content' mode (0-10)."),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(200)
    .describe("Maximum results to return (1-1000, default 200)."),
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
  /** Set when files were left out, for example because they were too large. */
  note: z.string().optional(),
});
export type GrepOutput = z.infer<typeof grepOutputSchema>;

export const grepContract: ToolContract<GrepInput, GrepOutput> = defineToolContract({
  name: "grep",
  description:
    "Searches file contents for a regex or fixed string, respecting .gitignore and skipping secret and binary files. Uses ripgrep when installed, otherwise a built-in search. Returns matching files (default), matching lines with line numbers ('content'), or per-file counts ('count'). Paths are workspace-relative.",
  inputSchema: grepInputSchema,
  outputSchema: grepOutputSchema,
  risk: "R0",
  concurrencySafe: true,
  render: (data) => {
    const lines = data.results.map((r) =>
      r.count !== undefined
        ? `${r.path}: ${r.count}`
        : r.line !== undefined
          ? `${r.path}:${r.line}: ${r.text ?? ""}`
          : r.path,
    );
    const notes = [
      data.truncated ? "results truncated: narrow the path or pattern" : "",
      data.note ?? "",
    ].filter(Boolean);
    const header = `${data.results.length} result(s)${notes.length ? ` | ${notes.join(" | ")}` : ""}`;
    return {
      modelText:
        data.results.length === 0 ? `${header} (no matches)` : `${header}\n${lines.join("\n")}`,
      summary: header,
    };
  },
});

/** Directories never searched, regardless of .gitignore. */
const ALWAYS_SKIP = new Set(["node_modules", ".git", "dist", ".rylow"]);

let cachedRipgrepAvailable: boolean | null = null;

export async function isRipgrepAvailable(): Promise<boolean> {
  if (cachedRipgrepAvailable !== null) return cachedRipgrepAvailable;
  try {
    const { stdout } = await execFileAsync("rg", ["--version"], { windowsHide: true });
    cachedRipgrepAvailable = stdout.toLowerCase().includes("ripgrep");
  } catch {
    cachedRipgrepAvailable = false;
  }
  return cachedRipgrepAvailable;
}

/** Collects results up to `max`; a push beyond the limit marks the output truncated. */
class ResultSink {
  readonly results: GrepResultItem[] = [];
  truncated = false;
  constructor(private readonly max: number) {}
  get full(): boolean {
    return this.truncated;
  }
  /** Returns false once the limit was exceeded (the caller should stop). */
  push(item: GrepResultItem): boolean {
    if (this.results.length >= this.max) {
      this.truncated = true;
      return false;
    }
    this.results.push(item);
    return true;
  }
}

/** Files are read and matched this many at a time in the JS engine. */
const JS_READ_CONCURRENCY = 8;
const JS_MAX_FILE_BYTES = 16 * 1024 * 1024;

interface GrepStats {
  skippedLarge: number;
}

function compilePattern(input: GrepInput): RegExp {
  const flags = input.caseInsensitive ? "i" : "";
  try {
    const source = input.regex
      ? input.pattern
      : input.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(source, flags);
  } catch (err: unknown) {
    throw new Error(`Invalid regex pattern: ${(err as Error).message}`);
  }
}

/** Matches one file; returns the result items it contributes (in order). */
async function grepFile(
  fullPath: string,
  input: GrepInput,
  pattern: RegExp,
  workspaceRoot: string,
  stats: GrepStats,
): Promise<GrepResultItem[]> {
  let buf: Buffer;
  try {
    const stat = await fs.stat(fullPath);
    if (stat.size > JS_MAX_FILE_BYTES) {
      stats.skippedLarge++;
      return [];
    }
    buf = await fs.readFile(fullPath);
  } catch {
    return [];
  }
  if (isBinaryBuffer(buf)) return [];

  const relPath = path.relative(workspaceRoot, fullPath).replace(/\\/g, "/");
  const lines = buf.toString("utf8").split(/\r?\n/);
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i] ?? "")) hits.push(i);
  }
  if (hits.length === 0) return [];
  if (input.mode === "files") return [{ path: relPath }];
  if (input.mode === "count") return [{ path: relPath, count: hits.length }];

  const radius = input.context ?? 0;
  const include = new Set<number>();
  for (const hit of hits) {
    for (let i = Math.max(0, hit - radius); i <= Math.min(lines.length - 1, hit + radius); i++) {
      include.add(i);
    }
  }
  return [...include]
    .sort((a, b) => a - b)
    .map((i) => ({ path: relPath, line: i + 1, text: redactSecrets(lines[i] ?? "") }));
}

/**
 * Pure JavaScript fallback grep implementation.
 */
export async function executeJsGrep(
  input: GrepInput,
  searchDir: string,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<GrepOutput> {
  const pattern = compilePattern(input);
  const stats: GrepStats = { skippedLarge: 0 };
  const sink = new ResultSink(input.maxResults ?? 200);
  // A glob with a slash is matched against the workspace-relative path (as ripgrep does from the
  // workspace root); a bare one such as *.ts matches the file name at any depth.
  const globMatcher = input.glob
    ? picomatch(input.glob, { dot: true, matchBase: !input.glob.includes("/") })
    : null;

  let batch: string[] = [];
  const flush = async (): Promise<boolean> => {
    const perFile = await Promise.all(
      batch.map((f) => grepFile(f, input, pattern, workspaceRoot, stats)),
    );
    batch = [];
    for (const items of perFile) {
      for (const item of items) if (!sink.push(item)) return false;
    }
    return true;
  };

  const stat = await fs.stat(searchDir);
  if (stat.isFile()) {
    if (!isSecretPath(searchDir)) batch.push(searchDir);
  } else {
    const walkOptions = { skipDirs: ALWAYS_SKIP, skipSecrets: true };
    await walkFiles(searchDir, workspaceRoot, walkOptions, async (fullPath) => {
      if (signal?.aborted) return false;
      if (globMatcher) {
        const rel = path.relative(workspaceRoot, fullPath).replace(/\\/g, "/");
        if (!globMatcher(rel) && !globMatcher(path.basename(fullPath))) return true;
      }
      batch.push(fullPath);
      return batch.length < JS_READ_CONCURRENCY || (await flush());
    });
  }
  if (!sink.full && batch.length > 0) await flush();

  const note =
    stats.skippedLarge > 0
      ? `${stats.skippedLarge} file(s) over 16 MB were not searched.`
      : undefined;
  return {
    engine: "js",
    results: sink.results,
    truncated: sink.truncated,
    ...(note ? { note } : {}),
  };
}

interface RipgrepJsonLine {
  type?: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
  };
}

/**
 * Streams ripgrep output line by line. `onLine` returns false to stop early, which kills rg.
 */
function runRipgrep(
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
  onLine: (line: string) => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    // cwd is the workspace root so --glob patterns match workspace-relative paths, like
    // the JS engine does. signal kills rg when the turn is cancelled.
    const child = spawn("rg", args, {
      cwd,
      signal,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stopped = false;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Number.POSITIVE_INFINITY,
    });
    rl.on("line", (line) => {
      if (stopped || !line) return;
      if (!onLine(line)) {
        stopped = true;
        rl.close();
        child.kill();
      }
    });
    child.on("error", (err) => {
      if (signal?.aborted) resolve();
      else reject(err);
    });
    child.on("close", (code) => {
      // 0 = matches, 1 = no matches; anything else is an error unless we stopped rg ourselves.
      if (stopped || signal?.aborted || code === 0 || code === 1) resolve();
      else reject(new Error(`ripgrep failed (exit ${code}): ${stderr.trim()}`));
    });
  });
}

/**
 * Ripgrep implementation: `-l` for files, `-c` for counts, `--json` for content.
 */
export async function executeRipgrep(
  input: GrepInput,
  searchDir: string,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<GrepOutput> {
  const maxResults = input.maxResults ?? 200;
  // --hidden: same as the JS engine (.github/, dotfile configs). --max-count is per file, so
  // it only bounds content mode; counts and file lists must see every match.
  const args = ["--no-require-git", "--with-filename", "--hidden"];
  if (input.mode === "content") args.push("--max-count", String(maxResults));
  if (input.mode === "files") args.push("--files-with-matches");
  else if (input.mode === "count") args.push("--count");
  else args.push("--json");

  if (input.caseInsensitive) args.push("-i");
  if (!input.regex) args.push("-F");
  if (input.glob) args.push("--glob", input.glob);
  if (input.mode === "content" && input.context > 0) args.push("-C", String(input.context));

  for (const dir of ALWAYS_SKIP) args.push("--glob", `!**/${dir}/**`);
  // Secret files are excluded here and filtered again below with isSecretPath.
  for (const secret of [".env*", "*.key", "*.pem", ".npmrc", "id_rsa*", "id_ed25519*"]) {
    args.push("--glob", `!${secret}`);
  }

  // -e keeps a pattern that starts with '-' from being read as a flag.
  const relSearch = path.relative(workspaceRoot, searchDir) || ".";
  args.push("-e", input.pattern, "--", relSearch);

  const sink = new ResultSink(maxResults);
  const toRel = (rawPath: string): string | undefined => {
    const fullPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(workspaceRoot, rawPath);
    if (isSecretPath(fullPath)) return undefined;
    return path.relative(workspaceRoot, fullPath).replace(/\\/g, "/");
  };

  await runRipgrep(args, workspaceRoot, signal, (line) => {
    if (input.mode === "files") {
      const rel = toRel(line);
      return rel === undefined || sink.push({ path: rel });
    }
    if (input.mode === "count") {
      const sep = line.lastIndexOf(":");
      const rel = toRel(line.slice(0, sep));
      return rel === undefined || sink.push({ path: rel, count: Number(line.slice(sep + 1)) });
    }
    let parsed: RipgrepJsonLine;
    try {
      parsed = JSON.parse(line) as RipgrepJsonLine;
    } catch {
      return true;
    }
    if (parsed.type !== "match" && parsed.type !== "context") return true;
    const rel = toRel(parsed.data?.path?.text ?? "");
    if (rel === undefined) return true;
    return sink.push({
      path: rel,
      line: parsed.data?.line_number,
      text: redactSecrets(parsed.data?.lines?.text ?? "").replace(/\r?\n$/, ""),
    });
  });

  // rg searches in parallel; sort files/counts for deterministic output.
  if (input.mode !== "content") sink.results.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { engine: "ripgrep", results: sink.results, truncated: sink.truncated };
}

export interface ExecuteGrepOptions {
  forceEngine?: "ripgrep" | "js" | undefined;
  /** Cancels the search (kills ripgrep, stops the directory walk). */
  signal?: AbortSignal | undefined;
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
  const useRg =
    forceEngine === "ripgrep" ? true : forceEngine === "js" ? false : await isRipgrepAvailable();
  const root = canonicalWorkspaceRoot(workspaceRoot);
  const failed = (err: unknown): ToolExecutionResult<GrepOutput> => ({
    ok: false,
    error: (err as Error).message || String(err),
    code: "GREP_FAILED",
  });

  try {
    const data = useRg
      ? await executeRipgrep(input, check.resolvedPath, root, options?.signal)
      : await executeJsGrep(input, check.resolvedPath, root, options?.signal);
    return { ok: true, data };
  } catch (err: unknown) {
    // If ripgrep failed unexpectedly and wasn't forced, fall back to the JS engine.
    if (!useRg || forceEngine === "ripgrep") return failed(err);
    try {
      return {
        ok: true,
        data: await executeJsGrep(input, check.resolvedPath, root, options?.signal),
      };
    } catch (jsErr: unknown) {
      return failed(jsErr);
    }
  }
}
