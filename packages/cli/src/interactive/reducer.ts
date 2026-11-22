import type { ContentBlock, RylowEvent } from "@rylow/protocol";
import {
  approvalCardComponent,
  assistantMessageComponent,
  autocompleteComponent,
  composerComponent,
  type Frame,
  getComposerCursorPosition,
  inputModalComponent,
  type Line,
  type RenderCtx,
  selectorComponent,
  statusLineComponent,
  type ToolCardProps,
  toolCardComponent,
  userMessageComponent,
} from "@rylow/tui";
import type { ActiveToolCard, InteractiveState } from "./types.js";

function toToolCardProps(card: ActiveToolCard): ToolCardProps {
  return {
    name: card.name,
    state: card.status,
    args: card.args,
    risk: card.risk,
    durationMs: card.durationMs,
    error: card.error,
    outputPreview: card.outputPreview ? [card.outputPreview] : undefined,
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
      break;
    }

    case "turn.completed": {
      state.isRunning = false;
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
      break;
    }

    case "assistant.message": {
      const content = event.data.content;
      const text = content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");

      if (text.trim().length > 0) {
        const lines = assistantMessageComponent.render({ content: text }, renderCtx);
        state.committedLines.push(...lines);
      }
      state.currentAssistantStreaming = "";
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
      break;
    }

    case "tool.started": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "running";
        card.startTime = Date.now();
      }
      break;
    }

    case "tool.output.delta": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.outputPreview = (card.outputPreview ?? "") + event.data.outputDelta;
      }
      break;
    }

    case "tool.completed": {
      const card = state.activeToolCards.get(event.data.callId);
      if (card) {
        card.status = "succeeded";
        card.durationMs = card.startTime ? Date.now() - card.startTime : undefined;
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

    case "usage.recorded": {
      if (event.data.costUsd !== undefined) {
        state.costUsd += event.data.costUsd;
        state.status.costUsd = state.costUsd;
      }
      if (event.data.inputTokens !== undefined || event.data.outputTokens !== undefined) {
        state.totalTokens += (event.data.inputTokens ?? 0) + (event.data.outputTokens ?? 0);
      }
      break;
    }

    case "model.switched": {
      state.model = event.data.newModel;
      state.status.model = event.data.newModel;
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
      state.committedLines.push([
        { text: `[error] ${event.data.error.userMessage}`, style: "error" },
      ]);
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

  // 1. Any active (queued or running) tool cards
  for (const card of state.activeToolCards.values()) {
    live.push(...toolCardComponent.render(toToolCardProps(card), renderCtx));
  }

  // 2. Live streaming assistant delta preview
  if (state.currentAssistantStreaming) {
    live.push(
      ...assistantMessageComponent.render(
        { content: state.currentAssistantStreaming, streaming: true },
        renderCtx,
      ),
    );
  }

  // 3. Approval card if currently prompting user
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
      frameCursor = { row: modalStartRow + 1, col: 4 + state.inputModal.cursor };
    } else if (state.selector) {
      live.push(...selectorComponent.render(state.selector, renderCtx));
    } else {
      // 3c. Autocomplete suggestions popup above composer
      if (state.autocomplete && state.autocomplete.items.length > 0) {
        live.push(...autocompleteComponent.render(state.autocomplete, renderCtx));
      }
      // 4. Composer prompt when awaiting user input
      const composerStartRow = live.length;
      live.push(...composerComponent.render(state.composer, renderCtx));
      const pos = getComposerCursorPosition(state.composer, renderCtx);
      if (pos) {
        frameCursor = { row: composerStartRow + pos.row, col: pos.col };
      }
    }
  }

  // 5. Status line at bottom of live region
  live.push(...statusLineComponent.render(state.status, renderCtx));

  return {
    committed: state.committedLines,
    live,
    cursor: frameCursor,
  };
}
