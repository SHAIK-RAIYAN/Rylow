import type { ContentBlock, RylowEvent } from "@rylow/protocol";
import {
  approvalCardComponent,
  assistantMessageComponent,
  autocompleteComponent,
  composerComponent,
  type Frame,
  formatElapsed,
  getComposerCursorPosition,
  getInputModalCursorCol,
  inputModalComponent,
  type Line,
  type RenderCtx,
  reasoningBlockComponent,
  selectorComponent,
  spinnerGlyph,
  statusLineComponent,
  type ToolCardProps,
  toolCardComponent,
  userMessageComponent,
} from "@rylow/tui";
import { formatActionableError } from "./errors.js";
import { describeToolResult } from "./tool-feedback.js";
import type { ActiveToolCard, InteractiveState } from "./types.js";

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
  return (output ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_AND_CONTROLS, "")
    .split("\n")
    .filter((l) => l.trim())
    .slice(-3);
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
  state.committedLines.push(
    ...reasoningBlockComponent.render(
      { reasoning: r.text, expanded: mode === "full", durationMs },
      renderCtx,
    ),
  );
}

/** "12s" / "1m 05s": whole seconds for the lifecycle line. */
function wholeSeconds(ms: number): string {
  return ms < 60_000 ? `${Math.floor(ms / 1000)}s` : formatElapsed(ms);
}

/**
 * The lifecycle line above the composer: what the agent is waiting on.
 * Undefined when nothing needs saying (idle, streaming text, or an approval
 * card is already asking).
 */
export function lifecycleLine(
  state: InteractiveState,
  renderCtx: RenderCtx,
  now: number,
): Line | undefined {
  if (!state.isRunning) return undefined;
  let label: string | undefined;
  let hint = true;
  if (state.interrupting) {
    label = "Interrupting…";
    hint = false;
  } else if (state.approvalPrompt) {
    return undefined;
  } else {
    const cards = [...state.activeToolCards.values()].filter(
      (c) => c.status !== "awaiting-approval",
    );
    if (cards.length > 0) {
      label = `Running ${cards.length} ${cards.length === 1 ? "tool" : "tools"}…`;
    } else if (state.currentAssistantStreaming) {
      return undefined;
    } else if (state.lifecycleStatus) {
      label = state.lifecycleStatus;
    } else if (state.reasoning && state.reasoning.endedAt === undefined) {
      label = "Reasoning…";
    } else {
      label = "Thinking…";
    }
  }
  const elapsed =
    state.turnStartedAt !== undefined ? wholeSeconds(Math.max(0, now - state.turnStartedAt)) : "";
  const line: Line = [
    { text: `  ${spinnerGlyph(renderCtx)} `, style: "spinner" },
    { text: label, style: "text.muted" },
  ];
  if (elapsed) line.push({ text: `  ${elapsed}`, style: "text.subtle" });
  if (hint) line.push({ text: "  · esc to interrupt", style: "text.subtle" });
  return line;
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
  let idx = text.lastIndexOf("\n\n");
  while (idx !== -1) {
    const before = text.slice(0, idx);
    const fences = before.split("\n").filter((l) => l.startsWith("```")).length;
    if (fences % 2 === 0) return idx;
    idx = idx === 0 ? -1 : text.lastIndexOf("\n\n", idx - 1);
  }
  return -1;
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
 * Pushes rendered assistant text into scrollback: set off from what came
 * before by a blank line, and followed by one, so the next block (a tool card,
 * the next paragraph, the next turn) starts clean.
 */
function commitAssistantText(state: InteractiveState, text: string, renderCtx: RenderCtx): void {
  // Only the first paragraph of a streamed answer carries the "●" bullet.
  const lines = assistantMessageComponent.render(
    { content: text, continuation: state.streamHeaderCommitted === true },
    renderCtx,
  );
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
  commitAssistantText(state, state.currentAssistantStreaming.slice(0, idx), renderCtx);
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
      // Text the loop wrote itself (continue prompts, verification feedback,
      // doom-loop notices) is a dim notice, not a message the user typed.
      if (event.data.origin === "loop") {
        for (const line of text.split("\n")) {
          state.committedLines.push([{ text: `  ${line}`, style: "text.subtle" }]);
        }
        break;
      }
      ensureBlank(state);
      state.committedLines.push(...userMessageComponent.render({ content: text }, renderCtx), []);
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
          commitAssistantText(state, state.currentAssistantStreaming, renderCtx);
        }
      } else if (text.trim().length > 0) {
        commitAssistantText(state, text, renderCtx);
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
      break;
    }

    case "tool.approval.resolved": {
      // The call runs (tool.started follows) or is refused (tool.failed follows).
      const card = state.activeToolCards.get(event.data.callId);
      if (card && card.status === "awaiting-approval") card.status = "queued";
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
        const lines = toolCardComponent.render(toToolCardProps(card, nowOf(state)), renderCtx);
        state.committedLines.push(...lines);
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
        const lines = toolCardComponent.render(toToolCardProps(card, nowOf(state)), renderCtx);
        state.committedLines.push(...lines);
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
        const lines = toolCardComponent.render(toToolCardProps(card, nowOf(state)), renderCtx);
        state.committedLines.push(...lines);
        state.activeToolCards.delete(event.data.callId);
      }
      break;
    }

    case "provider.fallback": {
      state.committedLines.push([
        {
          text: `  ↻ Provider fallback: ${event.data.fromProvider} → ${event.data.toProvider} (${event.data.reason || "retrying with backoff"})`,
          style: "status.segment.ctx.warn",
        },
      ]);
      state.lifecycleStatus = `Switching to ${event.data.toModel}...`;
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
        state.status.isFree =
          event.data.costUsd === 0 &&
          (state.model.startsWith("ollama/") || state.model.includes("free"));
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
      state.status.isFree = event.data.newModel.startsWith("ollama/");
      updateContextPercent(state);
      break;
    }

    case "checkpoint.restored": {
      state.committedLines.push([
        {
          text: `[checkpoint] Restored workspace to: ${event.data.checkpointId}`,
          style: "status.segment.git",
        },
      ]);
      break;
    }

    case "context.compacted": {
      state.lastContextTokens = event.data.afterTokens;
      updateContextPercent(state);
      if (event.data.tier === "T1") {
        state.committedLines.push([
          {
            text: `Context compacted: ${event.data.beforeTokens.toLocaleString()} → ${event.data.afterTokens.toLocaleString()} tokens`,
            style: "text.subtle",
          },
        ]);
      }
      break;
    }

    case "error.raised": {
      const errorLines = formatActionableError(event.data.error, {
        model: state.model,
        workspaceRoot: state.workspaceRoot,
        mode: state.mode,
      });
      state.committedLines.push(...errorLines);
      break;
    }
  }
}

/**
 * Builds the renderable frame from current interactive state.
 */
export function buildFrame(state: InteractiveState, renderCtx: RenderCtx): Frame {
  const live: Line[] = [];
  const now = nowOf(state);
  let frameCursor: { row: number; col: number } | null = null;

  // 2. Any active (queued or running) tool cards
  for (const card of state.activeToolCards.values()) {
    live.push(...toolCardComponent.render(toToolCardProps(card, now), renderCtx));
  }

  // 3. Live streaming assistant delta preview (placeholder; sized below once
  //    the rest of the live region is known).
  const streamingAt = live.length;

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
          diffOffset: state.approvalPrompt.diffOffset,
          cwd: state.workspaceRoot,
        },
        renderCtx,
      ),
    );
  } else {
    if (state.inputModal) {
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
      // 5. Composer prompt. It stays while a turn runs (dimmed, "Enter to queue"),
      //    so what the user types is visible.
      const composerStartRow = live.length;
      live.push(
        ...composerComponent.render({ ...state.composer, running: state.isRunning }, renderCtx),
      );
      const pos = getComposerCursorPosition(state.composer, renderCtx);
      if (pos) {
        frameCursor = { row: composerStartRow + pos.row, col: pos.col };
      }
    }
  }

  // 6. A transient notice (e.g. "Press Ctrl+C again to exit") or a blank separator
  //    line between composer/content and status line. Never written to scrollback.
  if (state.notice && state.notice.until > now) {
    live.push([{ text: `  ${state.notice.text}`, style: "text.subtle" }]);
  } else {
    live.push([{ text: "", style: "text" }]);
  }

  // 7. Status line at bottom of live region
  live.push(
    ...statusLineComponent.render({ ...state.status, running: state.isRunning }, renderCtx),
  );

  // 3. Streaming preview: only the open paragraph, capped so the whole live
  //    region fits on screen (finished paragraphs are already committed).
  if (state.currentAssistantStreaming) {
    const body = assistantMessageComponent.render(
      {
        content: state.currentAssistantStreaming,
        continuation: state.streamHeaderCommitted === true,
      },
      renderCtx,
    );
    const rows = renderCtx.rows ?? 24;
    const cap = Math.max(3, rows - live.length - 1);
    const shown = body.length > cap ? body.slice(body.length - cap) : body;
    live.splice(streamingAt, 0, ...shown);
    if (frameCursor) frameCursor.row += shown.length;
  }

  return {
    committed: state.committedLines,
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
