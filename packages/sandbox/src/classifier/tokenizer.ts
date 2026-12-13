import * as path from "node:path";

/** Lowercased command basename with any Windows `.exe` suffix removed (handles / and \). */
export function normalizeCommandName(binary: string): string {
  return path.win32
    .basename(binary)
    .toLowerCase()
    .replace(/\.exe$/, "");
}

/** Commands that execute whatever is piped into them (P08-T01). */
export const PIPE_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "pwsh",
  "powershell",
  "cmd",
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
  "php",
  "iex",
  "invoke-expression",
]);

export interface ParsedRedirect {
  op: string;
  target: string;
}

export interface RawSubcommand {
  argv: string[];
  raw: string;
  pipeToNext: boolean;
  redirects: ParsedRedirect[];
}

export interface TokenizeResult {
  ok: boolean;
  subcommands: RawSubcommand[];
  unparseableReason?: string | undefined;
  hasSubshellOrSubstitution?: boolean | undefined;
  pipedToInterpreter?: boolean | undefined;
}

/**
 * Splits a command string into individual subcommands across operators (;, &&, ||, |, \n).
 * Handles quoting, redirection extraction, and detects unparseable/dynamic syntax.
 */
export function tokenizeCommand(commandStr: string): TokenizeResult {
  const trimmed = commandStr.trim();
  if (!trimmed) {
    return { ok: true, subcommands: [] };
  }

  // Quick check for high-risk dynamic constructs
  if (/-\s*encodedcommand/i.test(trimmed) || /\[scriptblock\]::create/i.test(trimmed)) {
    return {
      ok: false,
      subcommands: [],
      unparseableReason: "PowerShell encoded command or script block creation",
    };
  }

  // `iex(iwr url)` is one token, so a token-level check cannot see it (P08-T01).
  if (/\b(iex|invoke-expression)\b/i.test(trimmed)) {
    return {
      ok: false,
      subcommands: [],
      unparseableReason: "PowerShell Invoke-Expression (iex)",
    };
  }

  const subcommands: RawSubcommand[] = [];
  let currentTokens: string[] = [];
  let currentRaw = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let isEscaped = false;
  let currentRedirects: ParsedRedirect[] = [];
  let currentToken = "";
  let hasSubshellOrSubstitution = false;

  let i = 0;
  while (i < trimmed.length) {
    const char = trimmed[i] ?? "";
    const nextChar = trimmed[i + 1] ?? "";

    if (isEscaped) {
      currentToken += char;
      currentRaw += char;
      isEscaped = false;
      i++;
      continue;
    }

    if (char === "\\") {
      isEscaped = true;
      currentRaw += char;
      i++;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      currentRaw += char;
      i++;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      currentRaw += char;
      i++;
      continue;
    }

    // Inside quotes: accumulate verbatim. Double quotes still expand $(...) and backticks.
    if (inSingleQuote || inDoubleQuote) {
      if (inDoubleQuote && (char === "`" || (char === "$" && nextChar === "("))) {
        hasSubshellOrSubstitution = true;
      }
      currentToken += char;
      currentRaw += char;
      i++;
      continue;
    }

    // Command substitution: `...` or $(...)
    if (char === "`" || (char === "$" && nextChar === "(")) {
      hasSubshellOrSubstitution = true;
    }

    // Process substitution <(...) / >(...), subshell "(" and group "{ " at command start.
    if ((char === "<" || char === ">") && nextChar === "(") {
      hasSubshellOrSubstitution = true;
    }
    if (
      !currentToken &&
      currentTokens.length === 0 &&
      (char === "(" || (char === "{" && (nextChar === "" || /\s/.test(nextChar))))
    ) {
      hasSubshellOrSubstitution = true;
    }
    // PowerShell script block mid-command, e.g. `ForEach-Object { Remove-Item ... }`.
    if (!currentToken && char === "{" && /\s/.test(nextChar)) {
      hasSubshellOrSubstitution = true;
    }

    // Redirections: >, >>, 2>, <, &>
    if (char === ">" || char === "<" || (char === "&" && nextChar === ">")) {
      // A bare fd number (2>) or PowerShell stream star (*>) belongs to the operator.
      if (currentToken && /^(\d+|\*)$/.test(currentToken)) {
        currentToken = "";
      }
      if (currentToken) {
        currentTokens.push(currentToken);
        currentToken = "";
      }
      const gt = char === "&" ? i + 1 : i;
      const append = trimmed[gt] === ">" && trimmed[gt + 1] === ">";
      const op = char === "&" ? (append ? "&>>" : "&>") : append ? ">>" : char;
      currentRaw += op;
      i += op.length;

      // fd duplication (2>&1, >&2, 2>&-) is not a file write.
      if (trimmed[i] === "&" && /[\d-]/.test(trimmed[i + 1] ?? "")) {
        currentRaw += "&";
        i++;
        while (i < trimmed.length && /[\d-]/.test(trimmed[i] ?? "")) {
          currentRaw += trimmed[i];
          i++;
        }
        continue;
      }

      // Skip whitespace after redirect op
      while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) {
        currentRaw += trimmed[i];
        i++;
      }

      // Read target
      let target = "";
      while (i < trimmed.length && !/[\s;&|<>]/.test(trimmed[i] ?? "")) {
        target += trimmed[i];
        currentRaw += trimmed[i];
        i++;
      }

      if (target) {
        currentRedirects.push({ op, target });
      }
      continue;
    }

    // Operators: ;, &&, ||, |, \n
    const isAnd = char === "&" && nextChar === "&";
    const isOr = char === "|" && nextChar === "|";
    const isPipe = char === "|" && nextChar !== "|";
    const isSemicolon = char === ";";
    const isNewline = char === "\n";
    const isAmpersand = char === "&" && nextChar !== "&";

    if (isAnd || isOr || isPipe || isSemicolon || isNewline || isAmpersand) {
      if (currentToken) {
        currentTokens.push(currentToken);
        currentToken = "";
      }

      if (currentTokens.length > 0 || currentRedirects.length > 0) {
        subcommands.push({
          argv: currentTokens,
          raw: currentRaw.trim(),
          pipeToNext: isPipe,
          redirects: currentRedirects,
        });
      }

      currentTokens = [];
      currentRaw = "";
      currentRedirects = [];

      i += isAnd || isOr ? 2 : 1;
      continue;
    }

    // Whitespace token boundary
    if (/\s/.test(char)) {
      if (currentToken) {
        currentTokens.push(currentToken);
        currentToken = "";
      }
      currentRaw += char;
      i++;
      continue;
    }

    currentToken += char;
    currentRaw += char;
    i++;
  }

  // Check for unbalanced quotes
  if (inSingleQuote || inDoubleQuote) {
    return {
      ok: false,
      subcommands: [],
      unparseableReason: "Unbalanced quotes in command string",
    };
  }

  if (currentToken) {
    currentTokens.push(currentToken);
  }

  if (currentTokens.length > 0 || currentRedirects.length > 0) {
    subcommands.push({
      argv: currentTokens,
      raw: currentRaw.trim(),
      pipeToNext: false,
      redirects: currentRedirects,
    });
  }

  // Direct-name pipe-to-interpreter check (curl ... | sh, iwr ... | iex). The classifier
  // re-checks after unwrapping env/xargs/etc.
  let pipedToInterpreter = false;
  for (let sIdx = 0; sIdx < subcommands.length - 1; sIdx++) {
    const cur = subcommands[sIdx];
    const next = subcommands[sIdx + 1];
    if (
      cur?.pipeToNext &&
      next?.argv[0] &&
      PIPE_INTERPRETERS.has(normalizeCommandName(next.argv[0]))
    ) {
      pipedToInterpreter = true;
      break;
    }
  }

  return {
    ok: true,
    subcommands,
    hasSubshellOrSubstitution,
    pipedToInterpreter,
  };
}
