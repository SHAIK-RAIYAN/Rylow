import { defaultRegistry, type ProviderDef } from "@rylow/ai";
import { CheckpointManager, SessionStore } from "@rylow/core";
import type { ApprovalMode } from "@rylow/protocol";
import type { InteractiveState } from "./types.js";

export interface SlashCommandResult {
  handled: boolean;
  message?: string | undefined;
  quit?: boolean | undefined;
}

const VALID_MODES: ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];

/**
 * Dispatches interactive slash commands like /help, /model, /mode, /undo, /quit, etc.
 */
export async function executeSlashCommand(
  rawInput: string,
  state: InteractiveState,
  checkpointManager?: CheckpointManager | undefined,
): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim();
  const parts = trimmed.split(/\s+/);
  const command = parts[0]?.toLowerCase();
  const args = parts.slice(1);

  switch (command) {
    case "/help": {
      const helpText = [
        "Rylow Interactive Commands & Keybindings:",
        "",
        "Commands:",
        "  /help                Show available commands and keybindings",
        "  /model [id]          Show or switch the active LLM model",
        "  /platform, /provider List configured AI providers and endpoints",
        "  /mode [mode]         Show or switch approval mode (plan | ask | auto-edit | auto | yolo)",
        "  /undo                Restore workspace files to previous checkpoint",
        "  /sessions            Show current and recent session info",
        "  /new                 Start a fresh session",
        "  /quit, /exit         Exit Rylow",
        "",
        "Keybindings:",
        "  Enter                Submit message / Execute tool",
        "  Ctrl+C               Cancel active turn or clear input (press twice to exit)",
        "  Up / Down            Navigate input history",
        "  Left / Right         Move cursor in composer",
      ].join("\n");

      return { handled: true, message: helpText };
    }

    case "/model": {
      const modelArg = args[0];
      if (modelArg) {
        state.model = modelArg;
        state.status.model = modelArg;
        return { handled: true, message: `Active model switched to: ${modelArg}` };
      }
      return { handled: true, message: `Current model: ${state.model}` };
    }

    case "/platform":
    case "/provider": {
      const providers = defaultRegistry.list();
      const provList = providers
        .map((p: ProviderDef) => `  - ${p.id} (${p.family}, ${p.baseUrl})`)
        .join("\n");
      return {
        handled: true,
        message: `Configured providers:\n${provList || "  (none)"}`,
      };
    }

    case "/mode": {
      const modeArg = args[0] as ApprovalMode | undefined;
      if (modeArg) {
        if (VALID_MODES.includes(modeArg)) {
          state.mode = modeArg;
          state.status.mode = modeArg;
          return { handled: true, message: `Approval mode updated to: ${modeArg}` };
        }
        return {
          handled: true,
          message: `Invalid mode '${modeArg}'. Valid modes: ${VALID_MODES.join(", ")}`,
        };
      }
      return { handled: true, message: `Current approval mode: ${state.mode}` };
    }

    case "/undo": {
      const cm =
        checkpointManager ??
        new CheckpointManager({
          workspaceRoot: state.workspaceRoot,
        });

      try {
        const records = await cm.listCheckpoints();
        if (records.length === 0) {
          return { handled: true, message: "No checkpoints available to undo." };
        }

        const lastRecord = records[records.length - 1];
        if (!lastRecord) {
          return { handled: true, message: "No checkpoint found." };
        }

        const result = await cm.restoreCheckpoint(lastRecord.id);
        const restoredCount = result.restoredFiles.length + result.removedFiles.length;
        return {
          handled: true,
          message: `Restored workspace to checkpoint ${lastRecord.id} (${lastRecord.description || lastRecord.reason}). ${restoredCount} file(s) restored.`,
        };
      } catch (err) {
        return {
          handled: true,
          message: `Failed to restore checkpoint: ${(err as Error).message}`,
        };
      }
    }

    case "/sessions": {
      return {
        handled: true,
        message: `Current Session: ${state.sessionId}\nWorkspace: ${state.workspaceRoot}\nTurns: ${state.status.subagents ?? 0}`,
      };
    }

    case "/new": {
      const newSession = await SessionStore.create({
        projectRoot: state.workspaceRoot,
        model: state.model,
        mode: state.mode,
      });

      state.session = newSession;
      state.sessionId = newSession.getState().meta.id;
      state.committedLines = [];
      state.activeToolCards.clear();
      state.currentAssistantStreaming = "";
      state.costUsd = 0;
      state.totalTokens = 0;
      state.status.costUsd = 0;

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

    default: {
      return {
        handled: false,
        message: `Unknown slash command '${command}'. Type /help for available commands.`,
      };
    }
  }
}
