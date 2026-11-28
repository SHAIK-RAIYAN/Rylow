import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { isBinaryBuffer } from "./diff-util.js";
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
    "Reads a text file from the workspace with line numbers (cat -n style). Supports offset and limit for pagination.",
  inputSchema: readFileInputSchema,
  outputSchema: readFileOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export interface ExecuteReadFileOptions {
  readTracker?: ReadTracker | undefined;
  additionalDirectories?: string[] | undefined;
  allowedExternalFiles?: string[] | undefined;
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

  const buf = await fs.readFile(effectivePath);
  const ext = path.extname(check.resolvedPath).toLowerCase();
  const isImageExt = [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext);

  if (isImageExt) {
    const mimeType =
      ext === ".png"
        ? "image/png"
        : ext === ".gif"
          ? "image/gif"
          : ext === ".webp"
            ? "image/webp"
            : "image/jpeg";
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

  if (isBinaryBuffer(buf)) {
    return {
      ok: false,
      error: `BINARY_FILE: '${input.path}' appears to be a binary file`,
      code: "BINARY_FILE",
    };
  }

  const text = buf.toString("utf8");
  const rawLines = text.split(/\r?\n/);
  const totalLines = rawLines.length;

  const startLine = input.offset ?? 1;
  const limit = input.limit ?? 2000;
  const endLine = Math.min(startLine + limit - 1, totalLines);

  const selectedLines: string[] = [];
  for (let i = startLine - 1; i < endLine; i++) {
    const lineNum = i + 1;
    let lineText = rawLines[i] ?? "";
    if (lineText.length > 2000) {
      lineText = `${lineText.slice(0, 2000)}⟦truncated line: ${lineText.length} chars⟧`;
    }
    selectedLines.push(`${lineNum}\t${lineText}`);
  }

  const content = selectedLines.join("\n");
  const sha256 = createHash("sha256").update(buf).digest("hex");

  try {
    const stat = await fs.stat(check.resolvedPath);
    const relPath = path
      .relative(canonicalWorkspaceRoot(workspaceRoot), check.resolvedPath)
      .replace(/\\/g, "/");
    (options?.readTracker ?? defaultReadTracker).record(relPath, sha256, stat.mtimeMs);
  } catch {
    // ignore stat error
  }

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
