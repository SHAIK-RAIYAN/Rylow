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
  json?: boolean | undefined;
  streamDeltas?: boolean | undefined;
  yes?: boolean | undefined;
  maxTurns?: number | undefined;
  maxCostUsd?: number | undefined;
  /** Aborts the run from outside (tests, hosts); the run ends as cancelled, exit 130. */
  signal?: AbortSignal | undefined;
  /** Turn SIGINT/SIGTERM into a clean cancel (exit 130). The CLI entry sets this. */
  handleSignals?: boolean | undefined;
  /** Wall-clock limit in seconds; the run stops with exit 5. Background runs default to agents.backgroundTimeoutSec. */
  timeoutSec?: number | undefined;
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
