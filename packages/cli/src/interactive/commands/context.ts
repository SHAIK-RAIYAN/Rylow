import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type MemoryFactKind, ProjectMemoryManager } from "@rylow/core";
import type { ContextManifestData } from "@rylow/protocol";
import { relativeTime } from "./session.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";
import { formatCount } from "./shared.js";

/** Plain names for the parts of the context. */
const SECTION_NAMES: Record<string, string> = {
  system: "instructions",
  tools: "tools",
  instructions: "project rules",
  "skills-index": "skills",
  ledger: "plan",
  summary: "summary",
  "repo-map": "code map",
  file: "files",
  retrieval: "search results",
  "recent-turns": "recent chat",
  "older-turns": "older chat",
  environment: "environment",
  user: "your message",
};

/** The hits of the last /recall per app, so "--around 2" can name a result by its number. */
const lastRecall = new WeakMap<object, { sessionId: string; hits: { event: string }[] }>();

const MEMORY_KINDS: readonly MemoryFactKind[] = [
  "architecture",
  "convention",
  "command",
  "gotcha",
  "dependency",
  "decision",
  "preference",
];

/** Slash commands of the "context" group. Returns undefined when the command is not in this group. */
export async function handleContextCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  switch (command) {
    case "/context": {
      const events = state.session.getEvents();
      const lastManifestEvt = [...events].reverse().find((e) => e.type === "context.manifest");
      let manifest =
        lastManifestEvt && "data" in lastManifestEvt
          ? (lastManifestEvt.data as ContextManifestData)
          : undefined;
      // The window comes from the active model; a number is never made up.
      const window = state.contextWindowOf?.(state.model) ?? manifest?.window;
      if (!manifest && window) {
        // Before the first request: what a request would hold, sized for this model.
        const { buildContextPacket } = await import("@rylow/core");
        manifest = buildContextPacket({
          model: { contextWindow: window, maxOutput: Math.min(16000, Math.floor(window / 4)) },
          ledger: state.session.getState().ledger,
          currentUserMessage: "",
        }).manifest;
      }
      const used = state.lastContextTokens ?? manifest?.estimatedInput;
      if (used === undefined) {
        return {
          handled: true,
          message: [
            "Nothing has been sent to the model yet.",
            window ? `${state.model} can hold ${formatCount(window)} tokens.` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        };
      }
      const lines: string[] = [];
      if (window && window > 0) {
        const pct = Math.min(100, Math.round((used / window) * 100));
        const filled = Math.round((pct / 100) * 20);
        lines.push(
          `Context: ${pct}% full (${formatCount(used)} of ${formatCount(window)} tokens)`,
          `[${"█".repeat(filled)}${"░".repeat(20 - filled)}]`,
        );
      } else {
        lines.push(`Context: ${formatCount(used)} tokens in use (window size unknown)`);
      }
      // The biggest parts, by plain name; cache tiers and trust levels stay internal.
      const byKind = new Map<string, number>();
      for (const sec of manifest?.sections ?? []) {
        byKind.set(sec.kind, (byKind.get(sec.kind) ?? 0) + sec.tokens);
      }
      const top = [...byKind.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
      if (top.length > 0) {
        lines.push(
          `Biggest parts: ${top.map(([k, t]) => `${SECTION_NAMES[k] ?? k} ${formatCount(t)}`).join(" · ")}`,
        );
      }
      const left = manifest?.excluded?.length ?? 0;
      if (left > 0) lines.push(`${left} item${left === 1 ? "" : "s"} left out to save space.`);
      if (window && used / window >= 0.7) lines.push("Getting full. /compact shortens the chat.");
      return { handled: true, message: lines.join("\n") };
    }

    case "/recall": {
      // "--around <n>" shows the neighbours of result n from the last search.
      const aroundAt = args.indexOf("--around");
      const aroundArg = aroundAt !== -1 ? args[aroundAt + 1] : undefined;
      const cleanQuery = args
        .filter((_, idx) => aroundAt === -1 || (idx !== aroundAt && idx !== aroundAt + 1))
        .join(" ")
        .trim();
      const prevEntry = lastRecall.get(state);
      const previous = prevEntry?.sessionId === state.sessionId ? prevEntry.hits : undefined;
      if (!cleanQuery && !aroundArg) {
        return { handled: true, message: "Usage: /recall <words to look for>" };
      }

      const session = state.session;
      const index = state.sessionIndex;
      if (!index) {
        return {
          handled: true,
          message: "Search is not available here (it needs Node 22.5 or newer).",
        };
      }

      let aroundId: string | undefined;
      if (aroundArg) {
        const n = Number(aroundArg);
        aroundId = Number.isInteger(n) ? previous?.[n - 1]?.event : aroundArg;
        if (!aroundId) {
          return {
            handled: true,
            message: `There is no result ${aroundArg}. Search first with /recall <words>.`,
          };
        }
      }

      const searchRes = index.searchRecall({
        query: cleanQuery || undefined,
        around: aroundId,
        sessionId: session.sessionId,
      });
      // Keep the numbered list from the real search; --around must not replace it.
      if (!aroundId) lastRecall.set(state, { sessionId: state.sessionId, hits: searchRes.hits });

      if (searchRes.hits.length === 0) {
        const failed = searchRes.note?.startsWith("FTS search failed");
        return {
          handled: true,
          message: aroundId
            ? "That result is no longer available."
            : failed
              ? `Could not search: ${searchRes.note?.replace("FTS search failed: ", "")}`
              : `Nothing found for "${cleanQuery}".`,
        };
      }

      const events = session.getEvents();
      const shown = searchRes.hits.slice(0, aroundId ? 8 : 5);
      const lines = [
        aroundId
          ? Number.isInteger(Number(aroundArg))
            ? `Around result ${aroundArg}:`
            : "Around that result:"
          : `Found ${searchRes.hits.length} match${searchRes.hits.length === 1 ? "" : "es"}:`,
      ];
      for (let i = 0; i < shown.length; i++) {
        const hit = shown[i];
        if (!hit) continue;
        const at = events.find((e) => e.id === hit.event)?.ts;
        const when = at ? ` · ${relativeTime(Date.parse(at))}` : "";
        const snippet = hit.snippet.replace(/\s+/g, " ").trim();
        lines.push(`  ${i + 1}. turn ${hit.turn}${when}: ${snippet.slice(0, 100)}`);
      }
      if (searchRes.hits.length > shown.length) {
        lines.push(`  …and ${searchRes.hits.length - shown.length} more`);
      }
      lines.push("Use /recall --around <number> to see what was around one.");
      return { handled: true, message: lines.join("\n") };
    }

    case "/compact": {
      if (state.isRunning) {
        return {
          handled: true,
          message: "A turn is running. Wait for it to finish, then /compact.",
        };
      }
      if (!state.compact) {
        return { handled: true, message: "/compact is not available in this session." };
      }
      try {
        const focus = args.join(" ").trim() || undefined;
        return { handled: true, message: await state.compact(focus) };
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        return { handled: true, message: `Compaction failed; the history is unchanged. ${why}` };
      }
    }

    case "/memory": {
      const sub = args[0]?.toLowerCase() ?? "list";

      if (sub === "list" || args.length === 0) {
        const facts = await ProjectMemoryManager.loadFacts(state.workspaceRoot);
        const active = facts.filter((f) => f.status === "active");
        const proposed = facts.filter((f) => f.status === "proposed");
        const stale = facts.filter((f) => f.status === "stale");
        const decisions = await ProjectMemoryManager.loadDecisions(state.workspaceRoot);

        const lines: string[] = ["=== Project Memory ==="];
        lines.push(
          `Total Facts: ${facts.length} (Active: ${active.length}, Proposed: ${proposed.length}, Stale: ${stale.length})`,
        );
        lines.push("");

        if (active.length > 0) {
          lines.push("Active Facts:");
          for (const f of active) {
            lines.push(`  • [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("");
        }

        if (proposed.length > 0) {
          lines.push("Proposed Facts (require approval):");
          for (const f of proposed) {
            lines.push(`  ? [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("  Use `/memory accept <id>` or `/memory reject <id>`");
          lines.push("");
        }

        if (stale.length > 0) {
          lines.push("Stale Facts (anchor mismatch):");
          for (const f of stale) {
            lines.push(`  ! [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("");
        }

        if (decisions.trim()) {
          lines.push("Architecture Decisions (from .rylow/memory/decisions.md):");
          const decisionLines = decisions.split("\n").filter((l) => l.startsWith("## D-"));
          for (const d of decisionLines) {
            lines.push(`  ${d}`);
          }
        }

        return { handled: true, message: lines.join("\n") };
      }

      if (sub === "add") {
        const first = args[1]?.toLowerCase() as MemoryFactKind | undefined;
        // The first word is the kind only when it is one; otherwise it is part of the fact.
        const hasKind = first !== undefined && MEMORY_KINDS.includes(first);
        const kind: MemoryFactKind = hasKind ? first : "convention";
        const text = args.slice(hasKind ? 2 : 1).join(" ");
        if (!text) {
          return {
            handled: true,
            message: `Usage: /memory add [kind] <text>   (kind: ${MEMORY_KINDS.join(", ")}; default convention)`,
          };
        }

        try {
          const res = await ProjectMemoryManager.proposeFact(state.workspaceRoot, {
            kind,
            text,
            source: { by: "user", session: state.sessionId },
            autoAccept: true,
          });
          return {
            handled: true,
            message: `Added memory fact [${res.fact.id}] (${res.fact.kind}): ${res.fact.text}`,
          };
        } catch (err) {
          // A fact that looks like a secret or is too long is refused with a reason.
          return { handled: true, message: `Could not add the fact: ${(err as Error).message}` };
        }
      }

      if (sub === "accept") {
        const id = args[1];
        if (!id) {
          return { handled: true, message: "Usage: /memory accept <fact_id>" };
        }
        try {
          const accepted = await ProjectMemoryManager.acceptFact(state.workspaceRoot, id);
          return { handled: true, message: `Accepted memory fact [${accepted.id}] as active.` };
        } catch (err) {
          return { handled: true, message: `Error accepting fact: ${(err as Error).message}` };
        }
      }

      if (sub === "reject") {
        const id = args[1];
        if (!id) {
          return { handled: true, message: "Usage: /memory reject <fact_id>" };
        }
        try {
          const rejected = await ProjectMemoryManager.rejectFact(state.workspaceRoot, id);
          return { handled: true, message: `Rejected memory fact [${rejected.id}].` };
        } catch (err) {
          return { handled: true, message: `Error rejecting fact: ${(err as Error).message}` };
        }
      }

      if (sub === "import") {
        let content: string;
        try {
          content = await fs.readFile(path.join(state.workspaceRoot, "AGENTS.md"), "utf-8");
        } catch (err) {
          const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
          return {
            handled: true,
            message: missing
              ? "No AGENTS.md in this folder. Run /init to create one."
              : `✗ Could not read AGENTS.md: ${(err as Error).message}`,
          };
        }
        let importedCount = 0;
        let skippedCount = 0;
        let negative = false;
        for (const line of content.split(/\r?\n/)) {
          const trimmedLine = line.trim();
          if (trimmedLine.startsWith("#")) {
            // Bullets under a "Never" or "Avoid" heading are prohibitions: keep that meaning.
            negative = /^#+\s*(never|avoid|don.?t|do not|forbidden|prohibited)\b/i.test(
              trimmedLine,
            );
            continue;
          }
          if (!/^[-*] /.test(trimmedLine) || trimmedLine.length <= 5) continue;
          let text = trimmedLine.slice(2).trim();
          if (negative && !/^(never|do not|don.?t|avoid)\b/i.test(text)) text = `Never: ${text}`;
          try {
            await ProjectMemoryManager.proposeFact(state.workspaceRoot, {
              kind: "convention",
              text,
              source: { by: "import", session: state.sessionId },
              autoAccept: false,
            });
            importedCount++;
          } catch {
            // One bad line (secret-shaped or too long) must not stop the rest.
            skippedCount++;
          }
        }
        return {
          handled: true,
          message: `Imported ${importedCount} proposed fact(s) from AGENTS.md${
            skippedCount > 0 ? `, skipped ${skippedCount}` : ""
          } (review with /memory).`,
        };
      }

      return {
        handled: true,
        message:
          "Unknown /memory subcommand. Usage: /memory [list | add <kind> <text> | accept <id> | reject <id> | import]",
      };
    }

    default:
      return undefined;
  }
}
