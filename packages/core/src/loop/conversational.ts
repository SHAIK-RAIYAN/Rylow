export type PromptIntent = "greeting" | "conversational" | "coding";

export interface PromptIntentResult {
  intent: PromptIntent;
  reply?: string | undefined;
}

const PURE_GREETING_BASE_RE =
  /^(?:hi|hello|hey|yo|hiya|howdy|good\s+(?:morning|afternoon|evening)|greetings)(?:(?:\s+|,\s*)(?:there|rylow|everyone|team|assistant|friend))?[!?.]*$/i;

const PURE_THANKS_RE =
  /^(?:thanks(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much|\s+very\s+much)?|thx|ty)(?:(?:\s+|,\s*)(?:rylow|assistant))?[!?.]*$/i;

const CODE_OR_PATH_SIGNAL_RE =
  /[\\/`]|--|\b(?:src|lib|dist|test|tests|packages?|fix|bug|error|fail(?:ing|ed|s)?|build|lint|typecheck|inspect|explain|read|write|edit|patch|run|check|implement|create|delete|search|find|grep|glob|repo|repository|code|file|folder|directory|git|branch|commit|diff|merge|model|mcp|lsp|auth|login|install|deploy|review|summarize|refactor|debug|architecture|middleware|function|class|module|api|endpoint|timeout|stream)\b|\.[a-z0-9]{1,5}\b|\d/i;

const CONVERSATIONAL_QUESTION_RE =
  /^(?:what\s+is\s+(?:rylow|an?\s+[a-z\s]{1,25})|who\s+(?:are\s+you|built\s+rylow|made\s+rylow)|tell\s+me\s+about\s+rylow|how\s+do\s+i\s+use\s+rylow)\??$/i;

/**
 * True when the fast path may answer: the previous assistant message (if any) was
 * not a question or a tool call, so a bare "hi" or "thanks" cannot be an answer to
 * something the model asked. undefined = no previous message, null = not plain text.
 */
export function canFastPathReply(previousAssistantText: string | undefined | null): boolean {
  if (previousAssistantText === undefined) return true;
  if (previousAssistantText === null) return false;
  return !previousAssistantText.trim().endsWith("?");
}

/**
 * Narrow, conservative intent classifier used to avoid unnecessary repository scans
 * and model round-trips for unambiguous greeting-only turns while keeping every real
 * question or coding request on the normal agent path.
 */
export function classifyPromptIntent(prompt: string): PromptIntentResult {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 48 || trimmed.includes("\n") || trimmed.includes(";")) {
    return { intent: "coding" };
  }

  // Any path, code token, flag, digit, or task keyword stays on the full coding path.
  if (CODE_OR_PATH_SIGNAL_RE.test(trimmed)) {
    // Allow "what is rylow?" / "who are you?" as general non-repo conversation if no code/repo cues.
    if (
      CONVERSATIONAL_QUESTION_RE.test(trimmed) &&
      !/\b(?:code|repo|repository|file|src|architecture|inspect|explain|fix|bug)\b/i.test(trimmed)
    ) {
      return { intent: "conversational" };
    }
    return { intent: "coding" };
  }

  if (PURE_THANKS_RE.test(trimmed)) {
    return {
      intent: "greeting",
      reply: "You're welcome! Let me know what you'd like to work on next.",
    };
  }

  if (PURE_GREETING_BASE_RE.test(trimmed)) {
    return {
      intent: "greeting",
      reply: "Hello! What would you like to work on?",
    };
  }

  if (CONVERSATIONAL_QUESTION_RE.test(trimmed)) {
    return { intent: "conversational" };
  }

  return { intent: "coding" };
}
