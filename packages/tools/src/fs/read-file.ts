import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as readline from "node:readline";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, redactSecrets, resolveInJail } from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";
import { isBinaryBuffer } from "./diff-util.js";
import { type ReadTracker, trackerForRoot } from "./read-tracker.js";

export const readFileInputSchema = z.object({
  path: z
    .string()
    .describe("Workspace-relative file path. Forward slashes are fine on all platforms."),
  offset: z.number().int().min(1).optional().describe("1-based line number to start reading from."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(4000)
    .optional()
    .describe("Maximum number of lines to return (default 400, max 4000)."),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Read again even if the file is unchanged since your last identical read (normally that returns a short note instead of the same text).",
    ),
});
export type ReadFileInput = z.infer<typeof readFileInputSchema>;

export const readFileOutputSchema = z.object({
  path: z.string(),
  totalLines: z.number(),
  startLine: z.number(),
  endLine: z.number(),
  content: z.string(),
  encoding: z.enum(["utf8", "utf16le", "utf16be", "latin1"]),
  sha256: z.string(),
  image: z
    .object({
      mediaType: z.string(),
      base64: z.string(),
    })
    .optional(),
  /** Set when the file and range are the same as your last read and content was not repeated. */
  unchanged: z.boolean().optional(),
  /** Instructions that apply to this file's directory (AGENTS.md in a sub-folder), added once. */
  instructions: z.string().optional(),
});
export type ReadFileOutput = z.infer<typeof readFileOutputSchema>;

export const readFileContract: ToolContract<ReadFileInput, ReadFileOutput> = defineToolContract({
  name: "read_file",
  description:
    "Reads a text file with each line prefixed by its number and a tab (leave these prefixes out when editing). Returns the first 400 lines unless offset/limit are given (the end of the output names the offset to continue from); files over 10 MB are streamed. Output is capped at about 25 KB and ends with a note telling you which offset to continue from. Secret files (.env, private keys, credential files) are blocked. Image files return their size only (the model cannot see pixels through this tool).",
  inputSchema: readFileInputSchema,
  outputSchema: readFileOutputSchema,
  risk: "R0",
  concurrencySafe: true,
  render: (data) => renderReadFile(data),
});

/** Plain text for the model: no base64, no JSON wrapper. */
export function renderReadFile(data: ReadFileOutput): { modelText: string; summary: string } {
  const range = data.image
    ? data.content
    : `${data.path} lines ${data.startLine}-${data.endLine} of ${data.totalLines}`;
  const enc = data.encoding === "utf8" ? "" : ` | ${data.encoding} (read only; edits are refused)`;
  return {
    modelText: data.image
      ? data.content
      : `${range}${enc}\n${data.content}${data.instructions ? `\n\n${data.instructions}` : ""}`,
    summary: range,
  };
}

export interface ExecuteReadFileOptions {
  readTracker?: ReadTracker | undefined;
  additionalDirectories?: string[] | undefined;
  allowedExternalFiles?: string[] | undefined;
  /**
   * Globs (workspace-relative or absolute) of secret files the user explicitly allowed the
   * model to read (settings.permissions.allowSecretRead). Everything else secret is blocked.
   */
  allowSecretRead?: string[] | undefined;
  /** Byte budget for this read's text (default 25 KB); read_many shares one budget. */
  maxBytes?: number | undefined;
  /**
   * False when the active model cannot take images (settings or capability flag): the result
   * then carries size and type only. Undefined behaves like true.
   */
  allowImages?: boolean | undefined;
  /**
   * Returns instructions that apply to the directory of a file the tool just touched (nested
   * AGENTS.md / CLAUDE.md), or undefined. It owns the once-per-directory bookkeeping; the tool
   * appends whatever it returns. Injected by the CLI so tools never import core.
   */
  nestedInstructions?: ((absTarget: string) => Promise<string | undefined>) | undefined;
}

/** Files above this size are streamed line by line instead of loaded into memory. */
export const LARGE_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_LINE_LIMIT = 400;
/** Images up to this size can be attached for a vision model. */
export const IMAGE_PART_MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINE_CHARS = 2000;
/** One read returns at most this many bytes of text, so the executor never cuts its middle. */
const MAX_READ_BYTES = 25_000;

/** Decodes by BOM and validity: UTF-8 (default), UTF-16 with BOM, else Latin-1. */
function decodeText(buf: Buffer): { content: string; encoding: ReadFileOutput["encoding"] } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { content: new TextDecoder("utf-16le").decode(buf.subarray(2)), encoding: "utf16le" };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { content: new TextDecoder("utf-16be").decode(buf.subarray(2)), encoding: "utf16be" };
  }
  try {
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(hasBom ? buf.subarray(3) : buf);
    return { content: text, encoding: "utf8" };
  } catch {
    return { content: buf.toString("latin1"), encoding: "latin1" };
  }
}

/** Keeps leading lines while they fit the byte budget (always at least one line). */
function fitLines(lines: string[], maxBytes: number): string[] {
  let used = 0;
  const out: string[] = [];
  for (const line of lines) {
    const size = Buffer.byteLength(line, "utf8") + 1;
    if (out.length > 0 && used + size > maxBytes) break;
    out.push(line);
    used += size;
  }
  return out;
}

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** True when the user allowed reading this secret path via settings globs. */
export function isSecretReadAllowed(
  relPath: string,
  absPath: string,
  globs: string[] | undefined,
): boolean {
  if (!globs || globs.length === 0) return false;
  const isMatch = picomatch(globs, { dot: true, nocase: process.platform === "win32" });
  return isMatch(relPath) || isMatch(absPath.replace(/\\/g, "/"));
}

function formatLine(lineNum: number, text: string): string {
  const shown =
    text.length > MAX_LINE_CHARS
      ? `${text.slice(0, MAX_LINE_CHARS)}⟦truncated line: ${text.length} chars⟧`
      : text;
  return `${lineNum}\t${shown}`;
}

/**
 * Streams a large file: hashes every byte, counts lines, and keeps only the requested window.
 */
async function readLargeWindow(
  filePath: string,
  startLine: number,
  limit: number,
): Promise<{ lines: string[]; totalLines: number; sha256: string }> {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  stream.on("data", (chunk) => hash.update(chunk));
  const rl = readline.createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
  const lines: string[] = [];
  let lineNum = 0;
  for await (const raw of rl) {
    lineNum++;
    if (lineNum >= startLine && lineNum < startLine + limit) {
      const text = lineNum === 1 ? raw.replace(/^\uFEFF/, "") : raw;
      lines.push(formatLine(lineNum, text));
    }
  }
  return { lines, totalLines: Math.max(lineNum, 1), sha256: hash.digest("hex") };
}

async function readHead(filePath: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function executeReadFile(
  input: ReadFileInput,
  workspaceRoot: string,
  options?: ExecuteReadFileOptions,
): Promise<ToolExecutionResult<ReadFileOutput>> {
  const normTarget = path.isAbsolute(input.path)
    ? path.resolve(input.path)
    : path.resolve(workspaceRoot, input.path);

  const isExplicitlyAllowed =
    options?.allowedExternalFiles?.some((f) => path.resolve(f) === normTarget) ?? false;

  const check = resolveInJail(input.path, {
    workspaceRoot,
    additionalDirectories: options?.additionalDirectories,
  });

  if ((!check.valid || !check.inJail) && !isExplicitlyAllowed) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  const effectivePath = isExplicitlyAllowed ? normTarget : check.resolvedPath;
  const relPath = path
    .relative(canonicalWorkspaceRoot(workspaceRoot), effectivePath)
    .replace(/\\/g, "/");

  if (
    isSecretPath(effectivePath) &&
    !isSecretReadAllowed(relPath, effectivePath, options?.allowSecretRead)
  ) {
    return {
      ok: false,
      error:
        "SECRET_PATH: reading secret files is blocked. Ask the user for the specific value you need.",
      code: "SECRET_PATH",
    };
  }

  if (!existsSync(effectivePath)) {
    return {
      ok: false,
      error: `NOT_FOUND: File not found at '${input.path}'`,
      code: "NOT_FOUND",
    };
  }

  const stat = await fs.stat(effectivePath);
  if (stat.isDirectory()) {
    return {
      ok: false,
      error: `IS_DIRECTORY: '${input.path}' is a directory, not a file`,
      code: "IS_DIRECTORY",
    };
  }

  const isLarge = stat.size > LARGE_FILE_BYTES;
  const sizeMb = (stat.size / (1024 * 1024)).toFixed(1);
  const mimeType = IMAGE_TYPES[path.extname(effectivePath).toLowerCase()];

  if (mimeType) {
    if (isLarge) {
      return {
        ok: false,
        error: `FILE_TOO_LARGE: image '${input.path}' is ${sizeMb} MB (limit 10 MB)`,
        code: "FILE_TOO_LARGE",
      };
    }
    const buf = await fs.readFile(effectivePath);
    // Small images go to the model as an image part when it can see; otherwise the text
    // says what the file is and nothing else (never base64 in the text).
    const attach = options?.allowImages !== false && buf.length <= IMAGE_PART_MAX_BYTES;
    const why =
      options?.allowImages === false
        ? "this model cannot view images"
        : `over ${IMAGE_PART_MAX_BYTES / (1024 * 1024)} MB`;
    const image = { mediaType: mimeType, base64: buf.toString("base64") };
    return {
      ok: true,
      data: {
        path: input.path,
        totalLines: 1,
        startLine: 1,
        endLine: 1,
        content: attach
          ? `[Image file: ${mimeType}, ${buf.length} bytes. Attached as an image.]`
          : `[Image file: ${mimeType}, ${buf.length} bytes. Not attached: ${why}.]`,
        encoding: "utf8",
        sha256: createHash("sha256").update(buf).digest("hex"),
        ...(attach ? { image } : {}),
      },
      ...(attach ? { images: [image] } : {}),
    };
  }

  const head = isLarge ? await readHead(effectivePath, 8000) : await fs.readFile(effectivePath);
  // UTF-16 files are full of NUL bytes: decide the encoding before the binary check.
  const headText = decodeText(head);
  if (headText.encoding === "utf8" && isBinaryBuffer(head)) {
    return {
      ok: false,
      error: `BINARY_FILE: '${input.path}' appears to be a binary file`,
      code: "BINARY_FILE",
    };
  }

  const startLine = input.offset ?? 1;
  const limit = input.limit ?? DEFAULT_LINE_LIMIT;
  let selectedLines: string[];
  let totalLines: number;
  let sha256: string;

  if (isLarge) {
    ({
      lines: selectedLines,
      totalLines,
      sha256,
    } = await readLargeWindow(effectivePath, startLine, limit));
  } else {
    const rawLines = headText.content.split(/\r?\n/);
    // A final newline ends the last line; it does not start another one.
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") rawLines.pop();
    totalLines = rawLines.length;
    selectedLines = rawLines
      .slice(startLine - 1, startLine - 1 + limit)
      .map((text, i) => formatLine(startLine + i, text));
    sha256 = createHash("sha256").update(head).digest("hex");
  }

  if (startLine > totalLines && !(totalLines === 1 && startLine === 1)) {
    return {
      ok: false,
      error: `OFFSET_PAST_END: '${input.path}' has ${totalLines} lines; offset ${startLine} is past the end.`,
      code: "OFFSET_PAST_END",
    };
  }

  const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
  const last = tracker.getLastRead(relPath);
  if (
    !input.refresh &&
    last &&
    last.sha256 === sha256 &&
    last.offset === startLine &&
    last.limit === limit
  ) {
    const end = Math.min(startLine + limit - 1, totalLines);
    return {
      ok: true,
      data: {
        path: input.path,
        totalLines,
        startLine,
        endLine: end,
        content: `[unchanged since your last read (read #${last.seq}): ${relPath} lines ${startLine}-${end} of ${totalLines} are the same. Use the text you already have, or pass refresh: true to read it again.]`,
        encoding: headText.encoding,
        sha256,
        unchanged: true,
      },
    };
  }

  // One byte budget per read, so the executor never has to cut the middle out of a file.
  const kept = fitLines(selectedLines, options?.maxBytes ?? MAX_READ_BYTES);
  const endLine = Math.min(startLine + kept.length - 1, totalLines);
  let content = redactSecrets(kept.join("\n"));
  if (endLine < totalLines) {
    const big = isLarge ? `large file: ${sizeMb} MB, ` : "";
    content += `\n[${big}showing lines ${startLine}-${endLine} of ${totalLines}; more: offset=${endLine + 1}]`;
  }

  tracker.record(relPath, sha256, stat.mtimeMs);
  tracker.recordRead(relPath, startLine, limit, sha256);
  const instructions = await options?.nestedInstructions?.(effectivePath);

  return {
    ok: true,
    data: {
      path: input.path,
      totalLines,
      startLine,
      endLine,
      content,
      encoding: headText.encoding,
      sha256,
      ...(instructions ? { instructions } : {}),
    },
  };
}
