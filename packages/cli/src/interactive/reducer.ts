import type { ContentBlock, RylowEvent } from "@rylow/protocol";
import {
  approvalCardComponent,
  assistantMessageComponent,
  autocompleteComponent,
  composerComponent,
  type Frame,
  getComposerCursorPosition,
  getInputModalCursorCol,
  inputModalComponent,
  type Line,
  type RenderCtx,
  selectorComponent,
  statusLineComponent,
  type ToolCardProps,
  toolCardComponent,
  userMessageComponent,
} from "@rylow/tui";
import { formatActionableError } from "./errors.js";
import { getToolActionDescription, getToolResultSummary } from "./tool-feedback.js";
import type { ActiveToolCard, InteractiveState } from "./types.js";

const STRIP_ANSI_REGEX =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape and control character stripper
  /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f\x7f]/g;

function stripAnsi(text: string): string {
  return text.replace(STRIP_ANSI_REGEX, "");
}

export function toToolCardProps(card: ActiveToolCard): ToolCardProps {
  const previewLines = card.outputPreview
    ? stripAnsi(card.outputPreview)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .filter((l) => l.trim().length > 0)
        .slice(-3)
    : undefined;

  return {
    name: card.name,
    actionDescription: card.actionDescription ?? getToolActionDescription(card.name, card.args),
    state: card.status,
    args: card.args,
    risk: card.risk,
    durationMs: card.durationMs,
    summary: card.summary,
    error: card.error,
    outputPreview: previewLines && previewLines.length > 0 ? previewLines : undefined,
  };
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
    case "turn.started": {
      state.isRunning = true;
      state.lifecycleStatus = "Thinking...";
      break;
    }

    case "turn.completed": {
      state.isRunning = false;
      state.lifecycleStatus = undefined;
      break;
    }

    case "user.message": {
      const text = event.data.text;
      const lines = userMessageComponent.render({ content: text }, renderCtx);
      state.committedLines.push(...lines);
      break;
    }

    case "assistant.delta": {
      state.currentAssistantStreaming += event.data.textDelta;
      state.lifecycleStatus = undefined;

      // Find the last paragraph boundary (\n\n) not inside an open code fence
      const text = state.currentAssistantStreaming;
      let boundaryIndex = text.lastIndexOf("\n\n");
      while (boundaryIndex !== -1) {
        const before = text.slice(0, boundaryIndex);
        const fenceMatches = before.match(/(?:^|\n)\s*```/g);
        const fenceCount = fenceMatches ? fenceMatches.length : 0;
        if (fenceCount % 2 === 0) {
          break;
        }
        boundaryIndex = text.lastIndexOf("\n\n", boundaryIndex - 1);
      }

      if (boundaryIndex !== -1) {
        const toCommit = text.slice(0, boundaryIndex + 2);
        state.currentAssistantStreaming = text.slice(boundaryIndex + 2);
        const lines = assistantMessageComponent.render(
          { content: toCommit, hideHeader: Boolean(state.streamHeaderCommitted) },
          renderCtx,
        );
        state.committedLines.push(...lines);
        state.streamHeaderCommitted = true;
      }
      break;
    }

    case "assistant.message": {
      if (state.currentAssistantStreaming.trim().length > 0) {
        const lines = assistantMessageComponent.render(
          {
            content: state.currentAssistantStreaming,
            hideHeader: Boolean(state.streamHeaderCommitted),
          },
          renderCtx,
        );
        state.committedLines.push(...lines);
      } else if (!state.streamHeaderCommitted) {
        const content = event.data.content;
        const text = content
          .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
          .map((b) => b.text)
          .join("\n");

        if (text.trim().length > 0) {
          const lines = assistantMessageComponent.render({ content: text }, renderCtx);
          state.committedLines.push(...lines);
        }
      }
      state.currentAssistantStreaming = "";
      state.streamHeaderCommitted = false;
      state.lifecycleStatus = undefined;
      break;
    }

    case "tool.proposed": {
      const card: ActiveToolCard = {
        callId: event.data.callId,
        name: event.data.name,
        actionDescription: getToolActionDescription(
          event.data.name,
          (event.data.args as Record<string, unknown>) ?? {},
        ),
        args: (event.data.args as Record<string, unknown>) ?? {},
        risk: event.data.risk,
        status: "queued",
      };
      state.activeToolCards.set(event.data.callId, card);
      state.lifecycleStatus = undefined;
      break;
    }

    case "tool.started": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "running";
        card.startTime = Date.now();
      }
      state.lifecycleStatus = undefined;
      break;
    }

    case "tool.output" as unknown as "tool.output.delta":
    case "tool.output.delta": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        const delta =
          (event.data as unknown as { outputDelta?: string; output?: string }).outputDelta ??
          (event.data as unknown as { output?: string }).output ??
          "";
        const next = (card.outputPreview ?? "") + delta;
        card.outputPreview = next.length > 4096 ? next.slice(-4096) : next;
      }
      break;
    }

    case "tool.completed": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "succeeded";
        card.durationMs = card.startTime ? Date.now() - card.startTime : undefined;
        card.summary = getToolResultSummary(card.name, {
          content: event.data.content,
        });
        const lines = toolCardComponent.render(toToolCardProps(card), renderCtx);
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
        const lines = toolCardComponent.render(toToolCardProps(card), renderCtx);
        state.committedLines.push(...lines);
        state.activeToolCards.delete(event.data.callId);
      }
      break;
    }

    case "tool.cancelled": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "cancelled";
        const lines = toolCardComponent.render(toToolCardProps(card), renderCtx);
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
      if (event.data.costUsd !== undefined) {
        state.costUsd += event.data.costUsd;
        state.status.costUsd = state.costUsd;
        state.status.isFree =
          event.data.costUsd === 0 &&
          (state.model.startsWith("ollama/") || state.model.includes("free"));
      }
      if (event.data.inputTokens !== undefined || event.data.outputTokens !== undefined) {
        state.totalTokens += (event.data.inputTokens ?? 0) + (event.data.outputTokens ?? 0);
        state.status.contextPercent = Math.min(100, Math.round((state.totalTokens / 128000) * 100));
      }
      break;
    }

    case "model.switched": {
      state.model = event.data.newModel;
      state.status.model = event.data.newModel;
      state.status.isFree = event.data.newModel.startsWith("ollama/");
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
  let frameCursor: { row: number; col: number } | null = null;

  // 1. Lifecycle status indicator if running and waiting for model
  if (
    state.isRunning &&
    state.lifecycleStatus &&
    state.activeToolCards.size === 0 &&
    !state.currentAssistantStreaming
  ) {
    live.push([{ text: `  ◐ ${state.lifecycleStatus}`, style: "status.segment.ctx.ok" }]);
  }

  // 2. Any active (queued or running) tool cards
  for (const card of state.activeToolCards.values()) {
    live.push(...toolCardComponent.render(toToolCardProps(card), renderCtx));
  }

  // 3. Live streaming assistant delta preview
  if (state.currentAssistantStreaming) {
    const streamLines = assistantMessageComponent.render(
      {
        content: state.currentAssistantStreaming,
        streaming: true,
        hideHeader: Boolean(state.streamHeaderCommitted),
      },
      renderCtx,
    );

    const termRows = renderCtx.rows ?? 24;
    let chromeHeight = 2; // status line + separator
    if (state.approvalPrompt) {
      chromeHeight += 8;
    } else if (state.inputModal) {
      chromeHeight += 5;
    } else if (state.selector) {
      chromeHeight += 8;
    } else {
      chromeHeight += 4; // composer
    }
    for (const card of state.activeToolCards.values()) {
      chromeHeight += card.status === "running" ? 4 : 2;
    }

    const maxPreviewLines = Math.max(3, termRows - chromeHeight - 1);
    if (streamLines.length > maxPreviewLines) {
      live.push(...streamLines.slice(-maxPreviewLines));
    } else {
      live.push(...streamLines);
    }
  }

  // 4. Approval card if currently prompting user
  if (state.approvalPrompt) {
    live.push(
      ...approvalCardComponent.render(
        {
          tool: state.approvalPrompt.name,
          args: state.approvalPrompt.args,
          risk: state.approvalPrompt.risk,
          cwd: state.workspaceRoot,
        },
        renderCtx,
      ),
    );
  } else if (!state.isRunning) {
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
      // 5. Composer prompt when awaiting user input
      const composerStartRow = live.length;
      live.push(...composerComponent.render(state.composer, renderCtx));
      const pos = getComposerCursorPosition(state.composer, renderCtx);
      if (pos) {
        frameCursor = { row: composerStartRow + pos.row, col: pos.col };
      }
    }
  }

  // 6. Visual separator line between composer/content and status line
  live.push([{ text: "", style: "text" }]);

  // 7. Status line at bottom of live region
  live.push(...statusLineComponent.render(state.status, renderCtx));

  return {
    committed: state.committedLines,
    live,
    cursor: frameCursor,
  };
}
