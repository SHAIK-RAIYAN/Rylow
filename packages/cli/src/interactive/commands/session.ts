import {
  CheckpointManager,
  type CheckpointRecord,
  listProjectSessions,
  resumeSession,
  type SessionListing,
  SessionStore,
} from "@rylow/core";
import { truncateLine } from "@rylow/tui";
import type { CommandContext, SlashCommandResult } from "./shared.js";
import {
  adoptSession,
  applyModelChange,
  formatCount,
  selectableModes,
  shortSessionId,
} from "./shared.js";

/** "5m ago", "3h ago", "2d ago". */
export function relativeTime(thenMs: number, nowMs: number = Date.now()): string {
  const sec = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

/** `{relative time} · {first prompt, 50 columns} · {N turns} · {model}` */
export function sessionLabel(row: SessionListing, nowMs: number = Date.now()): string {
  const prompt = row.firstPrompt.replace(/\s+/g, " ").trim();
  // Cut by display columns and between graphemes: never inside an emoji or a wide character.
  const shown = prompt ? (truncateLine([{ text: prompt }], 50)[0]?.text ?? "") : "(no prompt)";
  const turns = `${row.turns} turn${row.turns === 1 ? "" : "s"}`;
  return `${relativeTime(row.updatedAt, nowMs)} · ${shown} · ${turns} · ${row.model || "unknown model"}`;
}

/** The sessions of this workspace other than the live one, newest first. */
async function otherSessions(ctx: CommandContext, limit: number): Promise<SessionListing[]> {
  return listProjectSessions(ctx.state.workspaceRoot, {
    limit,
    excludeId: ctx.state.sessionId,
  });
}

async function handleSessions(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state } = ctx;
  const others = await otherSessions(ctx, 6);
  // The live session is read from memory: its log may not be flushed to disk yet.
  const turns = state.session.getEvents().filter((e) => e.type === "turn.started").length;
  const lines = [`This chat: ${turns} turn${turns === 1 ? "" : "s"}`];
  if (others.length === 0) {
    lines.push("No other chats in this folder yet.");
  } else {
    lines.push("Earlier chats (newest first):");
    for (const r of others.slice(0, 5)) lines.push(`  ${sessionLabel(r)}`);
    if (others.length > 5) lines.push("  …and more");
    lines.push("Type /resume to continue one.");
  }
  return { handled: true, message: lines.join("\n") };
}

/** A session id from what the person typed: a full id, or the short form /status shows. */
export function matchSessionRef(
  rows: readonly SessionListing[],
  ref: string,
): { id: string } | { error: string } {
  const wanted = ref.trim().toLowerCase();
  const exact = rows.find((r) => r.id.toLowerCase() === wanted);
  if (exact) return { id: exact.id };
  const matches = rows.filter((r) => {
    const id = r.id.toLowerCase();
    return (
      (wanted.length >= 4 &&
        (id.startsWith(wanted) || id.startsWith(`ses_${wanted}`) || id.endsWith(wanted))) ||
      shortSessionId(id) === wanted
    );
  });
  if (matches.length === 1 && matches[0]) return { id: matches[0].id };
  if (matches.length > 1) {
    return {
      error: `More than one chat matches '${ref}'. Type /resume and pick one from the list.`,
    };
  }
  return { error: `No earlier chat matches '${ref}'. Type /resume to see the list.` };
}

async function handleResume(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state, args } = ctx;
  try {
    let sidToResume: string | undefined;
    const rows = await otherSessions(ctx, 20);
    if (args[0]) {
      const live = state.sessionId.toLowerCase();
      const wanted = args[0].toLowerCase();
      if (live === wanted || shortSessionId(live) === wanted) {
        return { handled: true, message: "That is the chat you are in now." };
      }
      const found = matchSessionRef(rows, args[0]);
      if ("error" in found) return { handled: true, message: found.error };
      sidToResume = found.id;
    } else {
      if (rows.length === 0) {
        return { handled: true, message: "No earlier chats in this folder." };
      }
      if (state.openSelector) {
        const picked = await state.openSelector(
          "Continue which chat?",
          rows.map((r) => ({ id: r.id, label: sessionLabel(r) })),
        );
        if (!picked?.id) return { handled: true };
        sidToResume = picked.id;
      } else {
        // Plain mode: the newest chat other than this one.
        sidToResume = rows[0]?.id;
      }
    }
    if (!sidToResume) return { handled: true, message: "Usage: /resume [chat]" };

    const res = await resumeSession({ projectRoot: state.workspaceRoot, sessionId: sidToResume });
    await adoptSession(state, res.session);

    const resumed = res.session.getState();
    if (resumed.model.main) applyModelChange(state, resumed.model.main);
    // A stored mode is only taken when this person may use it (yolo needs allowYolo).
    if (resumed.mode && selectableModes(state).includes(resumed.mode)) {
      state.mode = resumed.mode;
      state.status.mode = resumed.mode;
    }

    // Show the earlier conversation so the person sees where they are.
    state.committedLines.push([{ text: "── resumed session ──", style: "text.subtle" }]);
    state.replay?.(res.session.getEvents());
    const turns = res.session.getEvents().filter((e) => e.type === "turn.started").length;
    return {
      handled: true,
      message: `✓ Continuing an earlier chat (${turns} turn${turns === 1 ? "" : "s"}).`,
    };
  } catch (err) {
    return { handled: true, message: `✗ Could not resume: ${(err as Error).message}` };
  }
}

function checkpointWhat(r: CheckpointRecord): string {
  const n = r.filesChanged?.length ?? 0;
  const files = n > 0 ? ` · ${n} file${n === 1 ? "" : "s"}` : "";
  return `${relativeTime(Date.parse(r.ts))}${files}`;
}

/** Files that restoring `target` brings back: its own and those of every later checkpoint not yet undone. */
function filesToRestore(
  all: readonly CheckpointRecord[],
  target: CheckpointRecord,
  restored: ReadonlySet<string>,
): string[] {
  const from = all.findIndex((r) => r.id === target.id);
  const set = new Set<string>();
  for (const r of all.slice(Math.max(0, from))) {
    if (r.reason === "pre-restore" || (r.id !== target.id && restored.has(r.id))) continue;
    for (const f of r.filesChanged ?? []) set.add(f);
  }
  return [...set];
}

/**
 * /undo restores the latest checkpoint that has not been restored yet, so
 * repeating it walks back one edit at a time (the snapshot a restore takes of
 * itself is never a target). It shows which files change and asks once.
 * "/undo list" opens a picker; "/undo <id>" targets one (a unique prefix is
 * enough); "/undo yes" skips the question (plain mode, scripts).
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
            ? "Nothing to undo yet. Rylow saves your files before it changes them."
            : "Nothing left to undo.",
      };
    }

    const confirmed = args.some((a) => a === "yes" || a === "--yes" || a === "-y");
    const rest = args.filter((a) => a !== "yes" && a !== "--yes" && a !== "-y");
    const arg = rest[0];
    let target: CheckpointRecord | undefined = candidates[0];
    if (arg === "list" || arg === "pick") {
      if (!state.openSelector) {
        return {
          handled: true,
          message: candidates
            .slice(0, 8)
            .map((r) => `  ${checkpointWhat(r)}`)
            .join("\n"),
        };
      }
      const picked = await state.openSelector(
        "Restore files to how they were",
        candidates.map((r) => ({ id: r.id, label: checkpointWhat(r), description: r.description })),
      );
      if (!picked?.id) return { handled: true };
      target = candidates.find((r) => r.id === picked.id);
    } else if (arg) {
      // A prefix must name one checkpoint, and a snapshot taken by a restore is only
      // reachable by its full id.
      const exact = all.find((r) => r.id === arg);
      const prefixed = all.filter((r) => r.reason !== "pre-restore" && r.id.startsWith(arg));
      if (!exact && prefixed.length > 1) {
        return {
          handled: true,
          message: `'${arg}' matches ${prefixed.length} saved states. Type /undo list to pick one.`,
        };
      }
      target = exact ?? prefixed[0];
      if (!target) return { handled: true, message: `No saved state '${arg}'. Try /undo list.` };
    }
    if (!target) return { handled: true, message: "Nothing to undo." };

    const files = filesToRestore(all, target, restored);
    const shown = files.slice(0, 6).join(", ");
    const more = files.length > 6 ? `, +${files.length - 6} more` : "";
    const what =
      files.length > 0
        ? `${files.length} file${files.length === 1 ? "" : "s"}: ${shown}${more}`
        : "the files Rylow changed";
    if (!confirmed) {
      if (!state.openSelector) {
        return {
          handled: true,
          message: `This will restore ${what}.\nType /undo yes to do it.`,
        };
      }
      const answer = await state.openSelector(`Restore ${what}?`, [
        { id: "yes", label: "Yes, restore them", description: checkpointWhat(target) },
        { id: "no", label: "No, keep them as they are" },
      ]);
      if (answer?.id !== "yes") return { handled: true, message: "Nothing was changed." };
    }

    const result = await cm.restoreCheckpoint(target.id);
    restored.add(target.id);
    // Everything newer than the target is undone with it; walking back starts from here.
    const from = all.findIndex((r) => r.id === target.id);
    for (const r of all.slice(Math.max(0, from))) restored.add(r.id);
    const count = result.restoredFiles.length + result.removedFiles.length;
    return {
      handled: true,
      message: `✓ Restored ${formatCount(count)} file${count === 1 ? "" : "s"}.${
        count > 0 && count <= 6
          ? ` ${[...result.restoredFiles, ...result.removedFiles].join(", ")}`
          : ""
      }`,
    };
  } catch (err) {
    return { handled: true, message: `✗ Could not undo: ${(err as Error).message}` };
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

    case "/new":
    case "/clear": {
      const newSession = await SessionStore.create({
        projectRoot: state.workspaceRoot,
        model: state.model,
        mode: state.mode,
      });
      await adoptSession(state, newSession);
      // Scrollback is append-only: mark the boundary instead of clearing it.
      state.committedLines.push([{ text: "── new session ──", style: "text.subtle" }]);
      return { handled: true, message: "✓ Started a new chat." };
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
