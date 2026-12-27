import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { atomicWriteFile } from "./atomic-write.js";
import {
  computeDiffStat,
  decodeForEdit,
  detectEol,
  encodingError,
  introducesRedactionPlaceholder,
  REDACTED_WRITE_ERROR,
} from "./diff-util.js";
import { type ReadTracker, trackerForRoot } from "./read-tracker.js";

export const writeFileInputSchema = z.object({
  path: z
    .string()
    .describe(
      "Workspace-relative file path. Forward slashes are fine on all platforms. An existing file must be read with read_file first.",
    ),
  content: z.string().describe("Complete new file content. Replaces the whole file."),
  createDirs: z
    .boolean()
    .default(true)
    .describe("Create missing parent directories (default true)."),
});
export type WriteFileInput = z.infer<typeof writeFileInputSchema>;

export const writeFileOutputSchema = z.object({
  path: z.string(),
  created: z.boolean(),
  bytes: z.number(),
  sha256: z.string(),
  diffStat: z.object({
    added: z.number(),
    removed: z.number(),
  }),
});
export type WriteFileOutput = z.infer<typeof writeFileOutputSchema>;

export const writeFileContract: ToolContract<WriteFileInput, WriteFileOutput> = defineToolContract({
  name: "write_file",
  description:
    "Creates a file, or replaces an existing file's whole content (read it with read_file first). Prefer edit_file or apply_patch for small changes. Keeps the existing line endings and BOM.",
  inputSchema: writeFileInputSchema,
  outputSchema: writeFileOutputSchema,
  risk: "R1",
  // Writing a secret file (.env, keys) always asks, whatever the mode.
  riskOf: (input) => (isSecretPath(input.path) ? "R3" : "R1"),
  concurrencySafe: false,
});

export interface ExecuteWriteFileOptions {
  readTracker?: ReadTracker | undefined;
  bypassReadCheck?: boolean | undefined;
}

export async function executeWriteFile(
  input: WriteFileInput,
  workspaceRoot: string,
  options?: ExecuteWriteFileOptions,
): Promise<ToolExecutionResult<WriteFileOutput>> {
  const check = resolveInJail(input.path, { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (check.isProtected) {
    return {
      ok: false,
      error: `PROTECTED_PATH: Cannot write to protected path '${input.path}'`,
      code: "PROTECTED_PATH",
    };
  }

  const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
  const targetPath = check.resolvedPath;
  const relPath = path
    .relative(canonicalWorkspaceRoot(workspaceRoot), targetPath)
    .replace(/\\/g, "/");
  const exists = existsSync(targetPath);

  let existingEol: "\r\n" | "\n" = "\n";
  let existingBom = false;
  let oldContent = "";

  if (exists) {
    // Read-before-write check
    if (!options?.bypassReadCheck) {
      const recorded = tracker.get(relPath);
      if (!recorded) {
        return {
          ok: false,
          error: `NOT_READ: File '${relPath}' has not been read in this session. Call read_file first.`,
          code: "NOT_READ",
        };
      }

      // Check for stale read (external modification)
      const existingBuf = await fs.readFile(targetPath);
      const currentSha = createHash("sha256").update(existingBuf).digest("hex");
      if (currentSha !== recorded.sha256) {
        return {
          ok: false,
          error: `STALE_READ: File '${relPath}' has been modified externally since it was last read.`,
          code: "STALE_READ",
        };
      }
    }

    const buf = await fs.readFile(targetPath);
    const decoded = decodeForEdit(buf);
    if (!decoded.ok) {
      return {
        ok: false,
        error: encodingError(relPath, decoded.encoding),
        code: "ENCODING_UNSUPPORTED",
      };
    }
    ({ hasBom: existingBom, content: oldContent } = decoded);
    existingEol = detectEol(oldContent);
  } else if (input.createDirs === false && !existsSync(path.dirname(targetPath))) {
    return {
      ok: false,
      error: `NOT_FOUND: Parent directory of '${relPath}' does not exist and createDirs is false.`,
      code: "NOT_FOUND",
    };
  }

  // A BOM is file metadata, not content: strip it from the model's text and
  // write it exactly once if the existing file (or the supplied text) had one.
  const contentHasBom = input.content.startsWith("\uFEFF");
  const content = contentHasBom ? input.content.slice(1) : input.content;

  if (introducesRedactionPlaceholder(oldContent, content)) {
    return { ok: false, error: REDACTED_WRITE_ERROR, code: "REDACTED_PLACEHOLDER" };
  }

  // New files keep the line endings the model wrote; Windows scripts default to CRLF
  // because cmd.exe mis-parses labels in LF batch files.
  const newEol = /\.(bat|cmd|ps1)$/i.test(targetPath) ? "\r\n" : detectEol(content);

  // Atomically write file
  const { bytes } = await atomicWriteFile(targetPath, content, {
    eol: exists ? existingEol : newEol,
    bom: existingBom || contentHasBom,
  });

  const writtenBuf = await fs.readFile(targetPath);
  const newSha = createHash("sha256").update(writtenBuf).digest("hex");
  const stat = await fs.stat(targetPath);

  // Update tracker
  tracker.record(relPath, newSha, stat.mtimeMs);

  const diffStat = exists
    ? computeDiffStat(oldContent, content)
    : {
        added: content.split(/\r?\n/).length,
        removed: 0,
      };

  return {
    ok: true,
    data: {
      path: relPath,
      created: !exists,
      bytes,
      sha256: newSha,
      diffStat,
    },
  };
}
