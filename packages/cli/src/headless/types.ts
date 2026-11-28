import type { ModelClient } from "@rylow/ai";
import type { CheckpointManager, SessionStore, ToolRegistry } from "@rylow/core";
import type { ApprovalMode } from "@rylow/protocol";
import type { CliStreamWriter } from "../interactive/types.js";

export type { CliStreamWriter };

export interface HeadlessRunOptions {
  prompt: string;
  workspaceRoot?: string | undefined;
  model?: string | undefined;
  mode?: ApprovalMode | undefined;
  effort?: string | undefined;
  apiKey?: string | undefined;
  json?: boolean | undefined;
  streamDeltas?: boolean | undefined;
  yes?: boolean | undefined;
  maxTurns?: number | undefined;
  maxCostUsd?: number | undefined;
  offline?: boolean | undefined;
  io?:
    | {
        stdin?: NodeJS.ReadableStream | undefined;
        stdout?: NodeJS.WritableStream | CliStreamWriter | undefined;
        stderr?: NodeJS.WritableStream | CliStreamWriter | undefined;
        env?: NodeJS.ProcessEnv | undefined;
      }
    | undefined;
  modelClient?: ModelClient | undefined;
  toolRegistry?: ToolRegistry | undefined;
  sessionStore?: SessionStore | undefined;
  checkpointManager?: CheckpointManager | undefined;
  isBackground?: boolean | undefined;
  sessionDir?: string | undefined;
}

export type HeadlessStatus =
  | "success"
  | "error"
  | "needs_input"
  | "waiting_approval"
  | "blocked"
  | "budget_exceeded"
  | "cancelled";

export interface HeadlessRunResult {
  exitCode: number;
  status: HeadlessStatus;
  summary: string;
  turns: number;
  eventsEmitted: number;
}
