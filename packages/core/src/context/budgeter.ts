import type {
  CanonicalMessage,
  ContextCacheTier,
  ContextManifestData,
  ContextManifestExcluded,
  ContextManifestSection,
  ContextSectionKind,
  TaskLedger,
} from "@rylow/protocol";
import { estimateMessagesTokens, estimateTokens } from "./estimator.js";
import { renderLedgerMarkdown } from "./ledger.js";

export interface ModelContextLimits {
  contextWindow: number;
  maxOutput?: number | undefined;
}

export interface ContextBudgeterSettings {
  maxTokens?: number | undefined;
  reservedOutputTokens?: number | undefined;
  compactAt?: number | undefined;
  recentTurns?: number | undefined;
  workingSetMaxTokens?: number | undefined;
  repoMapMaxTokens?: number | undefined;
  ledgerMaxTokens?: number | undefined;
}

export interface CandidateFile {
  path: string;
  content: string;
  score?: number | undefined;
  edited?: boolean | undefined;
  readRecently?: boolean | undefined;
}

export interface BuildContextInput {
  model: ModelContextLimits;
  settings?: ContextBudgeterSettings | undefined;
  calibration?: number | undefined;
  systemPrompt?: string | undefined;
  toolsJson?: string | undefined;
  agentsMdChain?: string | undefined;
  skillsIndex?: string | undefined;
  compactionSummaries?: string[] | undefined;
  ledger?: TaskLedger | undefined;
  repoMapSlice?: string | undefined;
  environmentBlock?: string | undefined;
  workingFiles?: CandidateFile[] | undefined;
  recentMessages?: CanonicalMessage[] | undefined;
  currentUserMessage?: string | undefined;
}

export interface BuiltContextPacket {
  effectiveBudget: number;
  maxBudget: number;
  reservedOutput: number;
  estimatedInput: number;
  stablePrefixText: string;
  semiStableText: string;
  volatileText: string;
  /**
   * System blocks in cache order: the stable block (system prompt, project
   * instructions, skills) and the semi-stable block (summaries, ledger, repo
   * map, working files). Tools belong in the request's tools field, never here.
   */
  system: Array<{ text: string; cache: boolean }>;
  /** Conversation messages (no system message); volatile data rides on the last user message. */
  messages: CanonicalMessage[];
  manifest: ContextManifestData;
}

/**
 * Calculates candidate score for a working set file (CONTEXT_ENGINEERING §3.3).
 * Edited = +30, ReadRecently = +20, base = 10.
 */
export function scoreFile(file: CandidateFile): number {
  if (typeof file.score === "number") return file.score;
  let score = 10;
  if (file.edited) score += 30;
  if (file.readRecently) score += 20;
  return score;
}

/**
 * Builds a deterministic, cache-friendly, token-budgeted context packet.
 * Enforces the P15 budget (<= 50 ms), stable prefix caching, and emits context manifest.
 */
export function buildContextPacket(input: BuildContextInput): BuiltContextPacket {
  const cal = input.calibration ?? 1.0;
  const settings = input.settings ?? {};

  // 1. Compute effective budget and safety margins
  const windowLimit = Math.min(input.model.contextWindow, settings.maxTokens ?? 200000);
  const reservedOutput = Math.min(
    input.model.maxOutput ?? 16000,
    settings.reservedOutputTokens ?? 16000,
  );
  // 5% safety margin per CONTEXT_ENGINEERING §3.2
  const effective = Math.floor((windowLimit - reservedOutput) * 0.95);

  const sections: ContextManifestSection[] = [];
  const excluded: ContextManifestExcluded[] = [];

  // Helper to record a section
  function addSection(
    kind: ContextSectionKind,
    ref: string | undefined,
    text: string,
    cache: ContextCacheTier,
    reason: string,
  ): { text: string; tokens: number } {
    const tokens = estimateTokens(text, cal);
    sections.push({
      kind,
      ref,
      tokens,
      cache,
      reason,
      trust: "project",
      trimmed: false,
    });
    return { text, tokens };
  }

  // 2. Fixed sections (Stable prefix: cache breakpoint #1)
  // Always serialized byte-identically across turns (no timestamps, deterministic tool order)
  const sysText = (input.systemPrompt ?? "You are Rylow, a fast terminal AI coding agent.").trim();
  const toolsText = (input.toolsJson ?? "[]").trim();
  const agentsMdText = (input.agentsMdChain ?? "").trim();
  const skillsText = (input.skillsIndex ?? "").trim();

  const secSys = addSection("system", undefined, sysText, "prefix", "core system prompt");
  const secTools = addSection("tools", undefined, toolsText, "prefix", "sorted tool definitions");
  const secAgents = addSection(
    "instructions",
    undefined,
    agentsMdText,
    "prefix",
    "AGENTS.md chain",
  );
  const secSkills = addSection("skills-index", undefined, skillsText, "prefix", "skills index");

  const stablePrefixTokens = secSys.tokens + secTools.tokens + secAgents.tokens + secSkills.tokens;
  if (stablePrefixTokens > effective) {
    throw new Error(
      `CONTEXT_FIXED_OVERFLOW: Stable prefix (${stablePrefixTokens} tokens) exceeds effective budget (${effective} tokens)`,
    );
  }

  const stablePrefixParts = [secSys.text];
  if (secAgents.text) {
    stablePrefixParts.push(`\n## Project Instructions\n${secAgents.text}`);
  }
  if (secSkills.text) {
    stablePrefixParts.push(`\n## Skills Catalog\n${secSkills.text}`);
  }
  const stablePrefixText = stablePrefixParts.join("\n\n");

  let usedTokens = stablePrefixTokens;

  // 3. Semi-stable sections (cache breakpoint #2)
  const semiStableParts: string[] = [];

  // Compaction summaries
  if (input.compactionSummaries && input.compactionSummaries.length > 0) {
    const sumText = input.compactionSummaries.join("\n\n---\n\n");
    const secSum = addSection("summary", undefined, sumText, "semi", "compaction summaries");
    usedTokens += secSum.tokens;
    semiStableParts.push(`## Historical Task Summaries\n${sumText}`);
  }

  // Task ledger snapshot
  if (input.ledger) {
    const ledgerMd = renderLedgerMarkdown(input.ledger);
    const secLedger = addSection("ledger", undefined, ledgerMd, "semi", "task ledger snapshot");
    usedTokens += secLedger.tokens;
    semiStableParts.push(`## Task Ledger Snapshot\n${ledgerMd}`);
  }

  // Repo map slice
  if (input.repoMapSlice) {
    const secRepo = addSection("repo-map", undefined, input.repoMapSlice, "semi", "repo map slice");
    if (usedTokens + secRepo.tokens <= effective) {
      usedTokens += secRepo.tokens;
      semiStableParts.push(`## Repository Map\n${input.repoMapSlice}`);
    } else {
      excluded.push({
        kind: "repo-map",
        tokens: secRepo.tokens,
        why: "budget",
      });
    }
  }

  const semiStableText = semiStableParts.join("\n\n");

  // 4. Volatile sections
  const volatileParts: string[] = [];

  // Environment block (runtime values: date, cwd, git branch, approval mode)
  if (input.environmentBlock) {
    const secEnv = addSection(
      "environment",
      undefined,
      input.environmentBlock,
      "none",
      "runtime environment block",
    );
    usedTokens += secEnv.tokens;
    volatileParts.push(input.environmentBlock);
  }

  // Working set files (ranked by score, trimmable by workingSetMaxTokens / remaining budget)
  const workingSetParts: string[] = [];
  if (input.workingFiles && input.workingFiles.length > 0) {
    const workingSetMax = settings.workingSetMaxTokens ?? 24000;
    let workingSetUsed = 0;

    const sortedFiles = [...input.workingFiles].sort((a, b) => scoreFile(b) - scoreFile(a));
    for (const file of sortedFiles) {
      const fileText = `File: ${file.path}\n\`\`\`\n${file.content}\n\`\`\``;
      const fileTokens = estimateTokens(fileText, cal);

      if (usedTokens + fileTokens <= effective && workingSetUsed + fileTokens <= workingSetMax) {
        usedTokens += fileTokens;
        workingSetUsed += fileTokens;
        addSection(
          "file",
          file.path,
          fileText,
          "none",
          file.edited ? "edited in session" : "recently read",
        );
        workingSetParts.push(fileText);
      } else {
        excluded.push({
          kind: "file",
          ref: file.path,
          tokens: fileTokens,
          why: "budget",
        });
      }
    }
  }

  // Current user message
  if (input.currentUserMessage) {
    const userTokens = estimateTokens(input.currentUserMessage, cal);
    addSection("user", undefined, input.currentUserMessage, "none", "current user prompt");
    usedTokens += userTokens;
  }

  const volatileText = volatileParts.join("\n\n");

  // 5. System blocks and message history
  const semiBlock = [semiStableText, workingSetParts.join("\n\n")].filter(Boolean).join("\n\n");
  const system: BuiltContextPacket["system"] = [{ text: stablePrefixText, cache: true }];
  if (semiBlock) system.push({ text: semiBlock, cache: true });

  // Recent history, cut at turn boundaries so a tool result never loses its call.
  let kept = input.recentMessages
    ? sliceRecentTurns(input.recentMessages, settings.recentTurns ?? 6)
    : [];
  let keptTokens = estimateMessagesTokens(kept, cal);
  // Over budget: drop the oldest turns until the request fits.
  while (kept.length > 0 && usedTokens + keptTokens > effective) {
    const next = sliceRecentTurns(kept, countTurns(kept) - 1);
    if (next.length === kept.length) break;
    excluded.push({
      kind: "older-turns",
      tokens: keptTokens - estimateMessagesTokens(next, cal),
      why: "budget",
    });
    kept = next;
    keptTokens = estimateMessagesTokens(kept, cal);
  }
  if (kept.length > 0) {
    addSection("recent-turns", undefined, "", "none", `${kept.length} recent messages`);
    const last = sections[sections.length - 1];
    if (last) last.tokens = keptTokens;
    usedTokens += keptTokens;
  }

  const messages: CanonicalMessage[] = kept.filter((m) => m.role !== "system");
  if (input.currentUserMessage) {
    const lastMsg = messages.at(-1);
    if (lastMsg?.role !== "user") {
      messages.push({
        id: "msg_user_prompt",
        role: "user",
        content: [{ type: "text", text: input.currentUserMessage }],
      });
    }
  }
  // Per-turn volatile data (environment) goes on the last user message, after
  // every cached block, so it never invalidates the prompt cache.
  if (volatileText) {
    const lastIdx = messages.length - 1;
    const lastMsg = messages[lastIdx];
    if (lastMsg?.role === "user") {
      messages[lastIdx] = {
        ...lastMsg,
        content: [...lastMsg.content, { type: "text", text: `\n\n${volatileText}` }],
      };
    } else {
      messages.push({
        id: "msg_volatile",
        role: "user",
        content: [{ type: "text", text: volatileText }],
      });
    }
  }

  // 6. Build slices for event compatibility
  const slices = sections.map((s) => ({
    name: s.kind,
    tokens: s.tokens,
    cacheable: s.cache !== "none",
  }));

  const manifest: ContextManifestData = {
    effectiveTokens: effective,
    maxBudget: windowLimit,
    slices,
    window: windowLimit,
    reservedOutput,
    estimatedInput: usedTokens,
    calibration: cal,
    sections,
    excluded,
  };

  return {
    effectiveBudget: effective,
    maxBudget: windowLimit,
    reservedOutput,
    estimatedInput: usedTokens,
    stablePrefixText,
    semiStableText,
    volatileText,
    system,
    messages,
    manifest,
  };
}

/** Indexes where a turn group starts: a user prompt or an assistant message (with its tool results). */
function turnStarts(messages: readonly CanonicalMessage[]): number[] {
  const starts: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "user" || m.role === "assistant") starts.push(i);
  });
  return starts;
}

function countTurns(messages: readonly CanonicalMessage[]): number {
  return turnStarts(messages).length;
}

/**
 * Keeps the last `turns` turn groups. Cuts only where a group begins, so a
 * tool result is never separated from the assistant message that called it.
 */
export function sliceRecentTurns(messages: CanonicalMessage[], turns: number): CanonicalMessage[] {
  if (turns <= 0) return [];
  const starts = turnStarts(messages);
  if (starts.length <= turns) {
    const first = starts[0] ?? 0;
    return messages.slice(first);
  }
  const cut = starts[starts.length - turns] ?? 0;
  return messages.slice(cut);
}
