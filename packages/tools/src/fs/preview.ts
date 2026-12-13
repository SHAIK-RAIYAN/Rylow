import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { canonicalWorkspaceRoot, isSecretPath, resolveInJail } from "@rylow/sandbox";
import { generateUnifiedDiff, stripUtf8Bom } from "./diff-util.js";
import { editFileInputSchema, executeEditFile } from "./edit-file.js";

/** Tools whose approval card and result card show a diff. */
export const DIFF_PREVIEW_TOOLS: ReadonlySet<string> = new Set([
  "edit_file",
  "write_file",
  "apply_patch",
]);

/**
 * The unified diff a `write_file` call would produce, computed from the file
 * on disk and the new content. Synchronous so it can run before the tool
 * writes. Returns undefined for secret files, files outside the workspace,
 * unreadable files, and no-op writes.
 */
export function previewWriteDiff(
  args: Record<string, unknown>,
  workspaceRoot: string,
): string | undefined {
  const rel = typeof args.path === "string" ? args.path : undefined;
  const content = typeof args.content === "string" ? args.content : undefined;
  if (!rel || content === undefined || isSecretPath(rel)) return undefined;
  const check = resolveInJail(rel, { workspaceRoot });
  if (!check.valid || !check.inJail || check.isProtected) return undefined;
  const relPath = path
    .relative(canonicalWorkspaceRoot(workspaceRoot), check.resolvedPath)
    .replace(/\\/g, "/");
  try {
    let old = "";
    if (existsSync(check.resolvedPath)) {
      old = stripUtf8Bom(readFileSync(check.resolvedPath)).content;
    }
    const next = content.startsWith("﻿") ? content.slice(1) : content;
    return generateUnifiedDiff(relPath, old, next) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The diff to show before an edit tool runs: `edit_file` is matched and applied
 * in memory (nothing is written), `write_file` is diffed against the file, and
 * `apply_patch` shows the patch text itself. Undefined when the call would
 * fail, targets a secret file, or the tool shows no diff.
 */
export async function previewChange(
  name: string,
  args: Record<string, unknown>,
  workspaceRoot: string,
): Promise<string | undefined> {
  try {
    if (name === "write_file") return previewWriteDiff(args, workspaceRoot);
    if (name === "apply_patch") {
      return typeof args.patch === "string" && args.patch.trim() ? args.patch : undefined;
    }
    if (name === "edit_file") {
      if (typeof args.path === "string" && isSecretPath(args.path)) return undefined;
      const parsed = editFileInputSchema.safeParse(args);
      if (!parsed.success) return undefined;
      const res = await executeEditFile(parsed.data, workspaceRoot, { dryRun: true });
      return res.ok && res.data?.diff ? res.data.diff : undefined;
    }
  } catch {
    // A preview is a convenience; the call itself reports real errors.
  }
  return undefined;
}
