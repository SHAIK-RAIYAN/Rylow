import { type ErrorCode, isRylowError } from "@rylow/protocol";
import type { Line } from "@rylow/tui";

export interface ActionableErrorInfo {
  title: string;
  what: string;
  why: string;
  next: string[];
}

export interface ErrorContext {
  model?: string | undefined;
  provider?: string | undefined;
  workspaceRoot?: string | undefined;
  tool?: string | undefined;
  mode?: string | undefined;
}

/**
 * Normalizes an unknown error into a structured, user-actionable explanation.
 * Strictly adheres to Prompt 6 requirements:
 * 1. What happened
 * 2. Why it may have happened
 * 3. What the user can do next
 */
export function classifyInteractiveError(
  err: unknown,
  ctx: ErrorContext = {},
): ActionableErrorInfo {
  const model = ctx.model ?? "selected model";
  const provider =
    ctx.provider ?? (ctx.model?.includes("/") ? ctx.model.split("/")[0] : "provider");
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err && "userMessage" in err
        ? String((err as { userMessage: unknown }).userMessage)
        : String(err ?? "Unknown error");
  const lowerMsg = rawMsg.toLowerCase();

  const errCode =
    err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  const errClass =
    err && typeof err === "object" && "class" in err
      ? String((err as { class: unknown }).class)
      : "";

  // 1. Missing or invalid credentials / Authentication (401, 403, PROVIDER_AUTH_MISSING)
  if (
    lowerMsg.includes("401") ||
    lowerMsg.includes("403") ||
    lowerMsg.includes("unauthorized") ||
    lowerMsg.includes("invalid api key") ||
    lowerMsg.includes("no api key for") ||
    lowerMsg.includes("provider_auth_missing") ||
    lowerMsg.includes("api key not configured") ||
    lowerMsg.includes("credential") ||
    lowerMsg.includes("authentication failed") ||
    errClass === "auth" ||
    errCode === "PROVIDER_AUTH" ||
    errCode === "PROVIDER_AUTH_MISSING" ||
    (isRylowError(err) && (err.class === "auth" || err.code === ("PROVIDER_AUTH" as ErrorCode)))
  ) {
    const envVar =
      provider === "google"
        ? "GEMINI_API_KEY"
        : provider === "anthropic"
          ? "ANTHROPIC_API_KEY"
          : provider === "openai"
            ? "OPENAI_API_KEY"
            : provider === "deepseek"
              ? "DEEPSEEK_API_KEY"
              : provider === "xai"
                ? "XAI_API_KEY"
                : provider === "mistral"
                  ? "MISTRAL_API_KEY"
                  : `${provider?.toUpperCase()}_API_KEY`;

    return {
      title: "Authentication / API Key Error",
      what: `Provider '${provider}' rejected credentials or no valid API key was found.`,
      why: `The API key for '${provider}' is missing, expired, revoked, or has insufficient account permissions.`,
      next: [
        `Run '/login ${provider}' to securely enter your API key`,
        `Or set environment variable '${envVar}' before starting Rylow`,
        `Or run '/model' to switch to a free model or local provider like Ollama`,
      ],
    };
  }

  // 2. Rate limits & Quota exhaustion (429, 402)
  if (
    lowerMsg.includes("429") ||
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("quota exceeded") ||
    lowerMsg.includes("too many requests") ||
    lowerMsg.includes("402") ||
    lowerMsg.includes("insufficient credits") ||
    lowerMsg.includes("balance") ||
    (isRylowError(err) &&
      (err.class === "budget" ||
        err.code === ("PROVIDER_RATE_LIMIT" as ErrorCode) ||
        err.code === ("PROVIDER_QUOTA" as ErrorCode)))
  ) {
    return {
      title: "Rate Limit or Quota Exceeded",
      what: `Request to provider '${provider}' was throttled (HTTP 429) or account quota was reached.`,
      why: `You have temporarily exceeded the requests-per-minute (RPM) limit or your provider account has exhausted its token/credit balance.`,
      next: [
        "Wait 30–60 seconds for provider rate-limit windows to reset",
        "Check your usage and billing tier on your provider console",
        "Run '/model' to switch to an alternative configured model or provider",
      ],
    };
  }

  // 3. Network failures & Timeouts
  if (
    lowerMsg.includes("timeout") ||
    lowerMsg.includes("etimedout") ||
    lowerMsg.includes("econnreset") ||
    lowerMsg.includes("econnrefused") ||
    lowerMsg.includes("enotfound") ||
    lowerMsg.includes("fetch failed") ||
    lowerMsg.includes("network") ||
    lowerMsg.includes("503") ||
    lowerMsg.includes("504") ||
    (isRylowError(err) &&
      (err.code === ("PROVIDER_NETWORK" as ErrorCode) ||
        err.code === ("PROVIDER_TIMEOUT" as ErrorCode)))
  ) {
    return {
      title: "Network Connection or Timeout Error",
      what: `Failed to communicate with provider endpoint '${provider}'.`,
      why: `Internet connection was interrupted, a proxy/firewall blocked traffic, or the provider service is temporarily unreachable.`,
      next: [
        "Verify your local internet connectivity and firewall/proxy rules",
        "Retry your request in a few moments",
        "Run '/provider' to check endpoint status or switch models with '/model'",
      ],
    };
  }

  // 4. Unsupported or Not Found model (404)
  if (
    lowerMsg.includes("404") ||
    lowerMsg.includes("model not found") ||
    lowerMsg.includes("does not exist") ||
    lowerMsg.includes("unsupported model") ||
    (isRylowError(err) && err.code === ("PROVIDER_MODEL_NOT_FOUND" as ErrorCode))
  ) {
    return {
      title: "Model Not Found or Unsupported",
      what: `Model '${model}' was not found or is unavailable on provider '${provider}'.`,
      why: `The model identifier may be misspelled, deprecated, or restricted on your account tier.`,
      next: [
        "Run '/model' to select a tested, active model from the interactive catalog",
        "Verify your account access privileges for this model family",
      ],
    };
  }

  // 5. Context window exceeded
  if (
    lowerMsg.includes("context length") ||
    lowerMsg.includes("context window") ||
    lowerMsg.includes("maximum context") ||
    lowerMsg.includes("too many tokens") ||
    (isRylowError(err) && err.code === ("PROVIDER_CONTEXT_LENGTH" as ErrorCode))
  ) {
    return {
      title: "Context Window Limit Reached",
      what: `Conversation history and tool outputs exceeded model '${model}' capacity.`,
      why: `The cumulative token count from file reads and agent turns reached the provider's token limit.`,
      next: [
        "Run '/compact' to compress conversation history with a structured summary",
        "Run '/new' to begin a clean session while keeping project files intact",
      ],
    };
  }

  // 6. Security policy or permission denial
  if (
    lowerMsg.includes("policy_denied") ||
    lowerMsg.includes("denied by user") ||
    lowerMsg.includes("approval rejected") ||
    lowerMsg.includes("permission denied") ||
    (isRylowError(err) && err.class === "policy")
  ) {
    return {
      title: "Action Denied by Security Policy",
      what: `Operation '${ctx.tool ?? "action"}' was denied execution.`,
      why: `Approval mode '${ctx.mode ?? "ask"}' required user approval or workspace security rules blocked this risk level.`,
      next: [
        "Review the proposed command and approve it if safe",
        "Run '/mode auto' if you wish to auto-approve safe workspace modifications",
      ],
    };
  }

  // 7. Sandbox or path jail restriction
  if (
    lowerMsg.includes("path jail") ||
    lowerMsg.includes("sandbox") ||
    lowerMsg.includes("outside workspace") ||
    (isRylowError(err) && err.class === "sandbox")
  ) {
    return {
      title: "Workspace Sandbox Boundary Violation",
      what: `An operation attempted to read or modify files outside the workspace root.`,
      why: `Rylow's path jail strictly protects files outside '${ctx.workspaceRoot ?? "the workspace"}' from modification.`,
      next: [
        "Ensure all file paths in your prompt are inside the active repository",
        "Run '/settings' to inspect current workspace configuration",
      ],
    };
  }

  // 8. Tool execution failure
  if (ctx.tool || lowerMsg.includes("tool failed") || lowerMsg.includes("tool execution error")) {
    return {
      title: `Tool Execution Failure: ${ctx.tool ?? "tool"}`,
      what: `Tool '${ctx.tool ?? "tool"}' encountered an execution error.`,
      why:
        rawMsg || "The tool command exited with a non-zero code or failed to find the target file.",
      next: [
        "Check file paths and syntax in the workspace",
        "Run '/undo' if you wish to revert changes made prior to the failure",
      ],
    };
  }

  // 9. Generic / Unexpected internal error
  return {
    title: "Unexpected Error",
    what: rawMsg || "An unexpected error interrupted agent execution.",
    why: "The internal runtime encountered an unhandled condition or aborted operation.",
    next: [
      "Retry your instruction or rephrase your prompt",
      "Run '/resume' to restore session state if interrupted",
      "Run with RYLOW_DEBUG=1 to inspect detailed diagnostic logs",
    ],
  };
}

/**
 * Renders an actionable error as structured terminal lines with a clean bordered box.
 */
export function formatActionableError(err: unknown, ctx: ErrorContext = {}): Line[] {
  const info = classifyInteractiveError(err, ctx);
  const lines: Line[] = [];

  // Top border with title
  lines.push([
    { text: "╭─ [", style: "border" },
    { text: info.title, style: "error" },
    { text: "] ─────────────────────────────────────────────────────────", style: "border" },
  ]);

  // What happened
  lines.push([
    { text: "│ ", style: "border" },
    { text: "What happened: ", style: "text.bold" },
    { text: info.what, style: "text" },
  ]);

  // Why it happened
  lines.push([
    { text: "│ ", style: "border" },
    { text: "Why it happened: ", style: "text.subtle" },
    { text: info.why, style: "text.muted" },
  ]);

  // What to do next
  lines.push([
    { text: "│ ", style: "border" },
    { text: "What to do next:", style: "text.bold" },
  ]);

  for (const step of info.next) {
    lines.push([
      { text: "│   • ", style: "accent" },
      { text: step, style: "text" },
    ]);
  }

  // Bottom border
  lines.push([
    { text: "╰──────────────────────────────────────────────────────────", style: "border" },
  ]);

  return lines;
}
