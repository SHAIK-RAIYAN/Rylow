import * as path from "node:path";
import type { RiskLevel } from "@rylow/protocol";
import { isWithin } from "../path-jail.js";
import {
  BUILD_DEV_COMMANDS,
  DANGEROUS_SYSTEM_COMMANDS,
  NETWORK_COMMANDS,
  PACKAGE_MANAGERS,
  PRIVILEGE_COMMANDS,
  READ_ONLY_COMMANDS,
} from "./rules.js";
import { type RawSubcommand, tokenizeCommand } from "./tokenizer.js";
import type {
  ClassifiedSimpleCommand,
  ClassifierFlag,
  ClassifierOptions,
  CommandAnalysis,
  RedirectTarget,
  ShellDialect,
} from "./types.js";

const RISK_PRECEDENCE: Record<RiskLevel, number> = {
  R0: 0,
  R1: 1,
  R2: 2,
  R3: 3,
};

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_PRECEDENCE[a] >= RISK_PRECEDENCE[b] ? a : b;
}

export function detectDialect(commandStr: string, options?: ClassifierOptions): ShellDialect {
  if (options?.dialect && options.dialect !== "auto") {
    return options.dialect;
  }

  const isWindows = process.platform === "win32";
  if (!isWindows) {
    return "bash";
  }

  // Windows heuristics
  const lower = commandStr.toLowerCase();
  if (
    lower.startsWith("cmd ") ||
    lower.startsWith("cmd.exe") ||
    lower.includes("dir ") ||
    lower.includes("del ") ||
    lower.includes("%path%") ||
    lower.includes("%userprofile%")
  ) {
    return "cmd";
  }

  return "pwsh";
}

/**
 * Checks if a subcommand has destructive arguments.
 */
function isDestructiveCommand(cmd: string, argv: string[]): boolean {
  const c = cmd.toLowerCase();
  const lowerArgs = argv.map((a) => a.toLowerCase());

  // rm -rf / rm -r / rm -f
  if (c === "rm") {
    return lowerArgs.some(
      (a) =>
        a.includes("-r") || a.includes("-f") || a.includes("--recursive") || a.includes("--force"),
    );
  }

  // rmdir /s
  if (c === "rmdir") {
    return lowerArgs.includes("/s") || lowerArgs.includes("-recurse") || lowerArgs.includes("-r");
  }

  // del /s /q /f
  if (c === "del" || c === "erase") {
    return lowerArgs.includes("/s") || lowerArgs.includes("/q") || lowerArgs.includes("/f");
  }

  // PowerShell Remove-Item -Recurse / -Force
  if (c === "remove-item" || c === "ri" || c === "rmdir") {
    return (
      lowerArgs.includes("-recurse") ||
      lowerArgs.includes("-r") ||
      lowerArgs.includes("-force") ||
      lowerArgs.includes("-f")
    );
  }

  // git reset --hard, clean -f, push, branch -D, rebase, checkout -- .
  if (c === "git") {
    const sub = lowerArgs[1];
    if (sub === "push") {
      return true; // git push is always R3
    }
    if (sub === "reset" && lowerArgs.includes("--hard")) {
      return true;
    }
    if (sub === "clean" && lowerArgs.some((a) => a.startsWith("-f"))) {
      return true;
    }
    if (sub === "branch" && (lowerArgs.includes("-d") || lowerArgs.includes("-d"))) {
      return true;
    }
    if (sub === "rebase" || sub === "filter-branch" || sub === "filter-repo") {
      return true;
    }
    if (
      (sub === "checkout" || sub === "restore") &&
      lowerArgs.some((a) => a === "." || a === "--")
    ) {
      return true;
    }
  }

  // npm publish / unpublish
  if (c === "npm" || c === "pnpm" || c === "yarn") {
    const sub = lowerArgs[1];
    if (sub === "publish" || sub === "unpublish") {
      return true;
    }
  }

  // Vercel outward-facing deploys and destructive commands (R3 per GITHUB_VERCEL_WEB.md §2)
  if (c === "vercel" || c === "vc") {
    if (lowerArgs.includes("deploy") || lowerArgs.includes("--prod")) {
      return true; // Deploys are always outward-facing (R3)
    }
    if (lowerArgs.includes("rm") || lowerArgs.includes("remove")) {
      return true;
    }
    if (lowerArgs.includes("env") && (lowerArgs.includes("rm") || lowerArgs.includes("remove"))) {
      return true;
    }
    if (
      lowerArgs.includes("domains") &&
      (lowerArgs.includes("rm") || lowerArgs.includes("remove"))
    ) {
      return true;
    }
  }

  // dd, mkfs, format, diskpart
  if (DANGEROUS_SYSTEM_COMMANDS.has(c)) {
    if (c === "chmod" || c === "chown") {
      return lowerArgs.some((a) => a === "-r" || a === "--recursive");
    }
    return true;
  }

  // SQL DROP, TRUNCATE, DELETE FROM
  if (c === "psql" || c === "mysql" || c === "sqlite3") {
    const query = argv.join(" ").toUpperCase();
    if (query.includes("DROP ") || query.includes("TRUNCATE ") || query.includes("DELETE FROM ")) {
      return true;
    }
  }

  return false;
}

/**
 * Checks if network command has file upload flags.
 */
function isNetworkUpload(cmd: string, argv: string[]): boolean {
  const c = cmd.toLowerCase();
  const lowerArgs = argv.map((a) => a.toLowerCase());

  if (c === "scp" || c === "rsync") {
    return true;
  }

  if (c === "curl" || c === "curl.exe") {
    return lowerArgs.some(
      (a) =>
        a === "-d" ||
        a.startsWith("-d@") ||
        a === "--data" ||
        a.startsWith("--data-") ||
        a === "-f" ||
        a === "--form" ||
        a === "-t" ||
        a === "--upload-file",
    );
  }

  return false;
}

/**
 * Checks if package manager install has global or elevated flags.
 */
function isGlobalPackageInstall(cmd: string, argv: string[]): boolean {
  const c = cmd.toLowerCase();
  const lowerArgs = argv.map((a) => a.toLowerCase());

  if (c === "npm" || c === "pnpm" || c === "yarn") {
    const isInstall =
      lowerArgs.includes("install") || lowerArgs.includes("i") || lowerArgs.includes("add");
    const isGlobal = lowerArgs.includes("-g") || lowerArgs.includes("--global");
    return isInstall && isGlobal;
  }

  if (c === "pip" || c === "pip3") {
    return lowerArgs.includes("--user") && lowerArgs.includes("install");
  }

  if (c === "brew" || c === "apt" || c === "apt-get" || c === "winget") {
    return lowerArgs.includes("install");
  }

  return false;
}

/**
 * Checks if command executes dynamic code.
 */
function isDynamicInterpreter(cmd: string, argv: string[]): boolean {
  const c = cmd.toLowerCase();
  const lowerArgs = argv.map((a) => a.toLowerCase());

  if (c === "eval" || c === "iex" || c === "invoke-expression") {
    return true;
  }

  if (c === "node" && (lowerArgs.includes("-e") || lowerArgs.includes("--eval"))) {
    return true;
  }

  if (c === "python" || c === "python3" || c === "py") {
    if (lowerArgs.includes("-c")) return true;
  }

  if (c === "sh" || c === "bash" || c === "zsh") {
    if (lowerArgs.includes("-c")) return true;
  }

  if (c === "powershell" || c === "pwsh") {
    if (lowerArgs.includes("-command") || lowerArgs.includes("-c")) return true;
  }

  return false;
}

/**
 * Classifies a single parsed subcommand.
 */
function classifySingle(
  sub: RawSubcommand,
  workspaceRoot: string,
  options?: ClassifierOptions,
): {
  cmd: ClassifiedSimpleCommand;
  flags: ClassifierFlag[];
  explanationPart?: string;
} {
  const argv = sub.argv;
  const raw = sub.raw;
  const flags: ClassifierFlag[] = [];

  if (argv.length === 0) {
    return {
      cmd: {
        argv: [],
        raw,
        risk: "R0",
        class: "empty",
        redirects: [],
      },
      flags,
    };
  }

  const binary = argv[0] ?? "";
  const baseName = path.basename(binary).toLowerCase();

  // Evaluate redirects
  const checkedRedirects: RedirectTarget[] = [];
  let redirectRisk: RiskLevel = "R0";

  for (const r of sub.redirects) {
    const isTargetInJail = isWithin(workspaceRoot, r.target);
    checkedRedirects.push({
      op: r.op,
      target: r.target,
      inJail: isTargetInJail,
    });

    if (!isTargetInJail) {
      redirectRisk = "R3";
      flags.push("outside-jail");
    } else {
      // Writing to file inside workspace makes an R0 command at least R2
      redirectRisk = maxRisk(redirectRisk, "R2");
    }
  }

  // Safe overrides from settings
  if (options?.safeCommands?.includes(baseName)) {
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R0", redirectRisk),
        class: "safe-override",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // Dangerous overrides from settings
  if (options?.dangerousCommands?.includes(baseName)) {
    flags.push("destructive");
    return {
      cmd: {
        argv,
        raw,
        risk: "R3",
        class: "dangerous-override",
        redirects: checkedRedirects,
      },
      flags,
      explanationPart: `Command '${baseName}' is configured as dangerous`,
    };
  }

  // 1. Privilege commands (R3)
  if (PRIVILEGE_COMMANDS.has(baseName)) {
    flags.push("privilege");
    return {
      cmd: {
        argv,
        raw,
        risk: "R3",
        class: "privilege",
        redirects: checkedRedirects,
      },
      flags,
      explanationPart: `Privilege escalation command '${baseName}'`,
    };
  }

  // 2. Destructive commands (R3)
  if (isDestructiveCommand(baseName, argv)) {
    flags.push("destructive");
    return {
      cmd: {
        argv,
        raw,
        risk: "R3",
        class: "destructive",
        redirects: checkedRedirects,
      },
      flags,
      explanationPart: `Destructive operation '${baseName}'`,
    };
  }

  // 3. Dynamic interpreters (R3)
  if (isDynamicInterpreter(baseName, argv)) {
    flags.push("interpreter");
    return {
      cmd: {
        argv,
        raw,
        risk: "R3",
        class: "interpreter",
        redirects: checkedRedirects,
      },
      flags,
      explanationPart: `Interpreter executing dynamic input '${baseName}'`,
    };
  }

  // 4. Global package install (R3)
  if (isGlobalPackageInstall(baseName, argv)) {
    flags.push("global-install");
    return {
      cmd: {
        argv,
        raw,
        risk: "R3",
        class: "package-install",
        redirects: checkedRedirects,
      },
      flags,
      explanationPart: `Global package installation with '${baseName}'`,
    };
  }

  // 5. Version checks for dev binaries (e.g. node -v, npm --version, python --version)
  const isVersionQuery = argv
    .slice(1)
    .some((a) => a === "--version" || a === "-v" || a === "-V" || a === "version");
  if (isVersionQuery) {
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R0", redirectRisk),
        class: "read-only",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // 6. Network commands (R2 or R3 on upload)
  if (NETWORK_COMMANDS.has(baseName)) {
    flags.push("network");
    if (isNetworkUpload(baseName, argv)) {
      flags.push("destructive");
      return {
        cmd: {
          argv,
          raw,
          risk: "R3",
          class: "network",
          redirects: checkedRedirects,
        },
        flags,
        explanationPart: `Network upload operation with '${baseName}'`,
      };
    }
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R2", redirectRisk),
        class: "network",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // 6. Package installs (R2)
  if (PACKAGE_MANAGERS.has(baseName)) {
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R2", redirectRisk),
        class: "package-install",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // 7. Known build/dev tools (R2)
  if (BUILD_DEV_COMMANDS.has(baseName)) {
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R2", redirectRisk),
        class: "build",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // 8. Known read-only commands (R0*)
  if (READ_ONLY_COMMANDS.has(baseName)) {
    // If git, ensure it's not a modifying git command
    if (baseName === "git") {
      const sub = (argv[1] ?? "").toLowerCase();
      if (
        sub === "status" ||
        sub === "diff" ||
        sub === "log" ||
        sub === "show" ||
        sub === "branch" ||
        sub === "rev-parse" ||
        sub === "--version" ||
        sub === "version"
      ) {
        return {
          cmd: {
            argv,
            raw,
            risk: maxRisk("R0", redirectRisk),
            class: "read-only",
            redirects: checkedRedirects,
          },
          flags,
        };
      }
      // Non-read-only git -> R2
      return {
        cmd: {
          argv,
          raw,
          risk: maxRisk("R2", redirectRisk),
          class: "git",
          redirects: checkedRedirects,
        },
        flags,
      };
    }

    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk("R0", redirectRisk),
        class: "read-only",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // 9. Unknown command -> default R2 (or R3 if redirection outside jail)
  return {
    cmd: {
      argv,
      raw,
      risk: maxRisk("R2", redirectRisk),
      class: "unknown",
      redirects: checkedRedirects,
    },
    flags,
  };
}

/**
 * Classifies an entire command line string or argv array.
 */
export function classifyCommand(
  command: string | string[],
  options?: ClassifierOptions,
): CommandAnalysis {
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : process.cwd();

  if (Array.isArray(command)) {
    const dialect = options?.dialect && options.dialect !== "auto" ? options.dialect : "bash";
    const sub: RawSubcommand = {
      argv: command,
      raw: command.join(" "),
      pipeToNext: false,
      redirects: [],
    };
    const { cmd, flags, explanationPart } = classifySingle(sub, workspaceRoot, options);
    return {
      dialect,
      commands: [cmd],
      risk: cmd.risk,
      parseOk: true,
      flags,
      explanation: explanationPart || `Spawn direct command '${command[0]}'`,
    };
  }

  const dialect = detectDialect(command, options);
  const tokenizeRes = tokenizeCommand(command);

  // If unparseable -> R3 immediately
  if (!tokenizeRes.ok || tokenizeRes.subcommands.length === 0) {
    return {
      dialect,
      commands: [],
      risk: "R3",
      parseOk: false,
      flags: ["destructive"],
      explanation: `Unparseable or high-risk dynamic command string: ${tokenizeRes.unparseableReason || "syntax error"}`,
    };
  }

  const classifiedCommands: ClassifiedSimpleCommand[] = [];
  const allFlags = new Set<ClassifierFlag>();
  const explanations: string[] = [];
  let overallRisk: RiskLevel = "R0";

  // Check if pipeline feeds an interpreter (e.g. curl ... | sh)
  if (tokenizeRes.pipedToInterpreter) {
    allFlags.add("interpreter");
    allFlags.add("network");
    overallRisk = "R3";
    explanations.push("Pipeline streams content into a shell interpreter");
  }

  for (const sub of tokenizeRes.subcommands) {
    const { cmd, flags, explanationPart } = classifySingle(sub, workspaceRoot, options);
    classifiedCommands.push(cmd);
    overallRisk = maxRisk(overallRisk, cmd.risk);
    for (const f of flags) {
      allFlags.add(f);
    }
    if (explanationPart) {
      explanations.push(explanationPart);
    }
  }

  const explanation =
    explanations.length > 0
      ? explanations.join("; ")
      : `${classifiedCommands.length} command(s) classified as ${overallRisk}`;

  return {
    dialect,
    commands: classifiedCommands,
    risk: overallRisk,
    parseOk: true,
    flags: Array.from(allFlags),
    explanation,
  };
}
