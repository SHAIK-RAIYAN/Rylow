import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type MemoryFactKind, ProjectMemoryManager } from "@rylow/core";
import type { ContextManifestData } from "@rylow/protocol";
import { relativeTime } from "./session.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";

/** Slash commands of the "context" group. Returns undefined when the command is not in this group. */
export async function handleContextCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  switch (command) {
    case "/context": {
      const session = state.session;
      const sessionState = session.getState();
      const events = session.getEvents();
      const lastManifestEvt = [...events].reverse().find((e) => e.type === "context.manifest");

      let manifestData: ContextManifestData | undefined;
      if (lastManifestEvt && "data" in lastManifestEvt) {
        manifestData = lastManifestEvt.data as ContextManifestData;
      }
      if (!manifestData) {
        const { buildContextPacket } = await import("@rylow/core");
        const packet = buildContextPacket({
          model: { contextWindow: 200000, maxOutput: 16000 },
          ledger: sessionState.ledger,
          currentUserMessage: "Preview context allocation",
        });
        manifestData = packet.manifest;
      }

      const eff = manifestData.effectiveTokens ?? 190000;
      const est = manifestData.estimatedInput ?? 0;
      const pct = Math.min(100, Math.round((est / eff) * 100));

      const barLen = 20;
      const filled = Math.min(barLen, Math.round((pct / 100) * barLen));
      const bar = "█".repeat(filled) + "░".repeat(barLen - filled);

      const lines = [
        "Context Budget & Manifest:",
        `  Model:            ${state.model}`,
        `  Window:           ${manifestData.maxBudget?.toLocaleString() ?? "200,000"} tokens`,
        `  Effective Budget: ${eff.toLocaleString()} tokens`,
        `  Estimated Input:  ${est.toLocaleString()} tokens (${pct}%)`,
        `  Utilization:      [${bar}] ${pct}%`,
      ];

      if (manifestData.sections && manifestData.sections.length > 0) {
        lines.push(`\nSections (${manifestData.sections.length}):`);
        for (const s of manifestData.sections) {
          const cacheLabel =
            s.cache === "prefix" ? "[prefix]" : s.cache === "semi" ? "[semi]  " : "[none]  ";
          const refStr = s.ref ? ` (${s.ref})` : s.reason ? ` (${s.reason})` : "";
          lines.push(
            `  ${cacheLabel} ${s.kind.padEnd(14)} ${s.tokens.toLocaleString().padStart(6)} tok${refStr}`,
          );
        }
      }

      if (manifestData.excluded && manifestData.excluded.length > 0) {
        lines.push(`\nExcluded (${manifestData.excluded.length}):`);
        for (const x of manifestData.excluded) {
          lines.push(`  [${x.why}] ${x.kind}: ${x.tokens.toLocaleString()} tok`);
        }
      }

      return {
        handled: true,
        message: lines.join("\n"),
      };
    }

    case "/recall": {
      const query = args.join(" ").trim();
      if (!query) {
        return {
          handled: true,
          message: "Usage: /recall <query> [--around <eventId>]",
        };
      }

      const session = state.session;
      const index = state.sessionIndex;
      if (!index) {
        return {
          handled: true,
          message:
            "Recall is unavailable: the session index needs node:sqlite with FTS5 (Node >= 22.5).",
        };
      }

      let aroundId: string | undefined;
      const aroundIdx = args.indexOf("--around");
      let cleanQuery = query;
      if (aroundIdx !== -1 && args[aroundIdx + 1]) {
        aroundId = args[aroundIdx + 1];
        cleanQuery = args.filter((_, idx) => idx !== aroundIdx && idx !== aroundIdx + 1).join(" ");
      }

      const searchRes = index.searchRecall({
        query: cleanQuery || query,
        around: aroundId,
        sessionId: session.sessionId,
      });

      if (searchRes.hits.length === 0) {
        return {
          handled: true,
          message: `No recall matches found for "${query}".`,
        };
      }

      const lines = [`Recall search results for "${query}" (${searchRes.hits.length} hit(s)):`];
      if (searchRes.note) {
        lines.push(`  Note: ${searchRes.note}`);
      }
      lines.push("");

      for (let i = 0; i < searchRes.hits.length; i++) {
        const hit = searchRes.hits[i];
        if (!hit) continue;
        const at = session.getEvents().find((e) => e.id === hit.event)?.ts;
        const when = at ? ` · ${relativeTime(Date.parse(at))}` : "";
        lines.push(
          `[${i + 1}] Turn ${hit.turn}${when} (${hit.kind}) — ${hit.event} (score: ${hit.score})`,
        );
        lines.push(`    ${hit.snippet.replace(/\r?\n/g, " ")}`);
        lines.push("");
      }

      return {
        handled: true,
        message: lines.join("\n").trim(),
      };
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
        const rawKind = (args[1]?.toLowerCase() ?? "convention") as MemoryFactKind;
        const validKinds: MemoryFactKind[] = [
          "architecture",
          "convention",
          "command",
          "gotcha",
          "dependency",
          "decision",
          "preference",
        ];
        const kind: MemoryFactKind = validKinds.includes(rawKind) ? rawKind : "convention";
        const text = args.slice(2).join(" ");
        if (!text) {
          return {
            handled: true,
            message:
              "Usage: /memory add <architecture|convention|command|gotcha|dependency|decision|preference> <text>",
          };
        }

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
        let importedCount = 0;
        try {
          const agentsContent = await fs.readFile(
            path.join(state.workspaceRoot, "AGENTS.md"),
            "utf-8",
          );
          const lines = agentsContent.split("\n");
          for (const line of lines) {
            const trimmedLine = line.trim();
            if (trimmedLine.startsWith("- ") && trimmedLine.length > 5) {
              const text = trimmedLine.slice(2).trim();
              await ProjectMemoryManager.proposeFact(state.workspaceRoot, {
                kind: "convention",
                text,
                source: { by: "import", session: state.sessionId },
                autoAccept: false,
              });
              importedCount++;
            }
          }
        } catch {
          // ignore
        }
        return {
          handled: true,
          message: `Imported ${importedCount} proposed fact(s) from AGENTS.md (review with /memory).`,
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
