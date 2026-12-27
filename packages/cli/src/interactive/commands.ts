import type { CheckpointManager } from "@rylow/core";
import { handleContextCommand } from "./commands/context.js";
import { handleMcpCommand } from "./commands/mcp.js";
import { handleMiscCommand } from "./commands/misc.js";
import { handleModelCommand } from "./commands/model.js";
import { handleSessionCommand } from "./commands/session.js";
import {
  type CommandContext,
  type SlashCommandResult,
  YOLO_DISABLED_MESSAGE,
} from "./commands/shared.js";
import { handleSkillsCommand } from "./commands/skills.js";
import { handleVoiceCommand } from "./commands/voice.js";
import type { InteractiveState } from "./types.js";

export type { SlashCommandResult };
export { YOLO_DISABLED_MESSAGE };

type Handler = (ctx: CommandContext) => Promise<SlashCommandResult | undefined>;

/**
 * Command name to its group handler. Routing is a synchronous lookup so a
 * picker opens in the same tick as the command is dispatched.
 */
const ROUTES: Record<string, Handler> = {};
function route(handler: Handler, names: string[]): void {
  for (const n of names) ROUTES[n] = handler;
}
route(handleMiscCommand, [
  "/help",
  "/setup",
  "/tasks",
  "/todo",
  "/agents",
  "/git",
  "/review",
  "/init",
  "/status",
  "/diff",
  "/export",
  "/copy",
]);
route(handleModelCommand, [
  "/model",
  "/effort",
  "/mode",
  "/theme",
  "/connect",
  "/login",
  "/logout",
  "/platform",
  "/provider",
  "/settings",
  "/cost",
]);
route(handleSessionCommand, ["/resume", "/sessions", "/undo", "/new", "/clear", "/quit", "/exit"]);
route(handleContextCommand, ["/context", "/recall", "/compact", "/memory"]);
route(handleSkillsCommand, ["/skills"]);
route(handleMcpCommand, ["/mcp"]);
route(handleVoiceCommand, ["/voice"]);

/** Every slash command that has a handler. */
export const ROUTED_COMMANDS: readonly string[] = Object.keys(ROUTES);

/**
 * Dispatches interactive slash commands like /help, /model, /mode, /undo, /quit, etc.
 * The commands live in ./commands/*.ts, one file per group.
 */
export async function executeSlashCommand(
  rawInput: string,
  state: InteractiveState,
  checkpointManager?: CheckpointManager | undefined,
): Promise<SlashCommandResult> {
  const modelBefore = state.model;
  const modeBefore = state.mode;
  const res = await dispatch(rawInput, state, checkpointManager);
  // Any command that changed the model or mode (including /provider, /settings and
  // /resume) leaves the system prompt describing the old one: rebuild it once.
  if ((state.model !== modelBefore || state.mode !== modeBefore) && state.refreshPrompt) {
    await state.refreshPrompt();
  }
  return res;
}

async function dispatch(
  rawInput: string,
  state: InteractiveState,
  checkpointManager: CheckpointManager | undefined,
): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim();
  const parts = trimmed.split(/\s+/);
  const command = parts[0]?.toLowerCase() ?? "";
  const args = parts.slice(1);
  const ctx: CommandContext = {
    command,
    args,
    state,
    checkpointManager,
    // A picker that hands over to another command must not get around the running-turn guard.
    rerun: async (input) =>
      state.isRunning && isBlockedWhileRunning(input)
        ? { handled: true, message: BLOCKED_WHILE_RUNNING_MESSAGE }
        : dispatch(input, state, checkpointManager),
  };
  const handler = ROUTES[command];
  if (handler) {
    const res = await handler(ctx);
    if (res) return res;
  }
  return {
    handled: false,
    message: `Unknown slash command '${command}'. Type /help for available commands.`,
  };
}

/** What the person sees when a command has to wait for the running turn. */
export const BLOCKED_WHILE_RUNNING_MESSAGE = "Finish or interrupt (Esc) the current turn first.";

/** Commands that change the session, model, files or memory: refused while a turn runs. */
const BLOCKED_WHILE_RUNNING = new Set([
  "/new",
  "/clear",
  "/resume",
  "/model",
  "/platform",
  "/provider",
  "/settings",
  "/setup",
  "/compact",
  "/undo",
  "/init",
]);

/** Read-only forms of commands that otherwise change state (/skills list, /mcp status...). */
const READ_ONLY_SUBCOMMANDS: Record<string, readonly (string | undefined)[]> = {
  "/skills": [undefined, "list"],
  "/mcp": [undefined, "list", "status", "presets", "recipes"],
  "/memory": [undefined, "list"],
};

/** True when this input must wait for the running turn to finish. */
export function isBlockedWhileRunning(rawInput: string): boolean {
  const [name = "", sub] = rawInput.trim().toLowerCase().split(/\s+/);
  if (BLOCKED_WHILE_RUNNING.has(name)) return true;
  const readOnly = READ_ONLY_SUBCOMMANDS[name];
  return readOnly !== undefined && !readOnly.includes(sub);
}
