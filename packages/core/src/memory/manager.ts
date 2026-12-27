import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isSecretPath, redactSecrets } from "@rylow/sandbox";
import { type MemoryFact, type MemoryFactAnchor, MemoryFactSchema } from "./types.js";

/**
 * Value-shaped credentials only: the words "token" or "secret" alone are normal
 * in coding facts ("use estimateTokens for token budgets", "never commit secrets").
 */
const SECRET_PATTERNS = [
  /\bbearer\s+[a-zA-Z0-9_.~+/-]{10,}/i,
  /\bsk-[a-zA-Z0-9_-]{20,}/i,
  /\bgh[pousr]_[a-zA-Z0-9]{20,}/,
  /\bgithub_pat_[a-zA-Z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[a-zA-Z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // name = value assignments with a long value: API_KEY=abc123..., "password": "hunter2hunter2"
  /\b(?:api[_-]?key|secret|token|passwd|password|aws_[a-z_]+)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-+/.=]{12,}/i,
];

export function containsSecretPattern(text: string): boolean {
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(text)) return true;
  }
  // The sandbox detectors know more key shapes than the list above.
  return redactSecrets(text) !== text;
}

/** Largest anchored file that is read to compute a hash. */
const MAX_ANCHOR_BYTES = 2 * 1024 * 1024;

/** Serializes read-modify-write cycles on one facts file within this process. */
const writeQueues = new Map<string, Promise<unknown>>();
function withFactsLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  writeQueues.set(key, tail);
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
  });
  return next;
}

interface FactLine {
  raw: string;
  fact: MemoryFact | null;
}

export function generateMemoryFactId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `mf_${ts}_${rand}`;
}

// biome-ignore lint/complexity/noStaticOnlyClass: utility manager class
export class ProjectMemoryManager {
  static getMemoryDir(workspaceRoot: string): string {
    return path.join(workspaceRoot, ".rylow", "memory");
  }

  static getFactsPath(workspaceRoot: string): string {
    return path.join(ProjectMemoryManager.getMemoryDir(workspaceRoot), "facts.jsonl");
  }

  static getDecisionsPath(workspaceRoot: string): string {
    return path.join(ProjectMemoryManager.getMemoryDir(workspaceRoot), "decisions.md");
  }

  /**
   * Computes sha256 of file content (or slice).
   */
  static async computeFileHash(filePath: string, lines?: [number, number]): Promise<string | null> {
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > MAX_ANCHOR_BYTES) return null;
      const content = await fs.readFile(filePath, "utf-8");
      if (lines) {
        const lineArr = content.split("\n").slice(lines[0] - 1, lines[1]);
        return createHash("sha256").update(lineArr.join("\n")).digest("hex");
      }
      return createHash("sha256").update(content).digest("hex");
    } catch {
      return null;
    }
  }

  /**
   * Loads all facts from .rylow/memory/facts.jsonl
   */
  static async loadFacts(workspaceRoot: string): Promise<MemoryFact[]> {
    const lines = await ProjectMemoryManager.readFactLines(workspaceRoot);
    return lines.flatMap((l) => (l.fact ? [l.fact] : []));
  }

  /** Every non-empty line of facts.jsonl, with its parsed fact (null when unreadable). */
  private static async readFactLines(workspaceRoot: string): Promise<FactLine[]> {
    const factsPath = ProjectMemoryManager.getFactsPath(workspaceRoot);
    let content: string;
    try {
      content = await fs.readFile(factsPath, "utf-8");
    } catch {
      return [];
    }
    const out: FactLine[] = [];
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let fact: MemoryFact | null = null;
      try {
        fact = MemoryFactSchema.parse(JSON.parse(trimmed));
      } catch {
        // Kept verbatim on rewrite: hand edits and newer-schema lines are not ours to delete.
      }
      out.push({ raw: trimmed, fact });
    }
    return out;
  }

  /**
   * Saves or updates a fact in .rylow/memory/facts.jsonl. Lines this version
   * cannot parse are preserved, writes are atomic (tmp + rename) and
   * serialized within the process.
   */
  static async saveFact(workspaceRoot: string, fact: MemoryFact): Promise<MemoryFact> {
    const parsed = MemoryFactSchema.safeParse(fact);
    if (!parsed.success) {
      const tooLong = parsed.error.issues.some((i) => i.code === "too_big");
      throw new Error(
        tooLong
          ? "MEMORY_TOO_LONG: a fact's text or rationale exceeds 1000 characters"
          : `MEMORY_INVALID: ${parsed.error.issues[0]?.message ?? "invalid fact"}`,
      );
    }
    const memoryDir = ProjectMemoryManager.getMemoryDir(workspaceRoot);
    await fs.mkdir(memoryDir, { recursive: true });
    const factsPath = ProjectMemoryManager.getFactsPath(workspaceRoot);

    await withFactsLock(factsPath, async () => {
      const lines = await ProjectMemoryManager.readFactLines(workspaceRoot);
      const serializedFact = JSON.stringify(fact);
      const idx = lines.findIndex((l) => l.fact?.id === fact.id);
      if (idx >= 0) lines[idx] = { raw: serializedFact, fact };
      else lines.push({ raw: serializedFact, fact });
      const tmp = `${factsPath}.${process.pid}.${Date.now().toString(36)}.tmp`;
      await fs.writeFile(tmp, `${lines.map((l) => l.raw).join("\n")}\n`, "utf-8");
      try {
        await fs.rename(tmp, factsPath);
      } catch (err) {
        await fs.rm(tmp, { force: true });
        throw err;
      }
    });
    return fact;
  }

  /**
   * Proposes a new memory fact.
   * Untrusted sources (web, MCP, or untrusted workspace) CANNOT be auto-accepted.
   */
  static async proposeFact(
    workspaceRoot: string,
    input: {
      kind: MemoryFact["kind"];
      text: string;
      rationale?: string | undefined;
      anchors?: Array<{ path: string; lines?: [number, number] }> | undefined;
      source?:
        | {
            session?: string | undefined;
            event?: string | undefined;
            by?: "user" | "model" | "import" | undefined;
            untrusted?: boolean | undefined;
          }
        | undefined;
      supersedes?: string | undefined;
      autoAccept?: boolean | undefined;
    },
  ): Promise<{ fact: MemoryFact; accepted: boolean; reason?: string | undefined }> {
    // 1. Guard against secrets entering memory
    if (
      containsSecretPattern(input.text) ||
      (input.rationale && containsSecretPattern(input.rationale))
    ) {
      throw new Error(
        "MEMORY_SECRET_REJECTED: Memory text contains forbidden sensitive secret patterns",
      );
    }

    const by = input.source?.by ?? "model";
    const isUntrusted = input.source?.untrusted ?? false;

    // Build anchor hashes if paths provided
    const resolvedAnchors: MemoryFactAnchor[] = [];
    if (input.anchors) {
      for (const anc of input.anchors) {
        const fullPath = path.isAbsolute(anc.path)
          ? anc.path
          : path.resolve(workspaceRoot, anc.path);
        // Anchors are workspace files only, never secrets or outside paths.
        const relToRoot = path.relative(path.resolve(workspaceRoot), fullPath);
        if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot) || isSecretPath(fullPath)) {
          continue;
        }
        const hash = await ProjectMemoryManager.computeFileHash(fullPath, anc.lines);
        if (hash) {
          resolvedAnchors.push({
            path: path.relative(workspaceRoot, fullPath).replace(/\\/g, "/"),
            lines: anc.lines,
            hash,
          });
        }
      }
    }

    // Determine status:
    // Untrusted memory edits ALWAYS require approval (status: proposed).
    // Otherwise, user-created or autoAccept accepts immediately.
    let status: MemoryFact["status"] = "proposed";
    let accepted = false;
    let reason: string | undefined;

    if (isUntrusted) {
      status = "proposed";
      accepted = false;
      reason = "Memory proposed from untrusted source requires explicit user approval";
    } else if (by === "user" || input.autoAccept) {
      status = "active";
      accepted = true;
    } else {
      status = "proposed";
      accepted = false;
      reason = "Memory fact proposed; requires user confirmation in /memory";
    }

    const now = new Date().toISOString();
    const fact: MemoryFact = {
      id: generateMemoryFactId(),
      kind: input.kind,
      text: input.text,
      rationale: input.rationale,
      anchors: resolvedAnchors,
      source: {
        session: input.source?.session,
        event: input.source?.event,
        by,
        untrusted: isUntrusted,
      },
      status,
      supersedes: input.supersedes,
      createdAt: now,
      verifiedAt: now,
    };

    // Validate before anything is written: an over-long fact would be saved
    // and then silently dropped on the next load.
    const checked = MemoryFactSchema.safeParse(fact);
    if (!checked.success) {
      const tooLong = checked.error.issues.some((i) => i.code === "too_big");
      throw new Error(
        tooLong
          ? "MEMORY_TOO_LONG: text exceeds 1000 characters; shorten it and try again"
          : `MEMORY_INVALID: ${checked.error.issues[0]?.message ?? "invalid fact"}`,
      );
    }

    // If supersedes is specified, mark old fact superseded
    if (input.supersedes && accepted) {
      const allFacts = await ProjectMemoryManager.loadFacts(workspaceRoot);
      const oldFact = allFacts.find((f) => f.id === input.supersedes);
      if (oldFact) {
        oldFact.status = "superseded";
        await ProjectMemoryManager.saveFact(workspaceRoot, oldFact);
      }
    }

    await ProjectMemoryManager.saveFact(workspaceRoot, fact);

    // If accepted and kind === "decision", append to decisions.md
    if (accepted && fact.kind === "decision") {
      await ProjectMemoryManager.appendDecisionFromFact(workspaceRoot, fact);
    }

    return { fact, accepted, reason };
  }

  /**
   * Accepts a proposed fact, promoting it to active.
   */
  static async acceptFact(workspaceRoot: string, factId: string): Promise<MemoryFact> {
    const facts = await ProjectMemoryManager.loadFacts(workspaceRoot);
    const fact = facts.find((f) => f.id === factId);
    if (!fact) {
      throw new Error(`Memory fact '${factId}' not found`);
    }

    if (fact.status !== "proposed") {
      throw new Error(
        `Memory fact '${factId}' is ${fact.status}; only a proposed fact can be accepted`,
      );
    }
    fact.status = "active";
    fact.verifiedAt = new Date().toISOString();

    if (fact.supersedes) {
      const oldFact = facts.find((f) => f.id === fact.supersedes);
      if (oldFact) {
        oldFact.status = "superseded";
        await ProjectMemoryManager.saveFact(workspaceRoot, oldFact);
      }
    }

    await ProjectMemoryManager.saveFact(workspaceRoot, fact);

    if (fact.kind === "decision") {
      await ProjectMemoryManager.appendDecisionFromFact(workspaceRoot, fact);
    }

    return fact;
  }

  /**
   * Rejects a proposed fact.
   */
  static async rejectFact(workspaceRoot: string, factId: string): Promise<MemoryFact> {
    const facts = await ProjectMemoryManager.loadFacts(workspaceRoot);
    const fact = facts.find((f) => f.id === factId);
    if (!fact) {
      throw new Error(`Memory fact '${factId}' not found`);
    }

    fact.status = "rejected";
    await ProjectMemoryManager.saveFact(workspaceRoot, fact);
    return fact;
  }

  /**
   * Active facts that are safe to show the model: anchored facts whose file
   * changed are left out (read only; the file is not modified).
   */
  static async filterFreshFacts(workspaceRoot: string, facts: MemoryFact[]): Promise<MemoryFact[]> {
    const fresh: MemoryFact[] = [];
    for (const fact of facts) {
      let stale = false;
      for (const anchor of fact.anchors) {
        const full = path.resolve(workspaceRoot, anchor.path);
        const rel = path.relative(path.resolve(workspaceRoot), full);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          stale = true;
          break;
        }
        const current = await ProjectMemoryManager.computeFileHash(full, anchor.lines);
        if (!current || current !== anchor.hash) {
          stale = true;
          break;
        }
      }
      if (!stale) fresh.push(fact);
    }
    return fresh;
  }

  /**
   * Evaluates anchors for hash mismatches and marks fact stale if modified.
   */
  static async checkStaleness(
    workspaceRoot: string,
    fact: MemoryFact,
  ): Promise<{ isStale: boolean; fact: MemoryFact }> {
    if (fact.status !== "active" || fact.anchors.length === 0) {
      return { isStale: false, fact };
    }

    let isStale = false;
    for (const anchor of fact.anchors) {
      const fullPath = path.resolve(workspaceRoot, anchor.path);
      const currentHash = await ProjectMemoryManager.computeFileHash(fullPath, anchor.lines);
      if (!currentHash || currentHash !== anchor.hash) {
        isStale = true;
        break;
      }
    }

    if (isStale) {
      fact.status = "stale";
      await ProjectMemoryManager.saveFact(workspaceRoot, fact);
    }

    return { isStale, fact };
  }

  /**
   * Appends a decision to .rylow/memory/decisions.md
   */
  static async appendDecisionFromFact(workspaceRoot: string, fact: MemoryFact): Promise<void> {
    const decisionsPath = ProjectMemoryManager.getDecisionsPath(workspaceRoot);
    const date = fact.createdAt.split("T")[0] ?? new Date().toISOString().split("T")[0];

    let currentContent = "";
    try {
      currentContent = await fs.readFile(decisionsPath, "utf-8");
    } catch {
      currentContent = "# Architecture Decisions\n\n";
    }

    // Count existing decisions to determine index
    const matches = currentContent.match(/## D-(\d+):/g) ?? [];
    const nextIndex = matches.length + 1;

    const sources = fact.anchors.map((a) => a.path).join(", ");
    const lines = [
      `## D-${nextIndex}: ${fact.text.slice(0, 80)}`,
      `- **Date:** ${date}`,
      `- **Status:** Accepted`,
      `- **Decision:** ${fact.text}`,
    ];

    if (fact.rationale) {
      lines.push(`- **Rationale:** ${fact.rationale}`);
    }
    if (sources) {
      lines.push(`- **Sources:** ${sources}`);
    }
    if (fact.supersedes) {
      lines.push(`- **Supersedes:** ${fact.supersedes}`);
    }
    lines.push("\n");

    await fs.mkdir(path.dirname(decisionsPath), { recursive: true });
    await fs.appendFile(decisionsPath, lines.join("\n"), "utf-8");
  }

  /**
   * Loads decisions.md content.
   */
  static async loadDecisions(workspaceRoot: string): Promise<string> {
    const decisionsPath = ProjectMemoryManager.getDecisionsPath(workspaceRoot);
    try {
      return await fs.readFile(decisionsPath, "utf-8");
    } catch {
      return "";
    }
  }

  /**
   * Retrieves active facts filtered and token-budgeted.
   */
  static async getRelevantFacts(
    workspaceRoot: string,
    query?: string,
    maxTokens: number = 1500,
  ): Promise<MemoryFact[]> {
    const allFacts = await ProjectMemoryManager.loadFacts(workspaceRoot);
    const activeFacts = allFacts.filter((f) => f.status === "active");

    if (!query) {
      return activeFacts.slice(0, Math.floor(maxTokens / 50));
    }

    const q = query.toLowerCase();
    const scored = activeFacts.map((fact) => {
      let score = 0;
      const text = fact.text.toLowerCase();
      if (text.includes(q)) score += 10;
      for (const word of q.split(/\s+/)) {
        if (word && text.includes(word)) score += 2;
      }
      return { fact, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.fact).slice(0, Math.floor(maxTokens / 50));
  }
}
