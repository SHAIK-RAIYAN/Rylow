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

    // Inside quotes: accumulate verbatim
    if (inSingleQuote || inDoubleQuote) {
      currentToken += char;
      currentRaw += char;
      i++;
      continue;
    }

    // Command substitution: `...` or $(...)
    if (char === "`" || (char === "$" && nextChar === "(")) {
      hasSubshellOrSubstitution = true;
    }

    // Redirections: >, >>, 2>, <
    if (char === ">" || char === "<") {
      if (currentToken) {
        currentTokens.push(currentToken);
        currentToken = "";
      }
      const op = char === ">" && nextChar === ">" ? ">>" : char;
      currentRaw += op;
      i += op.length;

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

      if (currentTokens.length > 0) {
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

  if (currentTokens.length > 0) {
    subcommands.push({
      argv: currentTokens,
      raw: currentRaw.trim(),
      pipeToNext: false,
      redirects: currentRedirects,
    });
  }

  // Check for pipe to interpreter (e.g. curl ... | sh, wget ... | bash, iwr ... | iex)
  let pipedToInterpreter = false;
  for (let sIdx = 0; sIdx < subcommands.length - 1; sIdx++) {
    const cur = subcommands[sIdx];
    const next = subcommands[sIdx + 1];
    if (cur?.pipeToNext && next?.argv[0]) {
      const nextCmd = next.argv[0].toLowerCase();
      if (
        nextCmd === "sh" ||
        nextCmd === "bash" ||
        nextCmd === "zsh" ||
        nextCmd === "pwsh" ||
        nextCmd === "powershell" ||
        nextCmd === "iex" ||
        nextCmd === "invoke-expression"
      ) {
        pipedToInterpreter = true;
        break;
      }
    }
  }

  return {
    ok: true,
    subcommands,
    hasSubshellOrSubstitution,
    pipedToInterpreter,
  };
}
