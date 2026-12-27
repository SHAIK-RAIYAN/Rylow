import * as path from "node:path";
import type { ShellDialect } from "./types.js";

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
  /** A { } group or script block: commands hidden in a way that cannot be extracted. */
  opaqueBlock?: boolean | undefined;
  /** Bodies of $(...), backticks, <(...) and bare (...), when they could be extracted. */
  substitutionBodies?: string[] | undefined;
  /** False when a substitution is unbalanced, so its body could not be extracted. */
  substitutionsOk?: boolean | undefined;
  pipedToInterpreter?: boolean | undefined;
}

/**
 * Splits a command string into individual subcommands across operators (;, &&, ||, |, \n).
 * Handles quoting, redirection extraction, and detects unparseable/dynamic syntax.
 */
export function tokenizeCommand(commandStr: string, dialect?: ShellDialect): TokenizeResult {
  const trimmed = commandStr.trim();
  if (!trimmed) {
    return { ok: true, subcommands: [] };
  }
  // Windows shells (cmd, pwsh) use `\` as a path separator rather than an escape char.
  const backslashEscapes = dialect !== "cmd" && dialect !== "pwsh";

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
  let opaqueBlock = false;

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

    if (char === "\\" && backslashEscapes && !inSingleQuote) {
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
    // An unquoted "(" anywhere is a subshell or substitution: at command start in bash, in
    // argument position in PowerShell ((cmd), @(cmd)), and as =(cmd) / (cmd) in zsh and fish.
    if (
      char === "(" ||
      (!currentToken &&
        currentTokens.length === 0 &&
        char === "{" &&
        (nextChar === "" || /\s/.test(nextChar)))
    ) {
      hasSubshellOrSubstitution = true;
      if (char === "{") opaqueBlock = true;
    }
    // PowerShell script block mid-command, e.g. `ForEach-Object { Remove-Item ... }`.
    if (!currentToken && char === "{" && /\s/.test(nextChar)) {
      hasSubshellOrSubstitution = true;
      opaqueBlock = true;
    }

    // Redirections: >, >>, 2>, 2>>, *>, &>, &>>, >&, <, <<, <<<
    if (char === ">" || char === "<" || (char === "&" && nextChar === ">")) {
      // A bare fd number (2>) or PowerShell stream star (*>) belongs to the operator.
      if (currentToken && /^(\d+|\*)$/.test(currentToken)) {
        currentToken = "";
      }
      if (currentToken) {
        currentTokens.push(currentToken);
        currentToken = "";
      }
      let op: string;
      if (char === "&") {
        op = trimmed[i + 1] === ">" && trimmed[i + 2] === ">" ? "&>>" : "&>";
      } else if (char === ">") {
        if (trimmed[i + 1] === ">") {
          op = ">>";
        } else if (trimmed[i + 1] === "&" && !/[\d-]/.test(trimmed[i + 2] ?? "")) {
          op = ">&";
        } else {
          op = ">";
        }
      } else {
        op = trimmed[i + 1] === "<" ? (trimmed[i + 2] === "<" ? "<<<" : "<<") : "<";
      }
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

      // Read target, handling quotes, spaces inside quotes, and POSIX escapes while
      // keeping Windows drive/UNC backslashes intact.
      let target = "";
      let tSingle = false;
      let tDouble = false;
      let tEscaped = false;
      while (i < trimmed.length) {
        const ch = trimmed[i] ?? "";
        if (tEscaped) {
          target += ch;
          currentRaw += ch;
          tEscaped = false;
          i++;
          continue;
        }
        if (tSingle) {
          currentRaw += ch;
          i++;
          if (ch === "'") {
            tSingle = false;
          } else {
            target += ch;
          }
          continue;
        }
        if (tDouble) {
          currentRaw += ch;
          i++;
          if (ch === "\\" && backslashEscapes && (trimmed[i] === '"' || trimmed[i] === "\\")) {
            const nextQuoted = trimmed[i] ?? "";
            target += nextQuoted;
            currentRaw += nextQuoted;
            i++;
            continue;
          }
          if (ch === '"') {
            tDouble = false;
          } else {
            target += ch;
          }
          continue;
        }
        if (/[\s;&|<>]/.test(ch)) {
          break;
        }
        if (ch === "'") {
          tSingle = true;
          currentRaw += ch;
          i++;
          continue;
        }
        if (ch === '"') {
          tDouble = true;
          currentRaw += ch;
          i++;
          continue;
        }
        if (
          ch === "\\" &&
          backslashEscapes &&
          !/^[A-Za-z]:/.test(target) &&
          !target.startsWith("\\\\")
        ) {
          const nextT = trimmed[i + 1] ?? "";
          if (/[\s"'\\;&|<>]/.test(nextT)) {
            tEscaped = true;
            currentRaw += ch;
            i++;
            continue;
          }
        }
        target += ch;
        currentRaw += ch;
        i++;
      }

      if (tSingle || tDouble) {
        return {
          ok: false,
          subcommands: [],
          unparseableReason: "Unbalanced quotes in command string",
        };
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

  const subst = hasSubshellOrSubstitution
    ? extractSubstitutions(trimmed, backslashEscapes)
    : { ok: true, bodies: [] as string[] };
  return {
    ok: true,
    subcommands,
    hasSubshellOrSubstitution,
    opaqueBlock,
    substitutionBodies: subst.bodies,
    substitutionsOk: subst.ok,
    pipedToInterpreter,
  };
}

/**
 * Finds the bodies of command substitutions in a command string: $(...), backticks,
 * <(...), >(...) and bare (...) subshells. Single quotes hide everything; inside double
 * quotes only $(...) and backticks expand. ok=false when a substitution is unbalanced.
 */
export function extractSubstitutions(
  str: string,
  backslashEscapes = true,
): { ok: boolean; bodies: string[] } {
  const bodies: string[] = [];
  let ok = true;
  let i = 0;
  let single = false;
  let double = false;

  const readParen = (start: number): number => {
    // start is the index after "("; returns the index of the matching ")" or -1
    let depth = 1;
    let sq = false;
    let dq = false;
    for (let k = start; k < str.length; k++) {
      const c = str[k] ?? "";
      if (c === "\\" && backslashEscapes && !sq) {
        k++;
        continue;
      }
      if (c === "'" && !dq) sq = !sq;
      else if (c === '"' && !sq) dq = !dq;
      else if (!sq && !dq) {
        if (c === "(") depth++;
        else if (c === ")" && --depth === 0) return k;
      }
    }
    return -1;
  };
  const readTick = (start: number): number => {
    for (let k = start; k < str.length; k++) {
      const c = str[k] ?? "";
      if (c === "\\" && backslashEscapes) k++;
      else if (c === "`") return k;
    }
    return -1;
  };

  while (i < str.length) {
    const c = str[i] ?? "";
    const n = str[i + 1] ?? "";
    if (c === "\\" && backslashEscapes && !single) {
      i += 2;
      continue;
    }
    if (c === "'" && !double) {
      single = !single;
      i++;
      continue;
    }
    if (c === '"' && !single) {
      double = !double;
      i++;
      continue;
    }
    if (single) {
      i++;
      continue;
    }
    const opensParen = (c === "$" || c === "<" || c === ">") && n === "(";
    const barePar = !double && c === "(";
    if (opensParen || barePar) {
      const start = i + (opensParen ? 2 : 1);
      const end = readParen(start);
      if (end < 0) {
        ok = false;
        break;
      }
      bodies.push(str.slice(start, end));
      i = end + 1;
      continue;
    }
    if (c === "`") {
      const end = readTick(i + 1);
      if (end < 0) {
        ok = false;
        break;
      }
      bodies.push(str.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    i++;
  }
  return { ok, bodies };
}
