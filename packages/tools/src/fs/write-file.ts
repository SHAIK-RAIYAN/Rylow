import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { atomicWriteFile } from "./atomic-write.js";
import { computeDiffStat, detectEol, hasUtf8Bom } from "./diff-util.js";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

export const writeFileInputSchema = z.object({
  path: z
    .string()
    .describe("Workspace-relative file path. Forward slashes are fine on all platforms."),
  content: z.string().describe("Full file content to write atomically."),
  createDirs: z
    .boolean()
    .default(true)
    .describe("Create missing parent directories when true (default true)."),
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
    "Writes or overwrites a file atomically in the workspace with read-before-write validation and EOL/BOM preservation.",
  inputSchema: writeFileInputSchema,
  outputSchema: writeFileOutputSchema,
  risk: "R1",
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

  const tracker = options?.readTracker ?? defaultReadTracker;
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
    existingBom = hasUtf8Bom(buf);
    oldContent = buf.toString("utf8");
    existingEol = detectEol(oldContent);
  }

  // Atomically write file
  const { bytes } = await atomicWriteFile(targetPath, input.content, {
    eol: exists ? existingEol : "\n",
    bom: existingBom,
  });

  const writtenBuf = await fs.readFile(targetPath);
  const newSha = createHash("sha256").update(writtenBuf).digest("hex");
  const stat = await fs.stat(targetPath);

  // Update tracker
  tracker.record(relPath, newSha, stat.mtimeMs);

  const diffStat = exists
    ? computeDiffStat(oldContent, input.content)
    : {
        added: input.content.split(/\r?\n/).length,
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
