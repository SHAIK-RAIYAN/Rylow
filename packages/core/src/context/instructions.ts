import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface InstructionFile {
  scope: "global" | "root" | "nested" | "cwd";
  path: string;
  relPath: string;
  content: string;
  depth: number;
}

export interface DiscoverInstructionsOptions {
  homedir?: string | undefined;
  trusted?: boolean | undefined;
}

const INSTRUCTION_FILENAMES = ["AGENTS.md", "RYLOW.md"];

/**
 * Searches for instruction file (AGENTS.md or RYLOW.md) in a specific directory.
 */
async function findInstructionInDir(
  dir: string,
): Promise<{ fullPath: string; filename: string } | null> {
  for (const name of INSTRUCTION_FILENAMES) {
    const full = path.join(dir, name);
    try {
      const stat = await fs.stat(full);
      if (stat.isFile()) {
        return { fullPath: full, filename: name };
      }
    } catch {
      // not found
    }
  }
  return null;
}

/**
 * Discovers instruction files from global, root, and subdirectories down to cwd.
 * Precedence: Global -> Root -> Nested (deeper specializes/overrides higher).
 * Untrusted workspaces (trusted: false) ignore repository instructions for prompt injection safety.
 */
export async function discoverInstructionFiles(
  workspaceRoot: string,
  cwd: string = workspaceRoot,
  options?: DiscoverInstructionsOptions,
): Promise<InstructionFile[]> {
  const isTrusted = options?.trusted ?? true;
  const home = options?.homedir ?? os.homedir();
  const results: InstructionFile[] = [];

  // 1. Global user instructions (~/.rylow/AGENTS.md)
  const globalCheck = await findInstructionInDir(path.join(home, ".rylow"));
  if (globalCheck) {
    try {
      const content = await fs.readFile(globalCheck.fullPath, "utf-8");
      results.push({
        scope: "global",
        path: globalCheck.fullPath,
        relPath: `~/.rylow/${globalCheck.filename}`,
        content: content.trim(),
        depth: 0,
      });
    } catch {
      // ignore
    }
  }

  // Untrusted workspaces do not load repository instructions
  if (!isTrusted) {
    return results;
  }

  const normRoot = path.resolve(workspaceRoot);
  const normCwd = path.resolve(cwd);

  // 2. Workspace root instructions
  const rootCheck = await findInstructionInDir(normRoot);
  if (rootCheck) {
    try {
      const content = await fs.readFile(rootCheck.fullPath, "utf-8");
      results.push({
        scope: "root",
        path: rootCheck.fullPath,
        relPath: rootCheck.filename,
        content: content.trim(),
        depth: 1,
      });
    } catch {
      // ignore
    }
  }

  // 3. Nested intermediate directories between root and cwd
  if (normCwd.startsWith(normRoot) && normCwd !== normRoot) {
    const rel = path.relative(normRoot, normCwd);
    const segments = rel.split(path.sep);

    let currentDir = normRoot;
    let depth = 2;

    for (let i = 0; i < segments.length; i++) {
      currentDir = path.join(currentDir, segments[i] as string);
      const isCwdDir = i === segments.length - 1;
      const subCheck = await findInstructionInDir(currentDir);

      if (subCheck) {
        try {
          const content = await fs.readFile(subCheck.fullPath, "utf-8");
          const subRel = path.relative(normRoot, subCheck.fullPath).replace(/\\/g, "/");
          results.push({
            scope: isCwdDir ? "cwd" : "nested",
            path: subCheck.fullPath,
            relPath: subRel,
            content: content.trim(),
            depth,
          });
        } catch {
          // ignore
        }
      }
      depth++;
    }
  }

  return results;
}

/**
 * Summarizes an instruction file content down to its markdown headings.
 */
export function summarizeToHeadings(content: string): string {
  const headings = content
    .split("\n")
    .filter((line) => line.trim().startsWith("#"))
    .map((line) => line.trim());

  if (headings.length === 0) {
    return "[No explicit headings]";
  }
  return headings.join("\n");
}

/**
 * Assembles the AGENTS.md instruction chain into a formatted context block.
 * When beyond budget, nested files are summarized to headings.
 */
export function assembleInstructionChain(
  files: InstructionFile[],
  tokenBudget: number = 4000,
): { text: string; tokenEstimate: number } {
  if (files.length === 0) {
    return { text: "", tokenEstimate: 0 };
  }

  const sections: string[] = ["## Project Instructions (AGENTS.md Chain)"];
  let totalChars = 0;
  const maxChars = tokenBudget * 4;

  for (const file of files) {
    const header =
      file.scope === "global"
        ? `### Global Instructions (${file.relPath})`
        : file.scope === "root"
          ? `### Root Instructions (${file.relPath})`
          : `### Nested Instructions (${file.relPath}) [Precedence Override]`;

    let body = file.content;
    if (totalChars + body.length > maxChars && file.depth > 1) {
      body = `[Summarized to headings per budget limit]:\n${summarizeToHeadings(body)}`;
    }

    sections.push(`${header}\n\n${body}`);
    totalChars += body.length;
  }

  const text = sections.join("\n\n");
  const tokenEstimate = Math.ceil(text.length / 4);
  return { text, tokenEstimate };
}
