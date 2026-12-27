import { stripAnsi } from "@rylow/sandbox";
import type { CheckFailure, CheckSummary } from "./types.js";

export interface ParsedCheckResult {
  summary: CheckSummary;
  failures: CheckFailure[];
  parser: string;
}

/**
 * Parses Vitest stdout/stderr output.
 */
export function parseVitestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  const testsLineMatch = /^[ \t]*Tests\s+([^\n\r]+)/im.exec(text);
  if (testsLineMatch?.[1]) {
    const line = testsLineMatch[1];
    const fMatch = /(\d+)\s+failed/i.exec(line);
    if (fMatch?.[1]) summary.failed = Number.parseInt(fMatch[1], 10);
    const pMatch = /(\d+)\s+passed/i.exec(line);
    if (pMatch?.[1]) summary.passed = Number.parseInt(pMatch[1], 10);
    const sMatch = /(\d+)\s+skipped/i.exec(line);
    if (sMatch?.[1]) summary.skipped = Number.parseInt(sMatch[1], 10);
  }

  // Failures: lines starting with FAIL
  const failRegex = /FAIL\s+([^\n\r]+)/g;
  let match: RegExpExecArray | null = failRegex.exec(text);
  while (match !== null && failures.length < 50) {
    const fullLine = (match[1] ?? "").trim();
    const parts = fullLine.split(" > ");
    const file = parts[0]?.trim();
    const name = parts.length > 1 ? parts.slice(1).join(" > ").trim() : undefined;
    failures.push({
      file,
      name,
      message: `Test failed: ${fullLine}`,
    });
    match = failRegex.exec(text);
  }

  return { summary, failures, parser: "vitest" };
}

/**
 * Parses Jest stdout/stderr output.
 */
export function parseJestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  // Tests: 2 failed, 10 passed, 12 total
  const match =
    /Tests:\s+(?:(\d+)\s+failed,\s*)?(?:(\d+)\s+skipped,\s*)?(?:(\d+)\s+passed,\s*)?(\d+)\s+total/i.exec(
      text,
    );
  if (match) {
    if (match[1]) summary.failed = Number.parseInt(match[1], 10);
    if (match[2]) summary.skipped = Number.parseInt(match[2], 10);
    if (match[3]) summary.passed = Number.parseInt(match[3], 10);
  } else {
    const passedMatch = /Tests:\s+(\d+)\s+passed/i.exec(text);
    if (passedMatch?.[1]) summary.passed = Number.parseInt(passedMatch[1], 10);
    const failedMatch = /Tests:\s+(\d+)\s+failed/i.exec(text);
    if (failedMatch?.[1]) summary.failed = Number.parseInt(failedMatch[1], 10);
  }

  // Failures: ● <name>
  const bulletRegex = /●\s+([^\n\r]+)/g;
  let bMatch: RegExpExecArray | null = bulletRegex.exec(text);
  while (bMatch !== null && failures.length < 50) {
    const title = (bMatch[1] ?? "").trim();
    failures.push({
      name: title,
      message: `Jest failure: ${title}`,
    });
    bMatch = bulletRegex.exec(text);
  }

  return { summary, failures, parser: "jest" };
}

/**
 * Parses node:test TAP output.
 */
export function parseNodeTestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  const passMatch = /#\s+pass\s+(\d+)/i.exec(text);
  if (passMatch?.[1]) summary.passed = Number.parseInt(passMatch[1], 10);

  const failMatch = /#\s+fail\s+(\d+)/i.exec(text);
  if (failMatch?.[1]) summary.failed = Number.parseInt(failMatch[1], 10);

  const skipMatch = /#\s+(?:skip|cancelled)\s+(\d+)/i.exec(text);
  if (skipMatch?.[1]) summary.skipped = Number.parseInt(skipMatch[1], 10);

  // not ok 1 - test description
  const notOkRegex = /not ok\s+\d+\s+-\s+([^\n\r]+)/g;
  let m: RegExpExecArray | null = notOkRegex.exec(text);
  while (m !== null && failures.length < 50) {
    const desc = (m[1] ?? "").trim();
    failures.push({
      name: desc,
      message: `TAP test failed: ${desc}`,
    });
    m = notOkRegex.exec(text);
  }

  return { summary, failures, parser: "node:test" };
}

/**
 * Parses Pytest stdout/stderr output.
 */
export function parsePytestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  // e.g. "== 2 failed, 15 passed, 1 skipped in 0.42s =="
  const failMatch = /(\d+)\s+failed/i.exec(text);
  if (failMatch?.[1]) summary.failed = Number.parseInt(failMatch[1], 10);

  const passMatch = /(\d+)\s+passed/i.exec(text);
  if (passMatch?.[1]) summary.passed = Number.parseInt(passMatch[1], 10);

  const skipMatch = /(\d+)\s+skipped/i.exec(text);
  if (skipMatch?.[1]) summary.skipped = Number.parseInt(skipMatch[1], 10);

  const errMatch = /(\d+)\s+errors?/i.exec(text);
  if (errMatch?.[1]) summary.errors = Number.parseInt(errMatch[1], 10);

  // FAILED tests/test_auth.py::test_login - AssertionError
  const failLineRegex = /FAILED\s+([^\s:]+)::([^\s-]+)(?:\s+-\s+([^\n\r]+))?/g;
  let m: RegExpExecArray | null = failLineRegex.exec(text);
  while (m !== null && failures.length < 50) {
    const file = m[1]?.trim();
    const name = m[2]?.trim();
    const msg = m[3]?.trim();
    failures.push({
      file,
      name,
      message: msg ? `${file}::${name} - ${msg}` : `${file}::${name} failed`,
    });
    m = failLineRegex.exec(text);
  }

  return { summary, failures, parser: "pytest" };
}

/**
 * Parses Go test output.
 */
export function parseGoTestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  // --- FAIL: TestAuthToken (0.00s)
  const failRegex = /^--- FAIL:\s+(\S+)\s*(?:\(([0-9.]+)s\))?/gm;
  let m: RegExpExecArray | null = failRegex.exec(text);
  while (m !== null && failures.length < 50) {
    const testName = m[1]?.trim();
    failures.push({
      name: testName,
      message: `Go test failed: ${testName}`,
    });
    m = failRegex.exec(text);
  }

  // Count passes: --- PASS: TestXxx
  const passRegex = /^--- PASS:\s+\S+/gm;
  const passCount = (text.match(passRegex) || []).length;
  if (passCount > 0) summary.passed = passCount;
  if (failures.length > 0) summary.failed = failures.length;

  return { summary, failures, parser: "go test" };
}

/**
 * Parses Cargo test output.
 */
export function parseCargoTestOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const summary: CheckSummary = {};
  const failures: CheckFailure[] = [];

  // test result: FAILED. 5 passed; 2 failed; 1 ignored; 0 measured; 0 filtered out
  const resMatch =
    /test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed(?:;\s+(\d+)\s+ignored)?/i.exec(
      text,
    );
  if (resMatch) {
    if (resMatch[1]) summary.passed = Number.parseInt(resMatch[1], 10);
    if (resMatch[2]) summary.failed = Number.parseInt(resMatch[2], 10);
    if (resMatch[3]) summary.skipped = Number.parseInt(resMatch[3], 10);
  }

  // failures:
  //     auth::test_token
  const lastFailuresIdx = text.lastIndexOf("failures:");
  if (lastFailuresIdx !== -1) {
    const after = text.slice(lastFailuresIdx + "failures:".length);
    const endIdx = after.search(/\r?\ntest result:/i);
    const failuresBlock = endIdx !== -1 ? after.slice(0, endIdx) : after;
    const lines = failuresBlock.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (
        trimmed &&
        trimmed !== "failures:" &&
        !trimmed.startsWith("----") &&
        failures.length < 50
      ) {
        failures.push({
          name: trimmed,
          message: `Cargo test failure: ${trimmed}`,
        });
      }
    }
  }

  return { summary, failures, parser: "cargo test" };
}

/**
 * Parses TypeScript compiler (tsc) output.
 */
export function parseTscOutput(raw: string, exitCode?: number | null): ParsedCheckResult {
  const text = stripAnsi(raw);
  const failures: CheckFailure[] = [];

  // src/auth/token.ts(41,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.
  const tscRegex = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
  let m: RegExpExecArray | null = tscRegex.exec(text);
  while (m !== null && failures.length < 50) {
    const file = m[1]?.trim();
    const line = m[2] ? Number.parseInt(m[2], 10) : undefined;
    const code = m[4]?.trim();
    const msg = m[5]?.trim();
    failures.push({
      file,
      line,
      message: `${code ?? "TS error"}: ${msg ?? "Type check error"}`,
    });
    m = tscRegex.exec(text);
  }

  // Errors with no file location (config problems such as TS5058) and crashes.
  if (failures.length === 0) {
    const bare = /^error\s+(TS\d+):\s+(.+)$/gm;
    let b: RegExpExecArray | null = bare.exec(text);
    while (b !== null && failures.length < 50) {
      failures.push({ message: `${b[1]}: ${b[2]?.trim()}` });
      b = bare.exec(text);
    }
  }
  // A failed run with nothing parsed is still a failure, whatever the output looks like.
  if (failures.length === 0 && exitCode !== undefined && exitCode !== 0) {
    const last = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    failures.push({ message: last ?? `tsc exited with code ${exitCode}` });
  }

  const summary: CheckSummary = {
    errors: failures.length,
    failed: Math.max(failures.length, 0),
    passed: failures.length === 0 ? 1 : 0,
  };

  return { summary, failures, parser: "tsc" };
}

/**
 * Parses rustc / cargo check / cargo clippy diagnostics:
 *   error[E0308]: mismatched types
 *    --> src/main.rs:4:9
 */
export function parseRustcOutput(raw: string, exitCode?: number | null): ParsedCheckResult {
  const text = stripAnsi(raw);
  const failures: CheckFailure[] = [];
  const diag = /^(error|warning)(?:\[([A-Za-z0-9_]+)\])?:\s+(.+)\r?\n\s*-->\s+(.+?):(\d+):\d+/gm;
  let warnings = 0;
  let m: RegExpExecArray | null = diag.exec(text);
  while (m !== null) {
    if (m[1] === "warning") warnings++;
    else if (failures.length < 50) {
      failures.push({
        file: m[4],
        line: Number.parseInt(m[5] ?? "0", 10),
        message: `${m[2] ? `[${m[2]}] ` : ""}${m[3]?.trim()}`,
      });
    }
    m = diag.exec(text);
  }
  if (failures.length === 0 && exitCode !== undefined && exitCode !== 0) {
    const last = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    failures.push({ message: last ?? `cargo exited with code ${exitCode}` });
  }
  const summary: CheckSummary = {
    errors: failures.length,
    failed: failures.length,
    passed: failures.length === 0 ? 1 : 0,
    ...(warnings > 0 ? { skipped: 0 } : {}),
  };
  return { summary, failures, parser: "rustc" };
}

/**
 * Parses ESLint's default "stylish" output: a file header line followed by indented
 * "line:col  error  message  rule" rows. Paths may start with a Windows drive letter.
 */
function parseEslintStylish(text: string): CheckFailure[] {
  const failures: CheckFailure[] = [];
  let file: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (failures.length >= 50) break;
    const row = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}(\S+))?\s*$/.exec(line);
    if (row && file) {
      if (row[3] === "error") {
        failures.push({
          file,
          line: Number.parseInt(row[1] ?? "0", 10),
          message: `${row[5] ? `[${row[5]}] ` : ""}${row[4]?.trim()}`,
        });
      }
      continue;
    }
    if (/^\S/.test(line) && !/^\s*$/.test(line) && !/^[✖✔]/.test(line) && !/problems?/.test(line)) {
      file = line.trim();
    }
  }
  return failures;
}

/**
 * Parses ESLint or Biome JSON/CLI output.
 */
export function parseEslintBiomeOutput(raw: string): ParsedCheckResult {
  const text = stripAnsi(raw);
  const failures: CheckFailure[] = [];
  const summary: CheckSummary = {};

  // Try JSON output first if structured
  if (text.trim().startsWith("[") || text.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        // ESLint JSON array of files
        let totalErrors = 0;
        for (const fileItem of parsed) {
          const filePath = fileItem.filePath;
          const messages = fileItem.messages ?? [];
          for (const msg of messages) {
            totalErrors++;
            if (failures.length < 50) {
              failures.push({
                file: filePath,
                line: msg.line,
                message: `${msg.ruleId ? `[${msg.ruleId}] ` : ""}${msg.message}`,
              });
            }
          }
        }
        summary.errors = totalErrors;
        summary.failed = Math.max(totalErrors, 0);
        summary.passed = totalErrors === 0 ? 1 : 0;
        return { summary, failures, parser: "eslint" };
      }
    } catch {
      // not JSON, fallback to regex
    }
  }

  // Regex fallback: "5 problems (5 errors, 0 warnings)"
  const probMatch = /(\d+)\s+problems?\s*\((?:(\d+)\s+errors?)?(?:,\s*(\d+)\s+warnings?)?\)/i.exec(
    text,
  );
  if (probMatch) {
    const errors = probMatch[2] ? Number.parseInt(probMatch[2], 10) : 0;
    summary.errors = errors;
    summary.failed = Math.max(errors, 0);
  } else {
    const errMatch = /(\d+)\s+errors?/i.exec(text);
    if (errMatch?.[1]) {
      const errors = Number.parseInt(errMatch[1], 10);
      summary.errors = errors;
      summary.failed = errors;
    }
  }

  const stylish = parseEslintStylish(text);
  if (stylish.length > 0) {
    summary.errors ??= stylish.length;
    summary.failed ??= stylish.length;
    return { summary, failures: stylish, parser: "eslint" };
  }

  // Line regex: path:line:col - message (path may start with a drive letter, C:\src\a.ts)
  const lineRegex = /^((?:[A-Za-z]:)?[^\s:]+):(\d+):(?:\d+:)?\s*(.+)$/gm;
  let m: RegExpExecArray | null = lineRegex.exec(text);
  while (m !== null && failures.length < 50) {
    const file = m[1]?.trim();
    const line = m[2] ? Number.parseInt(m[2], 10) : undefined;
    const msg = m[3]?.trim();
    failures.push({
      file,
      line,
      message: msg ?? "Lint error",
    });
    m = lineRegex.exec(text);
  }

  return { summary, failures, parser: "eslint/biome" };
}

/**
 * Fallback generic parser based on exit code and raw output.
 */
export function parseGenericOutput(raw: string, exitCode: number | null): ParsedCheckResult {
  const text = stripAnsi(raw);
  const isOk = exitCode === 0;
  const summary: CheckSummary = {
    passed: isOk ? 1 : 0,
    failed: isOk ? 0 : 1,
  };

  const failures: CheckFailure[] = [];
  if (!isOk) {
    // Collect non-empty lines from the end as error context
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const errorLine = lines[lines.length - 1] || `Process exited with code ${exitCode}`;
    failures.push({
      message: errorLine,
    });
  }

  return { summary, failures, parser: "generic" };
}

/**
 * Auto-detects and parses check runner output using command hint or content matching.
 */
export function parseCheckOutput(
  raw: string,
  exitCode: number | null,
  runnerHint?: string,
): ParsedCheckResult {
  const hint = runnerHint?.toLowerCase() ?? "";

  if (hint.includes("vitest")) return parseVitestOutput(raw);
  if (hint.includes("jest")) return parseJestOutput(raw);
  if (hint.includes("node --test") || hint.includes("node:test")) return parseNodeTestOutput(raw);
  if (hint.includes("pytest")) return parsePytestOutput(raw);
  if (/\bgo test\b/.test(hint)) return parseGoTestOutput(raw);
  if (/\bcargo\s+(test|nextest)\b/.test(hint)) return parseCargoTestOutput(raw);
  if (/\b(cargo|rustc)\b/.test(hint)) return parseRustcOutput(raw, exitCode);
  if (hint.includes("tsc") || hint.includes("typecheck")) return parseTscOutput(raw, exitCode);
  if (hint.includes("eslint") || hint.includes("biome") || hint.includes("lint")) {
    return parseEslintBiomeOutput(raw);
  }

  // Heuristic inspection on raw content
  const clean = stripAnsi(raw);
  if (/vitest/i.test(clean) || /Tests\s+\d+\s+failed\s*\|/i.test(clean)) {
    return parseVitestOutput(raw);
  }
  if (
    /Tests:\s+.*(?:passed|failed|total)/i.test(clean) ||
    /FAIL\s+.*\.test\.[tj]sx?/i.test(clean)
  ) {
    return parseJestOutput(raw);
  }
  if (/# pass \d+/i.test(clean) && /# fail \d+/i.test(clean)) {
    return parseNodeTestOutput(raw);
  }
  if (/\b(?:passed|failed)\s+in\s+[0-9.]+s\b/i.test(clean) || /pytest/i.test(clean)) {
    return parsePytestOutput(raw);
  }
  if (/^--- (?:FAIL|PASS):/m.test(clean)) {
    return parseGoTestOutput(raw);
  }
  if (/test result:\s+(?:ok|FAILED)/i.test(clean)) {
    return parseCargoTestOutput(raw);
  }
  if (/error TS\d+:/i.test(clean)) {
    return parseTscOutput(raw, exitCode);
  }
  if (/problems? \(\d+ errors?/i.test(clean)) {
    return parseEslintBiomeOutput(raw);
  }

  return parseGenericOutput(raw, exitCode);
}
