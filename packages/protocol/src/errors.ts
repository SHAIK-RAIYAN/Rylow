import { z } from "zod";

export const ERROR_CLASSES = [
  "provider",
  "context",
  "tool",
  "policy",
  "sandbox",
  "auth",
  "agent",
  "budget",
  "config",
  "usage",
  "store",
  "integration",
  "privacy",
  "internal",
] as const;

export const errorClassSchema = z.enum(ERROR_CLASSES);
export type ErrorClass = z.infer<typeof errorClassSchema>;

export const errorAudienceSchema = z.enum(["model", "user", "both"]);
export type ErrorAudience = z.infer<typeof errorAudienceSchema>;

export const errorCauseSchema = z.object({
  code: z.string().optional(),
  message: z.string(),
  status: z.number().optional(),
  provider: z.string().optional(),
  /** Seconds the provider asked to wait before retrying (Retry-After), when it said. */
  retryAfterSec: z.number().optional(),
});
export type ErrorCause = z.infer<typeof errorCauseSchema>;

export const rylowErrorDataSchema = z.object({
  code: z.string().min(1),
  class: errorClassSchema,
  retryable: z.boolean(),
  userMessage: z.string().min(1),
  detail: z.string().optional(),
  hint: z.string().optional(),
  cause: errorCauseSchema.optional(),
  audience: errorAudienceSchema,
  eventId: z.string().optional(),
});
export type RylowErrorData = z.infer<typeof rylowErrorDataSchema>;

/**
 * Standard Rylow error codes from product/ERROR_TAXONOMY.md
 */
export const ErrorCode = {
  // Provider
  PROVIDER_RETRYABLE: "PROVIDER_RETRYABLE",
  PROVIDER_RETRYABLE_MID_STREAM: "PROVIDER_RETRYABLE/mid_stream",
  PROVIDER_AUTH: "PROVIDER_AUTH",
  PROVIDER_AUTH_MISSING: "PROVIDER_AUTH_MISSING",
  PROVIDER_REQUEST: "PROVIDER_REQUEST",
  PROVIDER_REQUEST_PARAM: "PROVIDER_REQUEST/param",
  PROVIDER_QUOTA: "PROVIDER_QUOTA",
  PROVIDER_MODEL_NOT_FOUND: "PROVIDER_MODEL_NOT_FOUND",
  PROVIDER_REFUSAL: "PROVIDER_REFUSAL",
  PROVIDER_POLICY_UNACKNOWLEDGED: "PROVIDER_POLICY_UNACKNOWLEDGED",
  PROVIDER_STREAM_PARSE: "PROVIDER_STREAM_PARSE",
  PROVIDER_STREAM_TRUNCATED: "PROVIDER_STREAM_TRUNCATED",
  PROVIDER_STREAM_IDLE: "PROVIDER_STREAM_IDLE",
  PROVIDER_RESPONSE_TOO_LARGE: "PROVIDER_RESPONSE_TOO_LARGE",

  // Context
  CONTEXT_OVERFLOW: "CONTEXT_OVERFLOW",
  CONTEXT_FIXED_OVERFLOW: "CONTEXT_FIXED_OVERFLOW",
  CONTEXT_SUMMARY_INVALID: "CONTEXT_SUMMARY_INVALID",

  // Tool
  TOOL_UNKNOWN: "TOOL_UNKNOWN",
  TOOL_INVALID_INPUT: "TOOL_INVALID_INPUT",
  PATH_OUTSIDE_WORKSPACE: "PATH_OUTSIDE_WORKSPACE",
  PATH_PROTECTED: "PATH_PROTECTED",
  NOT_FOUND: "NOT_FOUND",
  ALREADY_EXISTS: "ALREADY_EXISTS",
  IS_DIRECTORY: "IS_DIRECTORY",
  NOT_A_DIRECTORY: "NOT_A_DIRECTORY",
  BINARY_FILE: "BINARY_FILE",
  TOO_LARGE: "TOO_LARGE",
  STALE_READ: "STALE_READ",
  NOT_READ: "NOT_READ",
  EDIT_NO_MATCH: "EDIT_NO_MATCH",
  EDIT_AMBIGUOUS: "EDIT_AMBIGUOUS",
  PATCH_PARSE: "PATCH_PARSE",
  PATCH_CONFLICT: "PATCH_CONFLICT",
  TIMEOUT: "TIMEOUT",
  EXIT_NONZERO: "EXIT_NONZERO",
  NETWORK_DISABLED: "NETWORK_DISABLED",
  INTERRUPTED: "INTERRUPTED",
  TOOL_INTERRUPTED: "TOOL_INTERRUPTED",
  CANCELLED: "CANCELLED",
  UNAVAILABLE: "UNAVAILABLE",

  // Policy
  POLICY_DENIED: "POLICY_DENIED",
  POLICY_DENIED_BY_USER: "POLICY_DENIED_BY_USER",
  POLICY_SECRET_IN_URL: "POLICY_SECRET_IN_URL",
  POLICY_SCOPE_VIOLATION: "POLICY_SCOPE_VIOLATION",
  POLICY_UNTRUSTED_WORKSPACE: "POLICY_UNTRUSTED_WORKSPACE",
  REDACTION_MARKER_IN_WRITE: "REDACTION_MARKER_IN_WRITE",
  LOCKED: "LOCKED",

  // Sandbox
  SANDBOX_UNAVAILABLE: "SANDBOX_UNAVAILABLE",
  SANDBOX_START_FAILED: "SANDBOX_START_FAILED",
  SANDBOX_BLOCKED: "SANDBOX_BLOCKED",

  // Auth
  AUTH_KEYCHAIN_DENIED: "AUTH_KEYCHAIN_DENIED",
  AUTH_KEYCHAIN_UNAVAILABLE: "AUTH_KEYCHAIN_UNAVAILABLE",
  AUTH_FILE_PERMISSIONS: "AUTH_FILE_PERMISSIONS",
  AUTH_KEY_INVALID: "AUTH_KEY_INVALID",
  AUTH_OAUTH_STATE_MISMATCH: "AUTH_OAUTH_STATE_MISMATCH",
  AUTH_OAUTH_TIMEOUT: "AUTH_OAUTH_TIMEOUT",
  AUTH_REFRESH_FAILED: "AUTH_REFRESH_FAILED",
  AUTH_NOT_PERMITTED: "AUTH_NOT_PERMITTED",

  // Agent & Orchestration
  AGENT_DEPTH_EXCEEDED: "AGENT_DEPTH_EXCEEDED",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  AGENT_SCOPE_CONFLICT: "AGENT_SCOPE_CONFLICT",
  AGENT_TIMEOUT: "AGENT_TIMEOUT",
  AGENT_RESULT_INVALID: "AGENT_RESULT_INVALID",
  ORCHESTRATOR_NO_RUNNER: "ORCHESTRATOR_NO_RUNNER",
  REVIEW_NO_REVIEWER: "REVIEW_NO_REVIEWER",
  WORKTREE_FAILED: "WORKTREE_FAILED",
  BLOCKED_LOOP: "BLOCKED_LOOP",
  BLOCKED_CHECKS: "BLOCKED_CHECKS",

  // Budget
  BUDGET_COST_EXCEEDED: "BUDGET_COST_EXCEEDED",
  BUDGET_SESSION_COST_EXCEEDED: "BUDGET_SESSION_COST_EXCEEDED",
  BUDGET_DAILY_COST_EXCEEDED: "BUDGET_DAILY_COST_EXCEEDED",
  BUDGET_TURNS_EXCEEDED: "BUDGET_TURNS_EXCEEDED",
  BUDGET_TOKENS_EXCEEDED: "BUDGET_TOKENS_EXCEEDED",
  BUDGET_WALLCLOCK_EXCEEDED: "BUDGET_WALLCLOCK_EXCEEDED",
  BUDGET_HOSTED_DISABLED: "BUDGET_HOSTED_DISABLED",

  // Config & Usage
  CONFIG_INVALID: "CONFIG_INVALID",
  SETTINGS_MANAGED_INVALID: "SETTINGS_MANAGED_INVALID",
  CONFIG_LOCKED: "CONFIG_LOCKED",
  CONFIG_VERSION_UNSUPPORTED: "CONFIG_VERSION_UNSUPPORTED",
  CONFIG_MIGRATION_FAILED: "CONFIG_MIGRATION_FAILED",
  CONFIG_THEME_INVALID: "CONFIG_THEME_INVALID",
  HOOK_FAILED: "HOOK_FAILED",
  USAGE_UNKNOWN_FLAG: "USAGE_UNKNOWN_FLAG",
  USAGE_UNKNOWN_MODEL: "USAGE_UNKNOWN_MODEL",
  MODEL_UNRESOLVED: "MODEL_UNRESOLVED",
  USAGE_EFFORT_UNSUPPORTED: "USAGE_EFFORT_UNSUPPORTED",
  USAGE_NO_TTY: "USAGE_NO_TTY",

  // Store
  STORE_WRITE: "STORE_WRITE",
  STORE_CORRUPT_LINE: "STORE_CORRUPT_LINE",
  INDEX_CORRUPT: "INDEX_CORRUPT",
  SESSION_LOCKED: "SESSION_LOCKED",
  CHECKPOINT_FAILED: "CHECKPOINT_FAILED",

  // Integrations
  MCP_START_FAILED: "MCP_START_FAILED",
  MCP_TIMEOUT: "MCP_TIMEOUT",
  MCP_INPUT_REQUIRED: "MCP_INPUT_REQUIRED",
  MCP_TOOL_CHANGED: "MCP_TOOL_CHANGED",
  MCP_AUTH_REQUIRED: "MCP_AUTH_REQUIRED",
  LSP_START_FAILED: "LSP_START_FAILED",
  LSP_TIMEOUT: "LSP_TIMEOUT",
  ACP_PROTOCOL: "ACP_PROTOCOL",
  SKILL_INVALID: "SKILL_INVALID",
  SKILL_UNTRUSTED: "SKILL_UNTRUSTED",
  WEB_FETCH_BLOCKED: "WEB_FETCH_BLOCKED",
  WEB_SEARCH_UNCONFIGURED: "WEB_SEARCH_UNCONFIGURED",

  // Privacy
  PRIVACY_PROVIDER_BLOCKED: "PRIVACY_PROVIDER_BLOCKED",

  // Internal
  INTERNAL: "INTERNAL",
  INTERNAL_ASSERTION: "INTERNAL_ASSERTION",
  INTERNAL_UNHANDLED: "INTERNAL_UNHANDLED",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Standard typed error used throughout Rylow
 */
export class RylowError extends Error {
  readonly code: string;
  readonly class: ErrorClass;
  readonly retryable: boolean;
  readonly userMessage: string;
  readonly detail?: string | undefined;
  readonly hint?: string | undefined;
  readonly cause?: ErrorCause | undefined;
  readonly audience: ErrorAudience;
  readonly eventId?: string | undefined;
  /**
   * Seconds the provider asked us to wait before retrying (retry-after-ms,
   * Retry-After, or a Gemini RetryInfo.retryDelay). A runtime hint for the
   * retry backoff only; it is not part of the serialized error.
   */
  retryAfter?: number | undefined;

  constructor(data: RylowErrorData) {
    super(data.userMessage);
    this.name = "RylowError";
    this.code = data.code;
    this.class = data.class;
    this.retryable = data.retryable;
    this.userMessage = data.userMessage;
    this.detail = data.detail;
    this.hint = data.hint;
    this.cause = data.cause;
    this.audience = data.audience;
    this.eventId = data.eventId;
  }

  toJSON(): RylowErrorData {
    return {
      code: this.code,
      class: this.class,
      retryable: this.retryable,
      userMessage: this.userMessage,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.cause ? { cause: this.cause } : {}),
      audience: this.audience,
      ...(this.eventId ? { eventId: this.eventId } : {}),
    };
  }
}

export function createRylowError(data: {
  code: string;
  class: ErrorClass;
  userMessage: string;
  retryable?: boolean | undefined;
  audience?: ErrorAudience | undefined;
  detail?: string | undefined;
  hint?: string | undefined;
  cause?: ErrorCause | undefined;
  eventId?: string | undefined;
}): RylowError {
  return new RylowError({
    code: data.code,
    class: data.class,
    userMessage: data.userMessage,
    retryable: data.retryable ?? false,
    audience: data.audience ?? "user",
    detail: data.detail,
    hint: data.hint,
    cause: data.cause,
    eventId: data.eventId,
  });
}

/**
 * Type guard for RylowError or objects conforming to the RylowError shape.
 */
export function isRylowError(err: unknown): err is RylowError {
  return (
    err instanceof RylowError ||
    Boolean(
      err && typeof err === "object" && "code" in err && "class" in err && "userMessage" in err,
    )
  );
}
