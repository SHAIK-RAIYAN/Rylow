import { redactSecrets } from "@rylow/core";
import { type ErrorCode, isRylowError } from "@rylow/protocol";
import type { Line } from "@rylow/tui";

export interface ActionableErrorInfo {
  /** Short category name (used by /debug and tests; not drawn on screen). */
  title: string;
  /** The real message, redacted and on one line. */
  message: string;
  /** What happened, in plain words. */
  what: string;
  why: string;
  /** Next steps, best first; only the first is shown on screen. */
  next: string[];
  /** The provider's or classifier's own hint, when it gave one. */
  hint?: string | undefined;
}

export interface ErrorContext {
  model?: string | undefined;
  provider?: string | undefined;
  workspaceRoot?: string | undefined;
  tool?: string | undefined;
  mode?: string | undefined;
  /** Draw glyphs with ASCII characters (`x`, `L`, `!`). */
  ascii?: boolean | undefined;
}

const PROVIDER_ENV: Record<string, string> = {
  google: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  mistral: "MISTRAL_API_KEY",
};

type Category =
  | "auth"
  | "rate"
  | "network"
  | "model"
  | "context"
  | "policy"
  | "sandbox"
  | "budget"
  | "tool"
  | "generic";

/** Maximum characters of the real message shown (the renderer clips to the width anyway). */
const MESSAGE_CHARS = 300;

function oneLine(text: string, max = MESSAGE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The message a person should read, redacted, on one line. */
function messageOf(err: unknown): string {
  let raw: string;
  if (isRylowError(err)) raw = err.userMessage || err.message;
  else if (err instanceof Error) raw = err.message;
  else if (typeof err === "object" && err && "userMessage" in err)
    raw = String((err as { userMessage: unknown }).userMessage);
  else raw = String(err ?? "");
  return oneLine(redactSecrets(raw));
}

function hintOf(err: unknown): string | undefined {
  if (typeof err === "object" && err && "hint" in err) {
    const hint = (err as { hint?: unknown }).hint;
    if (typeof hint === "string" && hint.trim()) return oneLine(redactSecrets(hint));
  }
  return undefined;
}

/** Category from structured data (error code, then class); undefined when it says nothing. */
function categoryFromStructure(err: unknown): Category | undefined {
  if (typeof err !== "object" || !err) return undefined;
  const code = String((err as { code?: unknown }).code ?? "");
  const cls = String((err as { class?: unknown }).class ?? "");
  if (/^PROVIDER_AUTH/.test(code) || cls === "auth") return "auth";
  if (code === ("PROVIDER_RATE_LIMIT" as ErrorCode) || /^PROVIDER_QUOTA/.test(code)) return "rate";
  if (/^BUDGET_/.test(code) || cls === "budget") return "budget";
  if (/^PROVIDER_(NETWORK|TIMEOUT|RETRYABLE|STREAM_IDLE|STREAM_TRUNCATED)/.test(code)) {
    return "network";
  }
  if (code === "PROVIDER_MODEL_NOT_FOUND") return "model";
  if (/^CONTEXT_/.test(code) || cls === "context") return "context";
  if (cls === "policy") return "policy";
  if (cls === "sandbox") return "sandbox";
  if (cls === "tool") return "tool";
  return undefined;
}

/** Last resort: anchored patterns on the message (status codes as whole numbers). */
function categoryFromMessage(msg: string): Category | undefined {
  const m = msg.toLowerCase();
  if (/\b(401|403)\b|unauthori[sz]ed|invalid api key|api key (is )?not configured/.test(m)) {
    return "auth";
  }
  if (
    /\b(429|402)\b|rate limit|quota exceeded|too many requests|insufficient (credits|quota)/.test(m)
  ) {
    return "rate";
  }
  if (
    /\b(etimedout|econnreset|econnrefused|enotfound|eai_again)\b|fetch failed|network error|timed out|\b(502|503|504)\b/.test(
      m,
    )
  ) {
    return "network";
  }
  if (/\bmodel\b.*\b(not found|does not exist|unsupported)\b|\b404\b.*\bmodel\b/.test(m)) {
    return "model";
  }
  if (/context (length|window)|maximum context|too many tokens/.test(m)) return "context";
  if (/\bpolicy_denied\b|denied by user|approval rejected/.test(m)) return "policy";
  if (/path jail|outside (the )?workspace/.test(m)) return "sandbox";
  return undefined;
}

/**
 * Normalizes an unknown error into the real (redacted) message plus the one
 * next step that helps. Classification reads the structured error code and
 * class first; message patterns are only a fallback.
 */
export function classifyInteractiveError(
  err: unknown,
  ctx: ErrorContext = {},
): ActionableErrorInfo {
  const model = ctx.model ?? "the selected model";
  const provider =
    ctx.provider ?? (ctx.model?.includes("/") ? ctx.model.split("/")[0] : undefined) ?? "provider";
  const message = messageOf(err);
  const hint = hintOf(err);
  const category: Category =
    categoryFromStructure(err) ?? categoryFromMessage(message) ?? (ctx.tool ? "tool" : "generic");
  const base = { message, hint };

  switch (category) {
    case "auth": {
      const envVar = PROVIDER_ENV[provider] ?? `${provider.toUpperCase()}_API_KEY`;
      return {
        ...base,
        title: "Authentication error",
        what: `Provider '${provider}' rejected the credentials or no valid API key was found.`,
        why: `The API key for '${provider}' is missing, expired or revoked.`,
        next: [
          `Run /login ${provider} to enter a key`,
          `Or set ${envVar} before starting Rylow`,
          "Or run /model to switch to another provider",
        ],
      };
    }
    case "rate":
      return {
        ...base,
        title: "Rate limit or quota",
        what: `Provider '${provider}' throttled the request or the account quota is used up.`,
        why: "Too many requests in a short time, or the account has no credit left.",
        next: [
          "Wait a minute and retry, or check your usage on the provider's console",
          "Or run /model to switch model",
        ],
      };
    case "network":
      return {
        ...base,
        title: "Connection problem",
        what: `Could not reach '${provider}'.`,
        why: "The connection dropped, a proxy blocked it, or the service is down.",
        next: [
          `Check your connection, then retry (rylow provider test ${provider} checks the endpoint)`,
          "Or run /model to switch model",
        ],
      };
    case "model":
      return {
        ...base,
        title: "Model not found",
        what: `Model '${model}' is not available on '${provider}'.`,
        why: "The id may be misspelled, retired, or not open to your account.",
        next: ["Run /model to pick an available model"],
      };
    case "context":
      return {
        ...base,
        title: "Context full",
        what: `The conversation no longer fits in the context window of ${model}.`,
        why: "File reads and tool output filled the window.",
        next: ["Run /compact to summarize older turns, or /new to start clean"],
      };
    case "policy":
      return {
        ...base,
        title: "Action denied",
        what: `'${ctx.tool ?? "The action"}' was not allowed to run.`,
        why: `Approval mode '${ctx.mode ?? "ask"}' needs your approval for this action.`,
        next: [
          "Approve it when asked, or press Shift+Tab to change the approval mode",
          "Or rephrase the request",
        ],
      };
    case "sandbox":
      return {
        ...base,
        title: "Outside the workspace",
        what: "An action tried to reach files outside the workspace.",
        why: `Rylow only edits inside '${ctx.workspaceRoot ?? "the workspace"}'.`,
        next: ["Use paths inside this folder, or start Rylow from the folder you need"],
      };
    case "budget":
      return {
        ...base,
        title: "Budget reached",
        what: "The run stopped at its budget limit.",
        why: "The cost or turn limit in your settings was reached.",
        next: ["Raise budget.maxCostUsd or budget.maxTurns in /settings, then continue"],
      };
    case "tool":
      return {
        ...base,
        title: `Tool failed${ctx.tool ? `: ${ctx.tool}` : ""}`,
        what: `Tool '${ctx.tool ?? "tool"}' failed.`,
        why: message,
        next: ["Check the path or command in the message, or /undo to revert earlier edits"],
      };
    default:
      return {
        ...base,
        title: "Error",
        what: message || "The run stopped on an error.",
        why: "Rylow hit a condition it could not handle.",
        next: ["Retry, or restart with RYLOW_DEBUG=1 and read ~/.rylow/debug.log"],
      };
  }
}

/** Glyphs for the status vocabulary, with ASCII fallbacks. */
export function statusGlyphs(ascii: boolean): {
  fail: string;
  warn: string;
  result: string;
  ok: string;
} {
  return ascii
    ? { fail: "x", warn: "!", result: "L", ok: "+" }
    : { fail: "✗", warn: "⚠", result: "⎿", ok: "✓" };
}

/**
 * Error as two lines: `✗ <real message>` and `  ⎿ <next step>`. The message is
 * the real one (redacted); the canned text is only a fallback when it is empty.
 */
export function formatActionableError(err: unknown, ctx: ErrorContext = {}): Line[] {
  return formatClassified(classifyInteractiveError(err, ctx), ctx);
}

/** Same as formatActionableError for an error already classified. */
export function formatClassified(info: ActionableErrorInfo, ctx: ErrorContext = {}): Line[] {
  const g = statusGlyphs(Boolean(ctx.ascii));
  const shown = info.message || info.what;
  const step = info.hint && !info.next.includes(info.hint) ? info.hint : info.next[0];
  const lines: Line[] = [
    [
      { text: `${g.fail} `, style: "error" },
      { text: shown, style: "text" },
    ],
  ];
  if (step) {
    lines.push([
      { text: `  ${g.result} `, style: "text.subtle" },
      { text: step, style: "text.muted" },
    ]);
  }
  return lines;
}

/** A warning or info notice: one line, never a box. */
export function formatNotice(
  text: string,
  kind: "warning" | "info" = "warning",
  ascii = false,
): Line[] {
  const g = statusGlyphs(ascii);
  const flat = oneLine(redactSecrets(text));
  return kind === "warning"
    ? [
        [
          { text: `${g.warn} `, style: "status.segment.ctx.warn" },
          { text: flat, style: "status.segment.ctx.warn" },
        ],
      ]
    : [[{ text: `  ${flat}`, style: "text.subtle" }]];
}

/** Why a run stopped (budget, repeated denials, loop guard, failed checks): one line plus a next step. */
export function formatStopReason(
  status: "budget_exceeded" | "policy_denied" | "blocked_loop" | "blocked_checks" | "needs_input",
  finalAnswer: string | undefined,
  ctx: ErrorContext = {},
): Line[] {
  const g = statusGlyphs(Boolean(ctx.ascii));
  const answer = oneLine(redactSecrets(finalAnswer ?? ""));
  const [text, next] = (
    {
      budget_exceeded: [
        answer || "Stopped: the budget limit was reached.",
        "Raise budget.maxCostUsd in /settings, then say continue",
      ],
      policy_denied: [
        (answer || "Stopped after repeated denials.").replace(/^POLICY_DENIED:\s*/, ""),
        "Press Shift+Tab to change the approval mode, or rephrase the request",
      ],
      blocked_loop: [
        "Stopped: Rylow was repeating the same actions without progress.",
        "Say what to try differently, or /undo to roll back",
      ],
      blocked_checks: [
        answer || "Stopped: the project checks still fail.",
        "Run the failing check yourself, /undo to roll back, or raise checks.maxFixAttempts",
      ],
      needs_input: [answer || "Paused: waiting for you.", 'Say "continue" to keep going'],
    } satisfies Record<string, [string, string]>
  )[status];
  return [
    [
      { text: `${g.warn} `, style: "status.segment.ctx.warn" },
      { text, style: "status.segment.ctx.warn" },
    ],
    [
      { text: `  ${g.result} `, style: "text.subtle" },
      { text: next, style: "text.muted" },
    ],
  ];
}
