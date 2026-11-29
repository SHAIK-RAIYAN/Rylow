import type { ModelClient } from "@rylow/ai";
import type { CheckpointManager, Orchestrator, SessionStore, ToolRegistry } from "@rylow/core";
import type { ApprovalMode, RiskLevel } from "@rylow/protocol";
import type {
  AutocompleteState,
  ComposerState,
  InputModalState,
  Line,
  SelectorItem,
  SelectorState,
  StatusLineProps,
} from "@rylow/tui";

export interface CliStreamWriter {
  write: (chunk: string) => unknown;
  columns?: number | undefined;
  rows?: number | undefined;
}

export interface InteractiveAppOptions {
  workspaceRoot?: string | undefined;
  session?: SessionStore | undefined;
  model?: string | undefined;
  mode?: ApprovalMode | undefined;
  effort?: string | undefined;
  apiKey?: string | undefined;
  prompt?: string | undefined;
  theme?: string | undefined;
  plain?: boolean | undefined;
  ascii?: boolean | undefined;
  noColor?: boolean | undefined;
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
  checkpointManager?: CheckpointManager | undefined;
  orchestrator?: Orchestrator | undefined;
  isTrusted?: boolean | undefined;
  checks?:
    | {
        verifyOnFinish?: boolean | undefined;
        verifyAfterEdit?: boolean | undefined;
        verifyKinds?: string[] | undefined;
        maxFixAttempts?: number | undefined;
      }
    | undefined;
  onApprovalRequest?:
    | ((
        promptData: import("@rylow/core").ToolApprovalPrompt,
      ) => Promise<import("@rylow/core").ToolApprovalResponse>)
    | undefined;
}

export interface ActiveToolCard {
  callId: string;
  name: string;
  actionDescription?: string | undefined;
  args: Record<string, unknown>;
  risk: RiskLevel;
  status: "queued" | "running" | "awaiting-approval" | "succeeded" | "failed" | "cancelled";
  outputPreview?: string | undefined;
  durationMs?: number | undefined;
  summary?: string | undefined;
  error?: string | undefined;
  startTime?: number | undefined;
}

export interface PendingApproval {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  risk: RiskLevel;
  resolve: (resp: {
    decision: "approve_once" | "approve_session" | "approve_always" | "deny" | "edit";
    reason?: string | undefined;
  }) => void;
}

export interface InteractiveState {
  workspaceRoot: string;
  sessionId: string;
  session: SessionStore;
  model: string;
  mode: ApprovalMode;
  isRunning: boolean;
  queuedPrompts: string[];
  shouldQuit: boolean;
  committedLines: Line[];
  activeToolCards: Map<string, ActiveToolCard>;
  currentAssistantStreaming: string;
  streamHeaderCommitted?: boolean | undefined;
  composer: ComposerState;
  approvalPrompt: PendingApproval | null;
  status: StatusLineProps;
  lifecycleStatus?: string | undefined;
  costUsd: number;
  totalTokens: number;
  theme?: string | undefined;
  rylowHome?: string | undefined;
  orchestrator?: Orchestrator | undefined;
  refreshSystemPrompt?:
    | ((overrides?: {
        mode?: ApprovalMode | undefined;
        model?: string | undefined;
      }) => Promise<string>)
    | undefined;
  setTheme?: ((themeName: string) => boolean) | undefined;
  selector?: SelectorState<unknown> | null | undefined;
  autocomplete?: AutocompleteState | null | undefined;
  inputModal?: InputModalState | null | undefined;
  app?: unknown | undefined;
  openSelector?:
    | (<T = string>(title: string, items: SelectorItem<T>[]) => Promise<SelectorItem<T> | null>)
    | undefined;
  openTextInput?:
    | ((
        title: string,
        options?: { placeholder?: string; masked?: boolean },
      ) => Promise<string | null>)
    | undefined;
}
