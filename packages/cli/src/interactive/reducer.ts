import * as os from "node:os";
import type { ContentBlock, RylowEvent } from "@rylow/protocol";
import {
  approvalCardComponent,
  assistantMessageComponent,
  autocompleteComponent,
  bumpBlock,
  composerComponent,
  createBlock,
  type Frame,
  getComposerCursorPosition,
  getInputModalCursorCol,
  historySearchCursorCol,
  historySearchLine,
  inputModalComponent,
  type Line,
  primaryArgOf,
  questionCardComponent,
  type RenderCtx,
  reasoningBlockComponent,
  renderBlockLines,
  renderSpinnerLine,
  type SpinnerLineProps,
  selectorComponent,
  shortenHome,
  statusLineComponent,
  type ToolCardProps,
  toolCardComponent,
  toolVerb,
  userMessageComponent,
} from "@rylow/tui";
import { commitComponent, commitFixedBlock, componentBlock } from "./blocks.js";
import { formatCount, isFreeModel } from "./commands/shared.js";
import { formatActionableError, formatNotice, isLocalServerDown } from "./errors.js";
import { shortcutsPanelRows } from "./help.js";
import { composerHint, queuedRows } from "./input-lane.js";
import { buildSettingsFrame } from "./settings/frame.js";
import { describeToolResult } from "./tool-feedback.js";
import type { ActiveToolCard, InteractiveState, ToolOutputRegion } from "./types.js";
import { voiceRows } from "./voice/rows.js";

/** Reasoning text kept per turn (about 20 KB); only shown when ui.showReasoning is "full". */
const REASONING_CHARS = 20_000;

/** Streamed tool output kept per card (about 4 KB); only the tail is ever shown. */
export const TOOL_OUTPUT_TAIL_CHARS = 4096;

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal escapes from tool output
const ANSI_AND_CONTROLS = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f\x7f]/g;

/**
 * Last three non-blank lines of tool output, with escape sequences and
 * control characters removed, one array element per line (never a raw
 * newline inside one span).
 */
export function toolOutputPreviewLines(output: string | undefined): string[] {
  return toolOutputAllLines(output).slice(-3);
}

/** Lines of tool output shown under a finished card before "ctrl+o to expand". */
export const COLLAPSED_OUTPUT_LINES = 3;
/** Most lines an expanded output block shows. */
const EXPANDED_OUTPUT_MAX = 200;
/** Output blocks remembered for ctrl+o. */
const OUTPUT_REGIONS_KEPT = 50;

/** All non-blank lines of tool output, escapes and control characters removed. */
export function toolOutputAllLines(output: string | undefined): string[] {
  return (output ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_AND_CONTROLS, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim());
}

/**
 * The tail of the output (a test or build run ends with its pass/fail summary),
 * with a "+N earlier lines" note above it when lines are hidden.
 */
function outputRegionLines(lines: string[], expanded: boolean, ascii: boolean): Line[] {
  const shown = expanded ? lines.slice(-EXPANDED_OUTPUT_MAX) : lines.slice(-COLLAPSED_OUTPUT_LINES);
  const out: Line[] = [];
  const hidden = lines.length - shown.length;
  if (hidden > 0) {
    out.push([
      {
        text: `     ${ascii ? "..." : "…"} +${hidden} earlier lines (ctrl+o to expand)`,
        style: "text.subtle",
      },
    ]);
  }
  out.push(...shown.map((l): Line => [{ text: `     ${l}`, style: "text.subtle" }]));
  return out;
}

/** Puts a finished card's output under it, collapsed; ctrl+o expands it later. */
function commitToolOutput(
  state: InteractiveState,
  card: ActiveToolCard,
  renderCtx: RenderCtx,
): void {
  const lines = toolOutputAllLines(card.outputPreview);
  // Only the last TOOL_OUTPUT_TAIL_CHARS are kept, so a full buffer starts mid-line: drop that piece.
  if ((card.outputPreview?.length ?? 0) >= TOOL_OUTPUT_TAIL_CHARS) lines.shift();
  if (lines.length === 0) return;
  const expanded = state.expandAllOutputs === true;
  const entry: ToolOutputRegion = { lines, region: [], expanded, block: undefined };
  // The block reads the expanded flag when it is drawn; ctrl+o flips it and bumps the block.
  const block = createBlock("output", (at) =>
    outputRegionLines(entry.lines, entry.expanded, at.caps?.unicode === "ascii"),
  );
  entry.block = block;
  entry.region = renderBlockLines(block, renderCtx);
  state.committedLines.push(...entry.region);
  state.onBlockCommitted?.(block, { fade: true });
  const list = state.toolOutputs ?? [];
  list.push(entry);
  state.toolOutputs = list.slice(-OUTPUT_REGIONS_KEPT);
}

/**
 * ctrl+o: expands the latest tool output that has more than three lines, or
 * collapses it again. With `all`, expands every kept output (or collapses them all).
 * Returns false when there is nothing to expand.
 */
export function toggleToolOutput(
  state: InteractiveState,
  renderCtx: RenderCtx,
  all = false,
): boolean {
  // /clear and friends empty the scrollback: forget outputs that are no longer on screen.
  const regions = (state.toolOutputs ?? []).filter(
    (r) => r.region[0] !== undefined && state.committedLines.includes(r.region[0]),
  );
  state.toolOutputs = regions;
  const expandable = regions.filter((r) => r.lines.length > COLLAPSED_OUTPUT_LINES);
  if (expandable.length === 0) return false;
  const ascii = renderCtx.caps?.unicode === "ascii";
  const latest = expandable[expandable.length - 1] as (typeof expandable)[number];
  const targets = all ? expandable : [latest];
  const next = all ? !expandable.every((r) => r.expanded) : !latest.expanded;
  if (all) state.expandAllOutputs = next;
  for (const r of targets) {
    const at = r.region[0] ? state.committedLines.indexOf(r.region[0]) : -1;
    r.expanded = next;
    let region: Line[];
    if (r.block) {
      bumpBlock(r.block);
      region = renderBlockLines(r.block, renderCtx);
    } else {
      region = outputRegionLines(r.lines, next, ascii);
    }
    if (at >= 0) state.committedLines.splice(at, r.region.length, ...region);
    r.region = region;
  }
  return true;
}

/** Commits a finished tool card; it eases in and its glyph flashes (see MotionDriver.transitionIn). */
function commitToolCard(state: InteractiveState, card: ActiveToolCard, renderCtx: RenderCtx): void {
  const block = commitComponent(
    state,
    "tool",
    toolCardComponent,
    toToolCardProps(card, nowOf(state)),
    renderCtx,
  );
  state.onBlockCommitted?.(block, { fade: true, flash: card.status !== "cancelled" });
}

function nowOf(state: InteractiveState): number {
  return state.now ? state.now() : Date.now();
}

/**
 * Commits the turn's reasoning to scrollback in the form ui.showReasoning
 * asks for ("collapsed": "▸ Thought for 8s"; "full": the whole text;
 * "hidden": nothing) and forgets it.
 */
export function flushReasoning(state: InteractiveState, renderCtx: RenderCtx): void {
  const r = state.reasoning;
  state.reasoning = undefined;
  if (!r?.text.trim()) return;
  const mode = state.showReasoning ?? "collapsed";
  if (mode === "hidden") return;
  const durationMs = Math.max(0, (r.endedAt ?? nowOf(state)) - r.startedAt);
  commitComponent(
    state,
    "reasoning",
    reasoningBlockComponent,
    { reasoning: r.text, expanded: mode === "full", durationMs },
    renderCtx,
  );
}

/** Starts the "paused" clock: time spent waiting for the person does not count as working time. */
export function pauseTimer(state: InteractiveState): void {
  if (state.pauseStartedAt === undefined) state.pauseStartedAt = nowOf(state);
}

/** Ends the pause started by pauseTimer; idempotent. */
export function resumeTimer(state: InteractiveState): void {
  if (state.pauseStartedAt === undefined) return;
  state.pausedMs = (state.pausedMs ?? 0) + Math.max(0, nowOf(state) - state.pauseStartedAt);
  state.pauseStartedAt = undefined;
}

/** Working time of the turn: elapsed time minus the time spent waiting for the person. */
export function workingMs(state: InteractiveState, now: number): number {
  if (state.turnStartedAt === undefined) return 0;
  const paused =
    (state.pausedMs ?? 0) + (state.pauseStartedAt !== undefined ? now - state.pauseStartedAt : 0);
  return Math.max(0, now - state.turnStartedAt - paused);
}

/** Longest file path or command shown in the working row before it is cut (the row clips again at narrow widths). */
const LABEL_ARG_MAX = 40;

function clipArg(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= LABEL_ARG_MAX ? one : `${one.slice(0, LABEL_ARG_MAX - 1)}…`;
}

/** What one running tool call is doing, in plain words: "Reading a.ts", "Running npm test". */
export function activityLabel(card: ActiveToolCard): string {
  const arg = clipArg(primaryArgOf(card.name, card.args));
  const withArg = (verb: string) => (arg ? `${verb} ${arg}` : verb);
  switch (card.name) {
    case "read_file":
    case "read_many":
      return withArg("Reading");
    case "grep":
    case "glob":
    case "list_dir":
    case "web_search":
      return withArg("Searching");
    case "edit_file":
    case "write_file":
    case "apply_patch":
      return withArg("Editing");
    case "web_fetch":
      return withArg("Fetching");
    case "shell":
    case "run_check":
      return withArg("Running");
    default:
      return withArg(`Running ${toolVerb(card.name).toLowerCase()}`);
  }
}

/**
 * The working row above the composer: one line, "✻ Thinking… 1m 05s · esc to
 * interrupt". While the person is asked for approval it reads "⏸ Waiting for
 * approval" with the timer frozen. It is the only place that says "esc to
 * interrupt" (the composer and the status line stay quiet). Undefined when
 * no turn is running.
 */
export function lifecycleLine(
  state: InteractiveState,
  renderCtx: RenderCtx,
  now: number,
): Line | undefined {
  if (!state.isRunning) return undefined;
  const elapsedMs = state.turnStartedAt !== undefined ? workingMs(state, now) : 0;
  // Two columns of indent, like the messages above it.
  const ctx: RenderCtx = { ...renderCtx, width: Math.max(1, renderCtx.width - 3) };
  const row = (props: SpinnerLineProps): Line => [{ text: "  " }, ...renderSpinnerLine(props, ctx)];
  if (state.interrupting) return row({ label: "Interrupting", elapsedMs, hint: "" });
  if (state.approvalPrompt) return row({ elapsedMs, paused: true, pausedFor: "approval" });
  if (state.questionPrompt) return row({ elapsedMs, paused: true, pausedFor: "your answer" });
  const cards = [...state.activeToolCards.values()].filter((c) => c.status !== "awaiting-approval");
  let label: string;
  if (cards.length === 1) {
    label = activityLabel(cards[0] as ActiveToolCard);
  } else if (cards.length > 1) {
    label = `Running ${cards.length} tools`;
  } else if (state.currentAssistantStreaming) {
    label = "Working";
  } else if (state.retry && state.lifecycleStatus === state.retry.label) {
    // "Retrying in 3s (rate limited)" counts down to "Retrying (rate limited)". The countdown is
    // the row's only timer: the turn's elapsed time would be a second, unrelated number.
    const left = Math.ceil((state.retry.startedAt + state.retry.delayMs - now) / 1000);
    label = state.retry.label.replace(/ in \d+s/, left > 0 ? ` in ${left}s` : "");
    return row({ label: label.replace(/[.…\s]+$/, ""), elapsedMs, hideTime: true });
  } else if (state.lifecycleStatus) {
    // A status from the run, the row adds its own ellipsis.
    label = state.lifecycleStatus.replace(/[.…\s]+$/, "");
  } else {
    label = "Thinking";
  }
  // The model went quiet (no events for a while): say so, the row eases to the warning color.
  if (!state.lifecycleStatus && cards.length === 0 && (renderCtx.fx?.stall ?? 0) > 0) {
    label = "Still working";
  }
  return row({ label, elapsedMs });
}

/** Props for a card; a running card's elapsed time is now minus its start. */
export function toToolCardProps(card: ActiveToolCard, now: number): ToolCardProps {
  return {
    name: card.name,
    state: card.status,
    args: card.args,
    risk: card.risk,
    elapsedMs:
      card.status === "running" && card.startTime !== undefined
        ? Math.max(0, now - card.startTime)
        : card.durationMs,
    summary: card.summary,
    summaryIsError: card.summaryIsError,
    error: card.error,
    outputPreview: card.outputPreview ? toolOutputPreviewLines(card.outputPreview) : undefined,
    diff: card.diff,
  };
}

/**
 * Index of the last paragraph break ("\n\n") in `text` that is not inside an
 * open ``` code fence, or -1. Everything before it can be committed.
 */
export function lastCommittableBreak(text: string): number {
  // One pass: track whether a ``` fence is open and remember the last paragraph
  // break seen while none is.
  let open = false;
  let last = -1;
  let pos = 0;
  for (;;) {
    const nl = text.indexOf("\n", pos);
    const end = nl === -1 ? text.length : nl;
    if (text.startsWith("```", pos) && end - pos >= 3) open = !open;
    if (nl === -1) break;
    if (text[nl + 1] === "\n" && !open) last = nl;
    pos = nl + 1;
  }
  return last;
}

/** One short, user-facing line for a message the loop wrote to the model. */
export function loopNoticeText(text: string): string {
  const failed = /^Verification failed \((?:attempt )?(\d+)\/(\d+)\)/.exec(text);
  if (failed) return `Checks failed (${failed[1]}/${failed[2]}), fixing…`;
  if (/^Continue exactly where you stopped/.test(text)) return "Output limit hit, continuing…";
  if (/loop|repeat/i.test(text.slice(0, 200)))
    return "Repeating the same steps, trying another way…";
  return "Working on it…";
}

/** ctx % = last request's input tokens over the model's window; hidden when the window is unknown. */
function updateContextPercent(state: InteractiveState): void {
  const window = state.contextWindowOf?.(state.model);
  if (!window || window <= 0 || state.lastContextTokens === undefined) {
    state.status.contextPercent = undefined;
    return;
  }
  state.status.contextPercent = Math.min(100, Math.round((state.lastContextTokens / window) * 100));
}

/** True when the last line in scrollback is empty (or there is none). */
function endsWithBlank(state: InteractiveState): boolean {
  const last = state.committedLines[state.committedLines.length - 1];
  return !last || last.every((s) => s.text.trim() === "");
}

/** One blank line between conversation blocks, never two. */
function ensureBlank(state: InteractiveState): void {
  if (!endsWithBlank(state)) state.committedLines.push([]);
}

/**
 * Commits assistant text as one block (markdown laid out at the width it is
 * drawn at), set off from what came before by a blank line and followed by
 * one, so the next block (a tool card, the next paragraph, the next turn)
 * starts clean. Only the first block of a streamed answer carries the "●"
 * bullet; the later ones (and a message cut short by an interrupt) continue it.
 */
export function commitAssistantBlock(
  state: InteractiveState,
  text: string,
  renderCtx: RenderCtx,
): void {
  const block = componentBlock(
    "assistant",
    assistantMessageComponent,
    { content: text, continuation: state.streamHeaderCommitted === true },
    renderCtx,
  );
  const lines = renderBlockLines(block, renderCtx);
  if (lines.length === 0) return;
  if (!state.streamHeaderCommitted) {
    ensureBlank(state);
    state.streamHeaderCommitted = true;
  }
  state.committedLines.push(...lines, []);
}

/**
 * Moves every finished paragraph of the streaming reply into scrollback, so
 * the live region only holds the open paragraph and markdown is not re-parsed
 * from the start on every delta.
 */
function commitFinishedParagraphs(state: InteractiveState, renderCtx: RenderCtx): void {
  const idx = lastCommittableBreak(state.currentAssistantStreaming);
  if (idx === -1) return;
  commitAssistantBlock(state, state.currentAssistantStreaming.slice(0, idx), renderCtx);
  // Keep the second "\n" so the blank line between paragraphs is rendered.
  state.currentAssistantStreaming = state.currentAssistantStreaming.slice(idx + 1);
}

/**
 * Updates the interactive state upon receiving an event from the agent runner.
 */
export function reduceEvent(
  state: InteractiveState,
  event: RylowEvent,
  renderCtx: RenderCtx,
): void {
  switch (event.type) {
    // isRunning belongs to the app (true for the whole runAgent call); a
    // loop turn ending does not mean the run is over.
    case "turn.started": {
      state.lifecycleStatus = undefined;
      state.turnStartedAt = nowOf(state);
      state.pausedMs = 0;
      state.pauseStartedAt = undefined;
      break;
    }

    case "reasoning.delta": {
      const r = state.reasoning ?? { text: "", startedAt: nowOf(state) };
      // Keep the tail: only the end of a very long chain of thought is ever shown.
      r.text = (r.text + event.data.reasoningDelta).slice(-REASONING_CHARS);
      r.endedAt = undefined;
      state.reasoning = r;
      state.lifecycleStatus = undefined;
      break;
    }

    case "reasoning.message": {
      if (state.reasoning) state.reasoning.endedAt = nowOf(state);
      break;
    }

    case "turn.completed": {
      state.lifecycleStatus = undefined;
      flushReasoning(state, renderCtx);
      break;
    }

    case "user.message": {
      const text = event.data.text;
      // Text the loop wrote for the model (continue prompts, verification
      // feedback, doom-loop notices, skill bodies) is never replayed to the
      // person: it becomes one short status line.
      if (event.data.origin === "loop") {
        commitFixedBlock(
          state,
          "notice",
          [[{ text: `  ${loopNoticeText(text)}`, style: "text.subtle" }]],
          renderCtx,
        );
        break;
      }
      ensureBlank(state);
      commitComponent(state, "user", userMessageComponent, { content: text }, renderCtx);
      state.committedLines.push([]);
      break;
    }

    case "assistant.delta": {
      if (state.reasoning && state.reasoning.endedAt === undefined) {
        state.reasoning.endedAt = nowOf(state);
      }
      state.currentAssistantStreaming += event.data.textDelta;
      state.lifecycleStatus = undefined;
      commitFinishedParagraphs(state, renderCtx);
      break;
    }

    case "assistant.message": {
      const content = event.data.content;
      const text = content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");

      if (state.streamHeaderCommitted) {
        // Earlier paragraphs are already in scrollback; commit only the rest.
        if (state.currentAssistantStreaming.trim().length > 0) {
          commitAssistantBlock(state, state.currentAssistantStreaming, renderCtx);
        }
      } else if (text.trim().length > 0) {
        commitAssistantBlock(state, text, renderCtx);
      }
      state.currentAssistantStreaming = "";
      state.streamHeaderCommitted = false;
      state.lifecycleStatus = undefined;
      // The thought that led to this message goes under it, as one line.
      flushReasoning(state, renderCtx);
      break;
    }

    case "tool.proposed": {
      const card: ActiveToolCard = {
        callId: event.data.callId,
        name: event.data.name,
        args: (event.data.args as Record<string, unknown>) ?? {},
        risk: event.data.risk,
        status: "queued",
      };
      state.activeToolCards.set(event.data.callId, card);
      state.lifecycleStatus = undefined;
      break;
    }

    case "tool.approval.requested": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) card.status = "awaiting-approval";
      state.lifecycleStatus = undefined;
      pauseTimer(state);
      break;
    }

    case "tool.approval.resolved": {
      // The call runs (tool.started follows) or is refused (tool.failed follows).
      const card = state.activeToolCards.get(event.data.callId);
      if (card && card.status === "awaiting-approval") card.status = "queued";
      resumeTimer(state);
      break;
    }

    case "tool.started": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "running";
        card.startTime = nowOf(state);
      }
      state.lifecycleStatus = undefined;
      break;
    }

    case "tool.output.delta": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        const output = (card.outputPreview ?? "") + event.data.outputDelta;
        card.outputPreview =
          output.length > TOOL_OUTPUT_TAIL_CHARS ? output.slice(-TOOL_OUTPUT_TAIL_CHARS) : output;
      }
      break;
    }

    case "tool.completed": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "succeeded";
        card.durationMs = card.startTime !== undefined ? nowOf(state) - card.startTime : undefined;
        const result = describeToolResult(card.name, event.data.content);
        card.summary = result.summary;
        card.summaryIsError = result.summaryIsError;
        // The result's own diff wins; otherwise keep the preview computed before the call.
        card.diff = result.diff ?? card.diff;
        commitToolCard(state, card, renderCtx);
        commitToolOutput(state, card, renderCtx);
        state.activeToolCards.delete(event.data.callId);
      }
      break;
    }

    case "tool.failed": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "failed";
        card.error = event.data.error;
        card.durationMs = card.startTime !== undefined ? nowOf(state) - card.startTime : undefined;
        card.diff = undefined;
        commitToolCard(state, card, renderCtx);
        commitToolOutput(state, card, renderCtx);
        state.activeToolCards.delete(event.data.callId);
      }
      break;
    }

    case "tool.cancelled": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "cancelled";
        card.durationMs = card.startTime !== undefined ? nowOf(state) - card.startTime : undefined;
        card.diff = undefined;
        commitToolCard(state, card, renderCtx);
        commitToolOutput(state, card, renderCtx);
        state.activeToolCards.delete(event.data.callId);
      }
      break;
    }

    case "provider.fallback": {
      commitFixedBlock(
        state,
        "notice",
        [
          [
            {
              text: `  ↻ Provider fallback: ${event.data.fromProvider} → ${event.data.toProvider} (${event.data.reason || "retrying with backoff"})`,
              style: "status.segment.ctx.warn",
            },
          ],
        ],
        renderCtx,
      );
      state.lifecycleStatus = `Switching to ${event.data.toModel}...`;
      break;
    }

    case "provider.retry": {
      // A retry after text already streamed restarts the answer: drop the unfinished text so the
      // new attempt does not print after it, and say once that the answer restarted.
      if (state.currentAssistantStreaming.trim().length > 0 || state.streamHeaderCommitted) {
        state.currentAssistantStreaming = "";
        if (state.streamHeaderCommitted) {
          commitFixedBlock(
            state,
            "notice",
            [
              [
                {
                  text: "  ↻ Connection dropped; the answer restarts below.",
                  style: "text.subtle",
                },
              ],
            ],
            renderCtx,
          );
        }
        state.streamHeaderCommitted = false;
      }
      // The working row shows the label ("Retrying in 4s (rate limited)"); the countdown can be
      // drawn from state.retry (startedAt + delayMs). Any later event clears the label.
      state.lifecycleStatus = event.data.label;
      state.retry = {
        attempt: event.data.attempt,
        maxAttempts: event.data.maxAttempts,
        delayMs: event.data.delayMs,
        reason: event.data.reason,
        label: event.data.label,
        startedAt: nowOf(state),
      };
      break;
    }

    case "usage.recorded": {
      // No catalog price for this usage: the status line shows "$?".
      if (event.data.costUsd === undefined && !state.status.isFree) {
        state.status.costUnknown = true;
      }
      if (event.data.costUsd !== undefined) {
        state.costUsd += event.data.costUsd;
        state.status.costUsd = state.costUsd;
        state.status.isFree = event.data.costUsd === 0 && isFreeModel(state.model);
      }
      if (event.data.inputTokens !== undefined || event.data.outputTokens !== undefined) {
        state.totalTokens += (event.data.inputTokens ?? 0) + (event.data.outputTokens ?? 0);
      }
      // Context use is what the last request sent (input plus cached input),
      // measured against the model's window, not a running total.
      if (event.data.inputTokens !== undefined) {
        state.lastContextTokens = event.data.inputTokens + (event.data.cachedInputTokens ?? 0);
        updateContextPercent(state);
      }
      break;
    }

    case "model.switched": {
      state.model = event.data.newModel;
      state.status.model = event.data.newModel;
      state.status.isFree = isFreeModel(event.data.newModel);
      updateContextPercent(state);
      break;
    }

    case "checkpoint.restored": {
      commitFixedBlock(
        state,
        "notice",
        [
          [
            {
              text: `[checkpoint] Restored workspace to: ${event.data.checkpointId}`,
              style: "status.segment.git",
            },
          ],
        ],
        renderCtx,
      );
      break;
    }

    case "context.compacted": {
      state.lastContextTokens = event.data.afterTokens;
      updateContextPercent(state);
      if (event.data.tier === "T1") {
        commitFixedBlock(
          state,
          "notice",
          [
            [
              {
                text: `Context compacted: ${formatCount(event.data.beforeTokens)} → ${formatCount(event.data.afterTokens)} tokens`,
                style: "text.subtle",
              },
            ],
          ],
          renderCtx,
        );
      }
      break;
    }

    case "error.raised": {
      const ascii = renderCtx.caps?.unicode === "ascii";
      // A problem the run recovered from is one warning line, never an error box.
      if (event.data.severity === "warning") {
        commitFixedBlock(
          state,
          "notice",
          formatNotice(event.data.error.userMessage, "warning", ascii),
          renderCtx,
        );
        break;
      }
      commitFixedBlock(
        state,
        "error",
        formatActionableError(event.data.error, {
          model: state.model,
          workspaceRoot: state.workspaceRoot,
          mode: state.mode,
          ascii,
        }),
        renderCtx,
      );
      // A refused local connection: the list of running servers may be stale, look again.
      if (isLocalServerDown(event.data.error, { model: state.model })) {
        void state.localDetector?.noteRefused();
      }
      break;
    }
  }
}

/** The status line's mic segment: only while the microphone is open or being finished. */
function voiceIndicator(state: InteractiveState): "listening" | "transcribing" | undefined {
  const phase = state.voice?.phase;
  if (phase === "listening" || phase === "starting") return "listening";
  return phase === "transcribing" ? "transcribing" : undefined;
}

/**
 * Builds the renderable frame from current interactive state.
 */
export function buildFrame(state: InteractiveState, renderCtx: RenderCtx): Frame {
  // The settings screen replaces the chat while it is open.
  if (state.settings) return buildSettingsFrame(state, renderCtx);
  const live: Line[] = [];
  const now = nowOf(state);
  let frameCursor: { row: number; col: number } | null = null;

  // 2. Any active (queued or running) tool cards
  for (const card of state.activeToolCards.values()) {
    live.push(...toolCardComponent.render(toToolCardProps(card, now), renderCtx));
  }

  // 3b. What the agent is waiting on, just above the composer.
  const lifecycle = lifecycleLine(state, renderCtx, now);
  if (lifecycle) live.push(lifecycle);

  // 4. Approval card if currently prompting user
  if (state.approvalPrompt) {
    live.push(
      ...approvalCardComponent.render(
        {
          tool: state.approvalPrompt.name,
          args: state.approvalPrompt.args,
          risk: state.approvalPrompt.risk,
          diff: state.approvalPrompt.diff,
          summary: state.approvalPrompt.summary,
          explanation: state.approvalPrompt.explanation,
          diffOffset: state.approvalPrompt.diffOffset,
          selected: state.approvalPrompt.selected,
          // Shown as ~/proj: the full home path is noise in a small box.
          cwd: shortenHome(state.workspaceRoot, os.homedir()),
        },
        renderCtx,
      ),
    );
  } else {
    if (state.questionPrompt) {
      const q = state.questionPrompt;
      const cardStart = live.length;
      live.push(...questionCardComponent.render(q.state, renderCtx, { plain: q.plain }));
      const at = q.plain ? null : questionCardComponent.cursor(q.state, renderCtx);
      if (at) frameCursor = { row: cardStart + at.row, col: at.col };
    } else if (state.inputModal) {
      const modalStartRow = live.length;
      live.push(...inputModalComponent.render(state.inputModal, renderCtx));
      frameCursor = {
        row: modalStartRow + 1,
        col: getInputModalCursorCol(state.inputModal, renderCtx),
      };
    } else if (state.selector) {
      live.push(...selectorComponent.render(state.selector, renderCtx));
    } else {
      // 4c. Autocomplete suggestions popup above composer
      if (state.autocomplete && state.autocomplete.items.length > 0) {
        live.push(...autocompleteComponent.render(state.autocomplete, renderCtx));
      }
      // 4d. The shortcuts panel ("?" on an empty composer).
      if (state.shortcutsOpen) {
        for (const row of shortcutsPanelRows(renderCtx.width, {
          voice: state.voiceController?.enabled === true,
        })) {
          live.push([{ text: `  ${row}`, style: "text.subtle" }]);
        }
      }
      // Prompts typed while a turn runs wait here, dim, one line each.
      live.push(...queuedRows(state, renderCtx));
      // Ctrl+R: the search row sits right above the composer.
      const searchRow = historySearchLine(state.composer, renderCtx);
      if (searchRow) live.push(searchRow);
      const searchRowIndex = live.length - 1;
      // 5. Composer prompt. It stays while a turn runs (dimmed, "Enter to queue"),
      //    so what the user types is visible.
      const composerStartRow = live.length;
      live.push(
        ...composerComponent.render({ ...state.composer, running: state.isRunning }, renderCtx),
      );
      // Voice sits right under the composer box: the waveform, then its hint row (listening,
      // transcribing, setup progress or the last problem), then the status line.
      live.push(...voiceRows(state.voice, renderCtx, false));
      const pos = getComposerCursorPosition(state.composer, renderCtx);
      if (searchRow) {
        frameCursor = { row: searchRowIndex, col: historySearchCursorCol(state.composer) };
      } else if (pos) {
        frameCursor = { row: composerStartRow + pos.row, col: pos.col };
      }
    }
  }

  // 6. A transient notice (e.g. "Press Ctrl+C again to exit") between the composer and
  //    the status line; with none, the status line sits right under the composer.
  //    Never written to scrollback.
  if (state.notice && state.notice.until > now) {
    live.push([{ text: `  ${state.notice.text}`, style: "text.subtle" }]);
  }

  // 7. Status line at bottom of live region
  live.push(
    ...statusLineComponent.render(
      {
        ...state.status,
        running: state.isRunning,
        voice: voiceIndicator(state),
        hint: state.status.hint ?? composerHint(state, renderCtx),
      },
      renderCtx,
    ),
  );

  // 3. The open block: only the paragraph still streaming (finished ones are already
  //    committed). The renderer draws it right after the history, in the scrolling chat.
  let open: Line[] | undefined;
  if (state.currentAssistantStreaming) {
    open = assistantMessageComponent.render(
      {
        content: state.currentAssistantStreaming,
        continuation: state.streamHeaderCommitted === true,
      },
      renderCtx,
    );
  }

  return {
    committed: state.committedLines,
    open,
    live,
    cursor: frameCursor,
    scrollOffset: state.chatScrollOffset,
  };
}

/** Event types worth showing again when a session is resumed (streaming deltas are covered by the final message). */
const REPLAYED = new Set<string>([
  "user.message",
  "assistant.message",
  "tool.proposed",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "tool.cancelled",
]);

/**
 * Folds a past session's events through the reducer so the conversation shows
 * in scrollback after /resume. At most the last `maxEvents` replayable events
 * are shown; live-only state (spinners, streaming text, open cards) is cleared.
 */
export function replayTranscript(
  state: InteractiveState,
  events: readonly RylowEvent[],
  renderCtx: RenderCtx,
  maxEvents = 400,
): void {
  const replayable = events.filter((e) => REPLAYED.has(e.type)).slice(-maxEvents);
  const skipped = events.filter((e) => REPLAYED.has(e.type)).length - replayable.length;
  if (skipped > 0) {
    state.committedLines.push([
      { text: `  … ${skipped} earlier event(s) not shown`, style: "text.subtle" },
    ]);
  }
  for (const ev of replayable) reduceEvent(state, ev, renderCtx);
  state.activeToolCards.clear();
  state.currentAssistantStreaming = "";
  state.streamHeaderCommitted = false;
  state.reasoning = undefined;
  state.lifecycleStatus = undefined;
}
