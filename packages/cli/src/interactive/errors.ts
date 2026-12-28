import { defaultRegistry, providerEnvVar } from "@rylow/ai";
import { redactSecrets } from "@rylow/core";
import { type ErrorCode, isRylowError } from "@rylow/protocol";
import type { Line } from "@rylow/tui";

export interface ActionableErrorInfo {
  /** Short category name (used by /debug and tests; not drawn on screen). */
  title: string;
  /** One plain line saying what happened (the provider's own text only for unknown errors). */
  message: string;
  /** What happened, in plain words. */
  what: string;
  /** The provider's own message, redacted and on one line (debug output; not drawn). */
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

type Category =
  | "auth"
  | "rate"
  | "credits"
  | "network"
  | "slow"
  | "server"
  | "model"
  | "tools"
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

interface Facts {
  status?: number | undefined;
  retryAfterSec?: number | undefined;
  causeCode?: string | undefined;
}

/** HTTP status, Retry-After and cause code from a RylowError's cause or a raw error. */
function factsOf(err: unknown): Facts {
  if (typeof err !== "object" || !err) return {};
  const e = err as {
    status?: unknown;
    retryAfter?: unknown;
    cause?: { status?: unknown; retryAfterSec?: unknown; code?: unknown };
  };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    status: num(e.cause?.status) ?? num(e.status),
    retryAfterSec: num(e.cause?.retryAfterSec) ?? num(e.retryAfter),
    causeCode: typeof e.cause?.code === "string" ? e.cause.code : undefined,
  };
}

/** Category from structured data (error code, then class); undefined when it says nothing. */
function categoryFromStructure(err: unknown, facts: Facts): Category | undefined {
  if (typeof err !== "object" || !err) return undefined;
  const code = String((err as { code?: unknown }).code ?? "");
  const cls = String((err as { class?: unknown }).class ?? "");
  if (facts.causeCode === "NO_TOOLS") return "tools";
  if (/^PROVIDER_AUTH/.test(code) || cls === "auth") return "auth";
  if (facts.status === 429) return "rate";
  if (facts.status === 402 || /^PROVIDER_QUOTA/.test(code)) return "credits";
  if (code === ("PROVIDER_RATE_LIMIT" as ErrorCode)) return "rate";
  if (/^BUDGET_/.test(code) || cls === "budget") return "budget";
  if (code === "PROVIDER_MODEL_NOT_FOUND") return "model";
  if (facts.status !== undefined && facts.status >= 500) return "server";
  // Reached the provider, but no data in time: slow (a thinking model, a busy free tier), not offline.
  const causeMessage = String((err as { cause?: { message?: unknown } }).cause?.message ?? "");
  if (
    code === "PROVIDER_STREAM_IDLE" ||
    (/^PROVIDER_(RETRYABLE|TIMEOUT)/.test(code) && /timeout/i.test(causeMessage))
  ) {
    return "slow";
  }
  if (/^PROVIDER_(NETWORK|TIMEOUT|RETRYABLE|STREAM_IDLE|STREAM_TRUNCATED)/.test(code)) {
    return "network";
  }
  if (/^CONTEXT_/.test(code) || cls === "context") return "context";
  if (cls === "policy") return "policy";
  if (cls === "sandbox") return "sandbox";
  if (cls === "tool") return "tool";
  return undefined;
}

/** Last resort: anchored patterns on the message (status codes as whole numbers). */
function categoryFromMessage(msg: string): Category | undefined {
  const m = msg.toLowerCase();
  if (
    /does not support tool|doesn'?t support tool|no endpoints found that support tool|tool (use|calling) is not supported|tools? (is|are) not supported/.test(
      m,
    )
  ) {
    return "tools";
  }
  if (/\b(401|403)\b|unauthori[sz]ed|invalid api key|api key (is )?not configured/.test(m)) {
    return "auth";
  }
  if (/\b402\b|insufficient (credits|quota|balance)|credit balance|negative balance/.test(m)) {
    return "credits";
  }
  if (/\b429\b|rate limit|quota exceeded|too many requests/.test(m)) return "rate";
  if (/\b(500|502|503|504|529)\b|overloaded/.test(m)) return "server";
  if (
    /\b(etimedout|econnreset|econnrefused|enotfound|eai_again)\b|fetch failed|network error|timed out/.test(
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

/** How to start each local server, in one short phrase. */
const START_HINTS: Record<string, string> = {
  ollama: "Start it with: ollama serve",
  lmstudio: "Start the local server in LM Studio (Developer tab)",
  llamacpp: "Start it with: llama-server -m <model.gguf>",
  vllm: "Start it with: vllm serve <model>",
  jan: "Open Jan and turn on its local API server",
};

/** How to start a local server ("Start it with: ollama serve"), or undefined for an unknown one. */
export function localStartHint(providerId: string): string | undefined {
  return START_HINTS[providerId];
}

/** Drops the provider prefix: "ollama/qwen3:8b" -> "qwen3:8b". */
function bareModel(model: string | undefined): string {
  if (!model) return "the model";
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(slash + 1) : model;
}

/** "Wait Ns" text for a rate limit; offers /model when the wait is long (over 20 s). */
function rateNext(retryAfterSec: number | undefined): string[] {
  if (retryAfterSec === undefined) return ["Wait a minute, or /model to switch"];
  const n = Math.max(1, Math.ceil(retryAfterSec));
  return n > 20
    ? [`Wait ${n}s, or /model to switch`]
    : [`Wait ${n}s, then send it again`, "Or /model to switch"];
}

/**
 * Normalizes an unknown error into one plain line plus the one next step that helps.
 * Classification reads the structured error (code, class, HTTP status, Retry-After) first;
 * message patterns are only a fallback.
 */
export function classifyInteractiveError(
  err: unknown,
  ctx: ErrorContext = {},
): ActionableErrorInfo {
  const model = ctx.model ?? "the selected model";
  const provider =
    ctx.provider ?? (ctx.model?.includes("/") ? ctx.model.split("/")[0] : undefined) ?? "provider";
  const def = defaultRegistry.get(provider);
  // "Anthropic (Claude)" -> "Anthropic": the short name reads better in one line.
  const name = def?.name.replace(/\s*\([^)]*\)\s*$/, "") ?? provider;
  const local = def?.authType === "none";
  const raw = messageOf(err);
  const hint = hintOf(err);
  const facts = factsOf(err);
  const category: Category =
    categoryFromStructure(err, facts) ??
    categoryFromMessage(raw) ??
    (ctx.tool ? "tool" : "generic");
  const base = { why: raw, hint };
  const lower = raw.toLowerCase();

  switch (category) {
    case "auth": {
      const envVar = providerEnvVar(provider);
      const missing = /not configured|no (valid )?api key|missing/.test(lower);
      const code = facts.status ? ` (${facts.status})` : "";
      return {
        ...base,
        title: "Authentication error",
        message: missing ? `No API key for ${name}.` : `Invalid API key for ${name}${code}.`,
        what: `Provider '${provider}' rejected the credentials or no valid API key was found.`,
        next: [
          `Run /connect ${provider} to ${missing ? "add" : "enter"} a key`,
          `Or set ${envVar} before starting Rylow`,
          "Or run /model to switch to another provider",
        ],
      };
    }
    case "rate": {
      if (/per[- ]day|daily|free-models-per-day/.test(lower)) {
        return {
          ...base,
          title: "Free quota used up",
          message: `${name} free quota is used up for today.`,
          what: `The free allowance for '${provider}' is used up.`,
          next: ["Run /model to switch, or add credit on the provider's site"],
        };
      }
      return {
        ...base,
        title: "Rate limit",
        message: `Rate limited by ${name}.`,
        what: `Provider '${provider}' throttled the request.`,
        next: rateNext(facts.retryAfterSec),
      };
    }
    case "credits":
      return {
        ...base,
        title: "Out of credits",
        message: /per[- ]day|daily|free/.test(lower)
          ? `${name} free quota is used up.`
          : `Out of credits on ${name}${facts.status === 402 ? " (402)" : ""}.`,
        what: `The account on '${provider}' has no credit or quota left.`,
        next: ["Top up on the provider's site, or run /model to switch"],
      };
    case "tools":
      return {
        ...base,
        title: "No tool calling",
        message: `${bareModel(ctx.model)} cannot call tools, so it cannot edit files or run commands.`,
        what: `Model '${model}' does not support tool calling.`,
        next: ['Run /model and pick one without a "no tools" mark'],
      };
    case "slow":
      return {
        ...base,
        title: "No answer in time",
        message: `${name} did not answer in time, even after one more try.`,
        what: `'${provider}' was reached but sent no data before the timeout.`,
        next: local
          ? ["A large model may still be loading: send it again", "Or run /model to switch"]
          : ["Send it again, or lower /effort for a faster answer", "Or run /model to switch"],
      };
    case "network":
    case "server": {
      if (local && category === "network") {
        return {
          ...base,
          title: "Local server down",
          message: `Cannot reach ${name} on this machine.`,
          what: `The local server for '${provider}' is not answering.`,
          next: [
            START_HINTS[provider] ?? "Start the server, then send it again",
            "Or run /model to switch",
          ],
        };
      }
      if (category === "server") {
        return {
          ...base,
          title: "Provider error",
          message: `${name} is having trouble${facts.status ? ` (HTTP ${facts.status})` : ""}.`,
          what: `Provider '${provider}' answered with a server error.`,
          next: ["Try again in a minute, or run /model to switch"],
        };
      }
      return {
        ...base,
        title: "Connection problem",
        message: `Cannot reach ${name}. Retried a few times.`,
        what: `Could not reach '${provider}'.`,
        next: ["Check your connection, then send it again"],
      };
    }
    case "model": {
      const next =
        provider === "ollama"
          ? [`Run: ollama pull ${bareModel(ctx.model)}`, "Or /model to pick an installed model"]
          : ["Run /model to pick an available model"];
      return {
        ...base,
        title: "Model not found",
        message: `Model '${bareModel(ctx.model)}' was not found on ${name}.`,
        what: `Model '${model}' is not available on '${provider}'.`,
        next,
      };
    }
    case "context":
      return {
        ...base,
        title: "Context full",
        message: `Context is full for ${bareModel(ctx.model)}.`,
        what: `The conversation no longer fits in the context window of ${model}.`,
        next: ["Run /compact to summarize older turns, or /new to start clean"],
      };
    case "policy":
      return {
        ...base,
        title: "Action denied",
        message: raw,
        what: `'${ctx.tool ?? "The action"}' was not allowed to run.`,
        next: [
          "Approve it when asked, or press Shift+Tab to change the approval mode",
          "Or rephrase the request",
        ],
      };
    case "sandbox":
      return {
        ...base,
        title: "Outside the workspace",
        message: raw,
        what: "An action tried to reach files outside the workspace.",
        next: ["Use paths inside this folder, or start Rylow from the folder you need"],
      };
    case "budget":
      return {
        ...base,
        title: "Budget reached",
        message: raw,
        what: "The run stopped at its budget limit.",
        next: ["Raise budget.maxCostUsd or budget.maxTurns in /settings, then continue"],
      };
    case "tool":
      return {
        ...base,
        title: `Tool failed${ctx.tool ? `: ${ctx.tool}` : ""}`,
        message: raw,
        what: `Tool '${ctx.tool ?? "tool"}' failed.`,
        next: ["Check the path or command in the message, or /undo to revert earlier edits"],
      };
    default:
      return {
        ...base,
        title: "Error",
        message: raw || "The run stopped on an error.",
        what: raw || "The run stopped on an error.",
        next: ["Retry, or restart with RYLOW_DEBUG=1 and read ~/.rylow/debug.log"],
      };
  }
}

/** True when the failure is a refused connection to a local model server (the cached detection is stale). */
export function isLocalServerDown(err: unknown, ctx: ErrorContext = {}): boolean {
  return classifyInteractiveError(err, ctx).title === "Local server down";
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
 * Error as two lines: `✗ <what happened>` and `  ⎿ <next step>`. Known failures use plain
 * copy; an unknown error shows the real (redacted) message.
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
