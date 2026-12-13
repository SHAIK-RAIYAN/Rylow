import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { isSecretPath, redactSecrets } from "@rylow/sandbox";

const execFileAsync = promisify(execFile);

/** git's well-known empty tree: the base when the repository has no commit yet. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Untracked files larger than this are listed but not diffed. */
const MAX_UNTRACKED_BYTES = 256 * 1024;
const MAX_UNTRACKED_FILES = 100;
const MAX_BUFFER = 32 * 1024 * 1024;

async function git(cwd: string, args: string[], okCodes: number[] = [0]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", ...args],
      {
        cwd,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    return stdout;
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    // `git diff --no-index` exits 1 when the files differ: that is its normal answer.
    if (typeof e.code === "number" && okCodes.includes(e.code)) return e.stdout ?? "";
    throw new Error(`git ${args[0]} failed: ${(e.stderr || e.message || String(err)).trim()}`);
  }
}

/** The device git diffs against to show a whole file as added. */
const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

/** Drops the per-file sections of a diff that touch secret files (.env, keys, ...). */
export function dropSecretFileDiffs(diff: string, workspaceRoot: string): string {
  const sections = diff.split(/^(?=diff --git )/m);
  return sections
    .filter((section) => {
      const header = /^diff --git a\/(.+?) b\/(.+?)\r?$/m.exec(section);
      const file = header?.[2];
      return !file || !isSecretPath(path.resolve(workspaceRoot, file));
    })
    .join("");
}

/**
 * The changes a review looks at: tracked changes against `baseRef` (staged and unstaged)
 * plus every untracked, non-ignored file shown as a new file. Secret files are left out
 * and the rest is redacted. Throws when git fails: a failure must never read as "no changes".
 */
export async function collectReviewDiff(workspaceRoot: string, baseRef = "HEAD"): Promise<string> {
  await git(workspaceRoot, ["rev-parse", "--is-inside-work-tree"]);

  let base = baseRef;
  if (baseRef === "HEAD") {
    try {
      await git(workspaceRoot, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    } catch {
      base = EMPTY_TREE; // a fresh repository: everything staged counts as added
    }
  }
  const tracked = await git(workspaceRoot, ["diff", base, "--no-ext-diff", "--"]);

  const listing = await git(workspaceRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const untracked = listing.split("\0").filter(Boolean).slice(0, MAX_UNTRACKED_FILES);
  const parts: string[] = [tracked];
  for (const file of untracked) {
    const abs = path.resolve(workspaceRoot, file);
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_UNTRACKED_BYTES) {
        parts.push(`# untracked file ${file} skipped: ${stat.size} bytes is too large to review\n`);
        continue;
      }
    } catch {
      continue;
    }
    parts.push(
      await git(
        workspaceRoot,
        ["diff", "--no-index", "--no-ext-diff", "--", NULL_DEVICE, file],
        [1],
      ),
    );
  }

  return redactSecrets(dropSecretFileDiffs(parts.join(""), workspaceRoot));
}
