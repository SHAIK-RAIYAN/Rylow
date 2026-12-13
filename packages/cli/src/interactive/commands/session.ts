import {
  CheckpointManager,
  type CheckpointRecord,
  listProjectSessions,
  resolveLatestSessionId,
  resumeSession,
  type SessionListing,
  SessionStore,
} from "@rylow/core";
import type { CommandContext, SlashCommandResult } from "./shared.js";

/** "5m ago", "3h ago", "2d ago". */
export function relativeTime(thenMs: number, nowMs: number = Date.now()): string {
  const sec = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

/** `{relative time} · {first prompt, 50 chars} · {N turns} · {model}` */
export function sessionLabel(row: SessionListing, nowMs: number = Date.now()): string {
  const prompt = row.firstPrompt.replace(/\s+/g, " ").trim();
  const shown = prompt.length > 50 ? `${prompt.slice(0, 49)}…` : prompt || "(no prompt)";
  const turns = `${row.turns} turn${row.turns === 1 ? "" : "s"}`;
  return `${relativeTime(row.updatedAt, nowMs)} · ${shown} · ${turns} · ${row.model || "unknown model"}`;
}

async function handleSessions(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state } = ctx;
  const rows = await listProjectSessions(state.workspaceRoot, { limit: 20 });
  // The live session is read from memory: its log may not be flushed to disk yet.
  const turns = state.session.getEvents().filter((e) => e.type === "turn.started").length;
  const lines = [
    `Current session: ${state.sessionId} (${turns} turn${turns === 1 ? "" : "s"})`,
    `Workspace: ${state.workspaceRoot}`,
  ];
  const others = rows.filter((r) => r.id !== state.sessionId);
  if (others.length === 0) {
    lines.push("", "No other sessions for this workspace.");
  } else {
    lines.push("", "Sessions (newest first; /resume <id> continues one):");
    for (const r of others) lines.push(`  ${r.id}  ${sessionLabel(r)}`);
  }
  return { handled: true, message: lines.join("\n") };
}

async function handleResume(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state, args } = ctx;
  try {
    let sidToResume = args[0];
    if (!sidToResume) {
      if (state.openSelector) {
        const rows = await listProjectSessions(state.workspaceRoot, {
          limit: 20,
          excludeId: state.sessionId,
        });
        if (rows.length === 0) {
          return { handled: true, message: "No previous sessions found for this workspace." };
        }
        const picked = await state.openSelector(
          "Select Session to Resume",
          rows.map((r) => ({ id: r.id, label: sessionLabel(r), description: r.id })),
        );
        if (!picked?.id) return { handled: true };
        sidToResume = picked.id;
      } else {
        sidToResume = await resolveLatestSessionId(state.workspaceRoot);
      }
    }
    if (!sidToResume) return { handled: true, message: "Usage: /resume [session-id]" };

    const res = await resumeSession({ projectRoot: state.workspaceRoot, sessionId: sidToResume });
    state.session = res.session;
    state.sessionId = res.session.sessionId;
    const resumedState = res.session.getState();
    state.model = resumedState.model.main ?? state.model;
    state.status.model = state.model;
    state.mode = resumedState.mode ?? state.mode;
    state.status.mode = state.mode;

    // Show the earlier conversation so the person sees where they are.
    state.committedLines.push([{ text: "── resumed session ──", style: "text.subtle" }]);
    state.replay?.(res.session.getEvents());
    return {
      handled: true,
      message: `✓ Resumed session: ${sidToResume} (${res.session.getEvents().length} events loaded).`,
    };
  } catch (err) {
    return { handled: true, message: `Failed to resume session: ${(err as Error).message}` };
  }
}

function checkpointLabel(r: CheckpointRecord): string {
  const files = r.filesChanged?.length ? ` · ${r.filesChanged.length} file(s)` : "";
  return `${relativeTime(Date.parse(r.ts))} · ${r.description || r.reason || "checkpoint"}${files}`;
}

/**
 * /undo restores the latest checkpoint that has not been restored yet, so
 * repeating it walks back one edit at a time (the snapshot a restore takes of
 * itself is never a target). "/undo list" opens a picker; "/undo <id>" restores one.
 */
async function handleUndo(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state, args, checkpointManager } = ctx;
  const cm = checkpointManager ?? new CheckpointManager({ workspaceRoot: state.workspaceRoot });
  try {
    const all = await cm.listCheckpoints();
    state.restoredCheckpoints ??= new Set<string>();
    const restored = state.restoredCheckpoints;
    const candidates = all
      .filter((r) => r.reason !== "pre-restore" && !restored.has(r.id))
      .reverse(); // newest first
    if (candidates.length === 0) {
      return {
        handled: true,
        message:
          all.length === 0
            ? "No checkpoints available to undo.\nCheckpoints are automatically created before file mutations (edit_file, write_file, apply_patch)."
            : "Nothing left to undo: every checkpoint has been restored.",
      };
    }

    let target: CheckpointRecord | undefined = candidates[0];
    const arg = args[0];
    if (arg === "list" || arg === "pick") {
      if (!state.openSelector) {
        return {
          handled: true,
          message: candidates.map((r) => `  ${r.id}  ${checkpointLabel(r)}`).join("\n"),
        };
      }
      const picked = await state.openSelector(
        "Restore checkpoint",
        candidates.map((r) => ({ id: r.id, label: checkpointLabel(r), description: r.id })),
      );
      if (!picked?.id) return { handled: true };
      target = candidates.find((r) => r.id === picked.id);
    } else if (arg) {
      target = all.find((r) => r.id === arg || r.id.startsWith(arg));
      if (!target) return { handled: true, message: `No checkpoint '${arg}'. Try /undo list.` };
    }
    if (!target) return { handled: true, message: "No checkpoint found." };

    const result = await cm.restoreCheckpoint(target.id);
    restored.add(target.id);
    const files = [...result.restoredFiles, ...result.removedFiles];
    const more = files.length > 6 ? `, +${files.length - 6} more` : "";
    const list = files.length > 0 ? `: ${files.slice(0, 6).join(", ")}${more}` : "";
    return {
      handled: true,
      message: `Restored workspace to checkpoint ${target.id} (${target.description || target.reason}). ${files.length} file(s)${list}.`,
    };
  } catch (err) {
    return { handled: true, message: `Failed to restore checkpoint: ${(err as Error).message}` };
  }
}

/** Slash commands of the "session" group. Returns undefined when the command is not in this group. */
export async function handleSessionCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, state } = ctx;
  switch (command) {
    case "/resume":
      return handleResume(ctx);

    case "/sessions":
      return handleSessions(ctx);

    case "/undo":
      return handleUndo(ctx);

    case "/new": {
      const newSession = await SessionStore.create({
        projectRoot: state.workspaceRoot,
        model: state.model,
        mode: state.mode,
      });

      state.session = newSession;
      state.sessionId = newSession.getState().meta.id;
      // Scrollback is append-only: mark the boundary instead of clearing it.
      state.committedLines.push([{ text: "── new session ──", style: "text.subtle" }]);
      state.activeToolCards.clear();
      state.currentAssistantStreaming = "";
      state.streamHeaderCommitted = false;
      state.costUsd = 0;
      state.totalTokens = 0;
      state.status.costUsd = 0;
      state.status.costUnknown = false;

      return {
        handled: true,
        message: `Started new session: ${state.sessionId}`,
      };
    }

    case "/quit":
    case "/exit": {
      state.shouldQuit = true;
      return { handled: true, quit: true };
    }

    default:
      return undefined;
  }
}
