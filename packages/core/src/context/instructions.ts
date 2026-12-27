import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { isSecretPath, isWithin } from "@rylow/sandbox";
import { estimateTokens } from "./estimator.js";

export interface InstructionFile {
  scope: "global" | "root" | "nested" | "cwd";
  path: string;
  relPath: string;
  content: string;
  depth: number;
}

export interface DiscoverInstructionsOptions {
  /** Home folder; the global file is then read from <homedir>/.rylow. */
  homedir?: string | undefined;
  /** The Rylow home folder (RYLOW_HOME). Wins over homedir. */
  rylowHome?: string | undefined;
  trusted?: boolean | undefined;
}

/**
 * Instruction file names, in order of preference. CLAUDE.md and GEMINI.md are
 * read only when the folder has no AGENTS.md or RYLOW.md, so a repo set up for
 * another agent works without changes.
 */
const INSTRUCTION_FILENAMES = ["AGENTS.md", "RYLOW.md", "CLAUDE.md", "GEMINI.md"];

/** One instruction file may not be larger than this many bytes (bigger ones are skipped). */
const MAX_INSTRUCTION_FILE_BYTES = 256 * 1024;
/** `@path` imports go this many hops deep. */
export const MAX_IMPORT_DEPTH = 4;
/** One imported file is cut to this many characters. */
const MAX_IMPORT_CHARS = 64 * 1024;

async function readCapped(full: string): Promise<string | null> {
  try {
    const stat = await fs.stat(full);
    if (!stat.isFile() || stat.size > MAX_INSTRUCTION_FILE_BYTES) return null;
    return (await fs.readFile(full, "utf-8")).replace(/^﻿/, "");
  } catch {
    return null;
  }
}

/**
 * Searches for an instruction file in a specific directory.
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

const IMPORT_RE = /(^|\s)@((?:\.{0,2}[\\/])?[\w@.\\/-]+\.(?:md|markdown|txt))(?=$|[\s.,;:)])/g;

/**
 * Replaces `@relative/file.md` tokens with the file's content (relative to the
 * importing file, up to MAX_IMPORT_DEPTH hops, cycles skipped, fenced code and
 * inline code left alone). Imports must stay inside `allowedRoot` and may not
 * be secret files; anything else is left as written.
 */
export async function expandInstructionImports(
  content: string,
  filePath: string,
  allowedRoot: string,
  depth = 0,
  seen: Set<string> = new Set([path.resolve(filePath)]),
): Promise<string> {
  if (depth >= MAX_IMPORT_DEPTH) return content;
  const out: string[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence || !line.includes("@")) {
      out.push(line);
      continue;
    }
    // Inline code spans are not scanned.
    const parts = line.split(/(`[^`]*`)/);
    const rebuilt: string[] = [];
    for (const part of parts) {
      if (part.startsWith("`") || !part.includes("@")) {
        rebuilt.push(part);
        continue;
      }
      const matches = [...part.matchAll(IMPORT_RE)];
      let result = "";
      let last = 0;
      for (const m of matches) {
        const token = m[2] as string;
        const start = (m.index ?? 0) + (m[1]?.length ?? 0);
        result += part.slice(last, start);
        last = start + 1 + token.length;
        const target = path.resolve(path.dirname(filePath), token.replace(/\\/g, "/"));
        if (!isWithin(allowedRoot, target) || isSecretPath(target) || seen.has(target)) {
          result += `@${token}`;
          continue;
        }
        const body = await readCapped(target);
        if (body === null) {
          result += `@${token}`;
          continue;
        }
        const next = new Set(seen).add(target);
        const expanded = await expandInstructionImports(
          body.trim().slice(0, MAX_IMPORT_CHARS),
          target,
          allowedRoot,
          depth + 1,
          next,
        );
        const rel = path.relative(allowedRoot, target).replace(/\\/g, "/");
        result += `\n<!-- imported from ${rel} -->\n${expanded}\n<!-- end import -->\n`;
      }
      result += part.slice(last);
      rebuilt.push(result);
    }
    out.push(rebuilt.join(""));
  }
  return out.join("\n");
}

async function loadInstruction(
  found: { fullPath: string; filename: string },
  allowedRoot: string,
): Promise<string | null> {
  const raw = await readCapped(found.fullPath);
  if (raw === null) return null;
  return (await expandInstructionImports(raw, found.fullPath, allowedRoot)).trim();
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
  const rylowHome =
    options?.rylowHome ??
    (options?.homedir
      ? path.join(options.homedir, ".rylow")
      : process.env.RYLOW_HOME || path.join(os.homedir(), ".rylow"));
  const results: InstructionFile[] = [];

  // 1. Global user instructions (<rylow home>/AGENTS.md)
  const globalCheck = await findInstructionInDir(rylowHome);
  if (globalCheck) {
    const content = await loadInstruction(globalCheck, rylowHome);
    if (content !== null) {
      results.push({
        scope: "global",
        path: globalCheck.fullPath,
        relPath: `~/.rylow/${globalCheck.filename}`,
        content,
        depth: 0,
      });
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
    const content = await loadInstruction(rootCheck, normRoot);
    if (content !== null) {
      results.push({
        scope: "root",
        path: rootCheck.fullPath,
        relPath: rootCheck.filename,
        content,
        depth: 1,
      });
    }
  }

  // 3. Nested intermediate directories between root and cwd
  if (normCwd !== normRoot && isWithin(normRoot, normCwd)) {
    const rel = path.relative(normRoot, normCwd);
    const segments = rel.split(path.sep);

    let currentDir = normRoot;
    let depth = 2;

    for (let i = 0; i < segments.length; i++) {
      currentDir = path.join(currentDir, segments[i] as string);
      const isCwdDir = i === segments.length - 1;
      const subCheck = await findInstructionInDir(currentDir);

      if (subCheck) {
        const content = await loadInstruction(subCheck, normRoot);
        if (content !== null) {
          results.push({
            scope: isCwdDir ? "cwd" : "nested",
            path: subCheck.fullPath,
            relPath: path.relative(normRoot, subCheck.fullPath).replace(/\\/g, "/"),
            content,
            depth,
          });
        }
      }
      depth++;
    }
  }

  return results;
}

/**
 * Instruction files in the folders between the workspace root and `target`
 * (a file or folder the model just touched) that are not loaded yet. Meant to
 * be appended once to a read/edit tool result instead of the system prompt, so
 * the cached prompt prefix never changes. `loaded` is updated in place with the
 * paths returned. Returns an empty string when there is nothing new.
 */
export async function loadNestedInstructionsFor(
  workspaceRoot: string,
  target: string,
  loaded: Set<string>,
  options?: { trusted?: boolean | undefined; maxTokens?: number | undefined },
): Promise<string> {
  if (options?.trusted === false) return "";
  const normRoot = path.resolve(workspaceRoot);
  const abs = path.resolve(normRoot, target);
  if (!isWithin(normRoot, abs) || abs === normRoot) return "";
  let dir = path.dirname(abs);
  const chain: string[] = [];
  while (dir !== normRoot && isWithin(normRoot, dir)) {
    chain.unshift(dir);
    dir = path.dirname(dir);
  }
  const sections: string[] = [];
  let budget = options?.maxTokens ?? 2000;
  for (const d of chain) {
    const found = await findInstructionInDir(d);
    if (!found || loaded.has(found.fullPath)) continue;
    loaded.add(found.fullPath);
    const content = await loadInstruction(found, normRoot);
    if (!content) continue;
    const rel = path.relative(normRoot, found.fullPath).replace(/\\/g, "/");
    const body = truncateToTokens(content, Math.max(200, budget));
    budget -= estimateTokens(body);
    sections.push(`Instructions for ${path.dirname(rel)}/ (${rel}):\n${body}`);
  }
  return sections.join("\n\n");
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

/** Cuts text to about `maxTokens` on a line boundary and says how much was left out. */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = estimateTokens(`${line}\n`);
    if (used + cost > maxTokens) break;
    kept.push(line);
    used += cost;
  }
  const omitted = lines.length - kept.length;
  return `${kept.join("\n")}\n[... ${omitted} more line${omitted === 1 ? "" : "s"} left out to fit the instruction budget ...]`;
}

/** Share of the budget the global file may take, so it cannot push out the project file. */
const GLOBAL_SHARE = 0.25;

/**
 * Assembles the AGENTS.md instruction chain into a formatted context block.
 * Each scope has its own share of the budget: the global file is cut first
 * (at a line boundary, with a visible note), nested files fall back to their
 * headings, and the project's root file is never starved by the others.
 */
export function assembleInstructionChain(
  files: InstructionFile[],
  tokenBudget: number = 4000,
): { text: string; tokenEstimate: number } {
  if (files.length === 0) {
    return { text: "", tokenEstimate: 0 };
  }

  const sections: string[] = ["## Project Instructions (AGENTS.md Chain)"];
  let remaining = tokenBudget;

  for (const file of files) {
    const header =
      file.scope === "global"
        ? `### Global Instructions (${file.relPath})`
        : file.scope === "root"
          ? `### Root Instructions (${file.relPath})`
          : `### Nested Instructions (${file.relPath}) [Precedence Override]`;

    let body = file.content;
    const cost = estimateTokens(body);
    if (file.scope === "global") {
      body = truncateToTokens(body, Math.max(100, Math.floor(tokenBudget * GLOBAL_SHARE)));
    } else if (cost > remaining) {
      body =
        file.depth > 1
          ? `[Summarized to headings per budget limit]:\n${summarizeToHeadings(body)}`
          : truncateToTokens(body, Math.max(200, remaining));
    }

    sections.push(`${header}\n\n${body}`);
    remaining -= estimateTokens(body);
  }

  const text = sections.join("\n\n");
  return { text, tokenEstimate: estimateTokens(text) };
}
