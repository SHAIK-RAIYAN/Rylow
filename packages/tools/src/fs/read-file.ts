import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as readline from "node:readline";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, redactSecrets, resolveInJail } from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";
import { isBinaryBuffer, stripUtf8Bom } from "./diff-util.js";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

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
    .describe("Maximum number of lines to return (max 4000)."),
});
export type ReadFileInput = z.infer<typeof readFileInputSchema>;

export const readFileOutputSchema = z.object({
  path: z.string(),
  totalLines: z.number(),
  startLine: z.number(),
  endLine: z.number(),
  content: z.string(),
  encoding: z.enum(["utf8", "utf16le", "latin1"]),
  sha256: z.string(),
  image: z
    .object({
      mediaType: z.string(),
      base64: z.string(),
    })
    .optional(),
});
export type ReadFileOutput = z.infer<typeof readFileOutputSchema>;

export const readFileContract: ToolContract<ReadFileInput, ReadFileOutput> = defineToolContract({
  name: "read_file",
  description:
    "Reads a text file with each line prefixed by its number and a tab (leave these prefixes out when editing). Returns the first 2000 lines unless offset/limit are given; files over 10 MB are streamed. Secret files (.env, private keys, credential files) are blocked. Images are returned as images.",
  inputSchema: readFileInputSchema,
  outputSchema: readFileOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export interface ExecuteReadFileOptions {
  readTracker?: ReadTracker | undefined;
  additionalDirectories?: string[] | undefined;
  allowedExternalFiles?: string[] | undefined;
  /**
   * Globs (workspace-relative or absolute) of secret files the user explicitly allowed the
   * model to read (settings.permissions.allowSecretRead). Everything else secret is blocked.
   */
  allowSecretRead?: string[] | undefined;
}

/** Files above this size are streamed line by line instead of loaded into memory. */
export const LARGE_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_LINE_LIMIT = 2000;
const MAX_LINE_CHARS = 2000;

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
    return {
      ok: true,
      data: {
        path: input.path,
        totalLines: 1,
        startLine: 1,
        endLine: 1,
        content: `[Image file: ${mimeType}, ${buf.length} bytes]`,
        encoding: "utf8",
        sha256: createHash("sha256").update(buf).digest("hex"),
        image: {
          mediaType: mimeType,
          base64: buf.toString("base64"),
        },
      },
    };
  }

  const head = isLarge ? await readHead(effectivePath, 8000) : await fs.readFile(effectivePath);
  if (isBinaryBuffer(head)) {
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
    const rawLines = stripUtf8Bom(head).content.split(/\r?\n/);
    totalLines = rawLines.length;
    selectedLines = rawLines
      .slice(startLine - 1, startLine - 1 + limit)
      .map((text, i) => formatLine(startLine + i, text));
    sha256 = createHash("sha256").update(head).digest("hex");
  }

  const endLine = Math.min(startLine + limit - 1, totalLines);
  let content = redactSecrets(selectedLines.join("\n"));
  if (isLarge && endLine < totalLines) {
    content += `\n[large file: ${sizeMb} MB, ${totalLines} lines; showing lines ${startLine}-${endLine}. Use offset/limit to read other parts.]`;
  }

  (options?.readTracker ?? defaultReadTracker).record(relPath, sha256, stat.mtimeMs);

  return {
    ok: true,
    data: {
      path: input.path,
      totalLines,
      startLine,
      endLine,
      content,
      encoding: "utf8",
      sha256,
    },
  };
}
