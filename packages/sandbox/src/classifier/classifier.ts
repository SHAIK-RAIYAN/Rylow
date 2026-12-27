import * as path from "node:path";
import type { RiskLevel } from "@rylow/protocol";
import { isForbiddenEnvKey } from "../env-policy.js";
import { isProtectedPath, isSecretPath, isWithin } from "../path-jail.js";
import {
  BUILD_DEV_COMMANDS,
  DANGEROUS_SYSTEM_COMMANDS,
  NETWORK_COMMANDS,
  PACKAGE_MANAGERS,
  PRIVILEGE_COMMANDS,
  READ_ONLY_COMMANDS,
} from "./rules.js";
import {
  normalizeCommandName,
  PIPE_INTERPRETERS,
  type RawSubcommand,
  tokenizeCommand,
} from "./tokenizer.js";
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

/** Guards recursion through `cmd /c`, wrappers and `find -exec`. */
const MAX_DEPTH = 6;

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

const DELETE_COMMANDS = new Set(["rm", "rmdir", "rd", "del", "erase", "ri", "remove-item"]);

const WINDOWS_DESTRUCTIVE = new Set([
  "stop-computer",
  "restart-computer",
  "format-volume",
  "clear-disk",
  "initialize-disk",
  "remove-partition",
  "set-executionpolicy",
  "clear-content",
  "bcdedit",
  "diskpart",
  "shred",
]);

const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

/** git options (before the subcommand) that take a separate value. */
const GIT_VALUE_GLOBALS = new Set(["--git-dir", "--work-tree", "--namespace", "--exec-path"]);
/** `-c key=value` keys that can make git run an arbitrary program. */
const GIT_DANGEROUS_CONFIG =
  /(pager|fsmonitor|sshcommand|editor|alias\.|helper|hookspath|program|external|textconv|askpass|proxy|include|gpg|credential|\.command|\.clean|\.smudge|\.process|\.driver|ssh|exec)/i;

interface GitParts {
  sub: string;
  args: string[];
  dangerousConfig: boolean;
}

/** Skips git global options (-C dir, -c k=v, --git-dir=..., --work-tree=..., ...). */
function parseGit(argv: string[]): GitParts {
  let i = 1;
  let dangerousConfig = false;
  while (i < argv.length) {
    const a = argv[i] ?? "";
    if (a === "-C") {
      i += 2;
    } else if (a === "-c" || a === "--config-env") {
      // -c key=value and --config-env key=ENVVAR both set a config key; check the key.
      const key = (argv[i + 1] ?? "").split("=")[0] ?? "";
      if (GIT_DANGEROUS_CONFIG.test(key)) dangerousConfig = true;
      i += 2;
    } else if (a.startsWith("--config-env=")) {
      const key = a.slice("--config-env=".length).split("=")[0] ?? "";
      if (GIT_DANGEROUS_CONFIG.test(key)) dangerousConfig = true;
      i += 1;
    } else if (a === "--exec-path" || a.startsWith("--exec-path=")) {
      dangerousConfig = true; // points git at an arbitrary directory of helper programs
      i += a === "--exec-path" ? 2 : 1;
    } else if (GIT_VALUE_GLOBALS.has(a)) {
      i += 2;
    } else if (a.startsWith("-")) {
      i += 1; // --git-dir=x, --work-tree=x, --no-pager, -P, ...
    } else {
      break;
    }
  }
  return {
    sub: (argv[i] ?? "").toLowerCase(),
    args: argv.slice(i + 1),
    dangerousConfig,
  };
}

/** True when a short-flag cluster (e.g. -fd) contains any of `letters`. */
function hasShortFlag(args: string[], letters: string): boolean {
  return args.some(
    (a) => /^-[a-zA-Z]+$/.test(a) && [...a.slice(1)].some((ch) => letters.includes(ch)),
  );
}

function isDestructiveGit(argv: string[]): boolean {
  const { sub, args, dangerousConfig } = parseGit(argv);
  const lowerArgs = args.map((a) => a.toLowerCase());
  if (dangerousConfig) return true;
  if (sub === "push") return true; // always outward-facing
  if (sub === "reset" && lowerArgs.includes("--hard")) return true;
  if (sub === "clean") {
    return lowerArgs.includes("--force") || hasShortFlag(args, "f");
  }
  if (sub === "branch") {
    // -D (force delete), -M/-C (force move/copy), --force. Lowercase -d is a plain delete (R2).
    return (
      args.some((a) => /^-[a-zA-Z]*[DMC][a-zA-Z]*$/.test(a)) ||
      lowerArgs.includes("--force") ||
      (hasShortFlag(args, "d") && hasShortFlag(args, "f"))
    );
  }
  if (sub === "rebase" || sub === "filter-branch" || sub === "filter-repo") return true;
  if (sub === "checkout" || sub === "restore" || sub === "switch") {
    // Discarding the whole tree (`.`) or forcing is destructive; `checkout -- file` is R2.
    return (
      args.some((a) => a === "." || a === ":/" || a === "*") ||
      lowerArgs.includes("--force") ||
      lowerArgs.includes("--discard-changes") ||
      (sub !== "restore" && hasShortFlag(args, "f"))
    );
  }
  return false;
}

/** git subcommands that never modify anything (the R0 set). */
function isReadOnlyGit(argv: string[]): boolean {
  const { sub, args, dangerousConfig } = parseGit(argv);
  if (dangerousConfig) return false;
  if (sub === "branch") {
    // Listing only: no positional name, no create/delete/rename/upstream flags.
    const mutating =
      args.some((a) => /^-[a-zA-Z]*[dDmMcCfu][a-zA-Z]*$/.test(a)) ||
      args.some((a) =>
        /^--(delete|move|copy|force|set-upstream|set-upstream-to|unset-upstream|edit-description)/.test(
          a,
        ),
      );
    if (mutating) return false;
    const listing = args.some((a) =>
      /^(--list|-l|--show-current|-a|-r|-v|-vv|--all|--remotes|--contains|--no-contains|--merged|--no-merged|--points-at)/.test(
        a,
      ),
    );
    return args.length === 0 || listing;
  }
  if (sub === "diff" || sub === "log" || sub === "show") {
    // --output writes the diff to a file; --ext-diff/--textconv run configured programs;
    // --no-index reads arbitrary paths outside the repository.
    if (args.some((a) => /^--(output|ext-diff|textconv|no-index|exec)(=|$)/i.test(a))) {
      return false;
    }
  }
  return (
    sub === "status" ||
    sub === "diff" ||
    sub === "log" ||
    sub === "show" ||
    sub === "rev-parse" ||
    sub === "--version" ||
    sub === "version"
  );
}

/** find -delete, or -exec/-execdir/-ok running a destructive command. */
function findIsDestructive(argv: string[], depth: number): boolean {
  for (let i = 1; i < argv.length; i++) {
    const a = (argv[i] ?? "").toLowerCase();
    if (a === "-delete") return true;
    if (a === "-exec" || a === "-execdir" || a === "-ok" || a === "-okdir") {
      const inner: string[] = [];
      for (let k = i + 1; k < argv.length; k++) {
        const t = argv[k] ?? "";
        if (t === ";" || t === "\\;" || t === "+") break;
        inner.push(t);
      }
      const innerName = normalizeCommandName(inner[0] ?? "");
      if (DELETE_COMMANDS.has(innerName) || innerName === "shred" || innerName === "unlink") {
        return true;
      }
      if (inner.length > 0 && classifyInternal(inner, undefined, depth + 1).risk === "R3") {
        return true;
      }
    }
  }
  return false;
}

const CONTAINER_RUNTIMES = new Set(["docker", "podman", "nerdctl"]);

/**
 * docker/podman run|create|exec that mounts a host path outside the workspace, or asks for
 * host-level privileges, can modify the host while the inner command looks harmless.
 */
function containerEscapesWorkspace(cmd: string, argv: string[], workspaceRoot: string): boolean {
  if (!CONTAINER_RUNTIMES.has(cmd)) return false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? "";
    const lower = a.toLowerCase();
    if (
      lower === "--privileged" ||
      lower === "--pid=host" ||
      lower === "--net=host" ||
      lower === "--network=host" ||
      lower === "--cap-add" ||
      lower.startsWith("--cap-add=") ||
      lower === "--device" ||
      lower.startsWith("--device=") ||
      lower === "--security-opt" ||
      lower.startsWith("--security-opt=") ||
      lower === "--userns=host" ||
      lower === "--ipc=host" ||
      lower === "--uts=host"
    ) {
      return true;
    }
    // Space form: --network host, --net host, --pid host, --ipc host
    if (
      (lower === "--network" || lower === "--net" || lower === "--pid" || lower === "--ipc") &&
      (argv[i + 1] ?? "").toLowerCase() === "host"
    ) {
      return true;
    }
    let spec: string | undefined;
    if (a === "-v" || lower === "--volume" || lower === "--mount") {
      spec = argv[i + 1];
    } else if (lower.startsWith("--volume=") || lower.startsWith("--mount=")) {
      spec = a.slice(a.indexOf("=") + 1);
    } else if (/^-v=?./.test(a)) {
      spec = a.slice(a.startsWith("-v=") ? 3 : 2);
    }
    if (spec === undefined) continue;
    const m = /(?:^|,)(?:source|src)=([^,]+)/.exec(spec);
    const source = m?.[1] ?? spec.split(":")[0] ?? "";
    // Windows drive paths (C:\x:/c) keep their colon.
    const hostPath = /^[A-Za-z]$/.test(source) ? spec.slice(0, spec.indexOf(":", 2)) : source;
    const isPathLike = /^([/~.\\]|[A-Za-z]:)/.test(hostPath);
    if (!isPathLike) continue; // named volume
    if (
      hostPath.startsWith("~") ||
      (process.platform !== "win32" && isWindowsDriveOrUncPath(hostPath)) ||
      !isWithin(workspaceRoot, path.resolve(workspaceRoot, hostPath))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if a subcommand has destructive arguments.
 */
function isDestructiveCommand(cmd: string, argv: string[], depth: number): boolean {
  const c = cmd;
  const lowerArgs = argv.map((a) => a.toLowerCase());

  // rm / rmdir / rd / del / erase / ri / Remove-Item (all dialects). Flags are only matched
  // against tokens that start with "-" (or the cmd switches /s /q /f), so `rm my-file` is fine.
  if (DELETE_COMMANDS.has(c)) {
    return argv.slice(1).some((a, idx) => {
      const lower = lowerArgs[idx + 1] ?? "";
      if (a.startsWith("--")) {
        return lower === "--recursive" || lower === "--force";
      }
      if (a.startsWith("-")) {
        return /^-[a-zA-Z]*[rRf]/.test(a);
      }
      return lower === "/s" || lower === "/q" || lower === "/f";
    });
  }

  // Windows / PowerShell system-destructive cmdlets and tools
  if (WINDOWS_DESTRUCTIVE.has(c)) {
    return true;
  }
  if (c === "reg") {
    const sub = lowerArgs[1];
    return sub === "delete" || sub === "add" || sub === "import" || sub === "load";
  }
  if (c === "cipher") {
    return lowerArgs.some((a) => a.startsWith("/w"));
  }
  if (c === "start-process" || c === "saps") {
    return true; // spawns an arbitrary (possibly elevated) process outside classification
  }
  if (c === "find") {
    return findIsDestructive(argv, depth);
  }

  if (c === "git") {
    return isDestructiveGit(argv);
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
      return argv.slice(1).some((a) => a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a));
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
  const c = cmd;
  const lowerArgs = argv.map((a) => a.toLowerCase());

  if (c === "scp" || c === "rsync") {
    return true;
  }

  if (c === "curl") {
    // Case-sensitive: -d/-F/-T upload, -D dumps headers. Short flags may be clustered (-sd)
    // or carry an attached value (-dfoo, -Ffile=@x).
    return argv.slice(1).some((a) => {
      if (a.startsWith("--")) {
        return /^--(data|form|upload-file|json)(-[a-z]+)?(=|$)/i.test(a);
      }
      return curlShortUpload(a);
    });
  }

  if (c === "wget") {
    return lowerArgs.some((a) => /^--(post-data|post-file|body-data|body-file)(=|$)/.test(a));
  }

  if (c === "invoke-webrequest" || c === "iwr" || c === "invoke-restmethod" || c === "irm") {
    return lowerArgs.some((a) => a === "-infile" || a === "-body");
  }

  return false;
}

/**
 * Checks if package manager install has global or elevated flags.
 */
function isGlobalPackageInstall(cmd: string, argv: string[]): boolean {
  const c = cmd;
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
 * Checks if command executes dynamic code (inline interpreters, encoded commands).
 */
function isDynamicInterpreter(cmd: string, argv: string[]): boolean {
  const c = cmd;
  const args = argv.slice(1);
  const lowerArgs = args.map((a) => a.toLowerCase());

  if (
    c === "eval" ||
    c === "iex" ||
    c === "invoke-expression" ||
    c === "invoke-command" ||
    c === "icm" ||
    c === "start-job"
  ) {
    return true;
  }

  if (c === "node" || c === "nodejs" || c === "bun" || c === "deno") {
    if (
      lowerArgs.some(
        (a) => a === "-e" || a === "-p" || a === "-pe" || a === "--eval" || a === "--print",
      )
    ) {
      return true;
    }
  }

  if (c === "python" || c === "python3" || c === "py" || c === "perl" || c === "ruby") {
    // -c / -e / -E, alone or inside a flag cluster (python -Sc, perl -ne)
    if (args.some((a) => /^-[a-zA-Z]*[ceE][a-zA-Z]*$/.test(a))) return true;
  }
  if (c === "php" && lowerArgs.includes("-r")) {
    return true;
  }

  if (SHELL_INTERPRETERS.has(c)) {
    // -c, -lc, -ec ...: any flag cluster containing c means the inner string is dynamic input.
    if (args.some((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))) return true;
    if (lowerArgs.includes("--command")) return true;
  }

  if (c === "powershell" || c === "pwsh") {
    for (const a of lowerArgs) {
      if (a === "-") return true; // script read from stdin
      if (!a.startsWith("-") || a.length < 2) continue;
      if (a === "-ec") return true;
      // Any prefix of -EncodedCommand (-e, -en, -enc, ...) or -Command (-c, -co, ...)
      if ("-encodedcommand".startsWith(a)) return true;
      if ("-command".startsWith(a)) return true;
    }
  }

  return false;
}

interface Unwrapped {
  inner: string[];
  wrapper: string;
  floor: RiskLevel;
}

/** Per-wrapper option grammar. Unknown options make the parse ambiguous (rated R3). */
interface WrapperGrammar {
  /** Options without a value. */
  flags: ReadonlySet<string>;
  /** Options whose value is the next token (or attached: -n5, --unset=X). */
  valueFlags: ReadonlySet<string>;
  /** Options whose value is optional and always attached (xargs -i[R], -e[E], -l[N]). */
  attachedFlags?: ReadonlySet<string>;
}

const set = (...items: string[]): ReadonlySet<string> => new Set(items);

const WRAPPER_GRAMMAR: Record<string, WrapperGrammar> = {
  command: { flags: set("-p", "-v", "-V"), valueFlags: set() },
  builtin: { flags: set(), valueFlags: set() },
  env: {
    flags: set("-i", "-0", "-v", "--ignore-environment", "--null", "--debug"),
    valueFlags: set("-u", "--unset", "-C", "--chdir", "-P"),
  },
  xargs: {
    flags: set(
      "-0",
      "-r",
      "-t",
      "-p",
      "-x",
      "-o",
      "--null",
      "--no-run-if-empty",
      "--verbose",
      "--interactive",
      "--open-tty",
      "--exit",
    ),
    valueFlags: set("-I", "-n", "-P", "-s", "-d", "-a", "-E", "-L", "-J", "-R", "-S"),
    attachedFlags: set("-i", "-e", "-l"),
  },
  nohup: { flags: set(), valueFlags: set() },
  time: {
    flags: set("-p", "-v", "-a", "--portability", "--verbose", "--append"),
    valueFlags: set("-o", "-f", "--output", "--format"),
  },
  nice: { flags: set(), valueFlags: set("-n", "--adjustment") },
  exec: { flags: set("-c", "-l"), valueFlags: set("-a") },
  busybox: { flags: set(), valueFlags: set() },
  timeout: {
    flags: set("--foreground", "--preserve-status", "-v", "--verbose"),
    valueFlags: set("-s", "-k", "--signal", "--kill-after"),
  },
  stdbuf: { flags: set(), valueFlags: set("-i", "-o", "-e") },
  sudo: { flags: set(), valueFlags: set("-u", "-g", "-h", "-p", "-r", "-t", "-c", "-d") },
  doas: { flags: set(), valueFlags: set("-u", "-C") },
};

const WRAPPERS = new Set(Object.keys(WRAPPER_GRAMMAR));

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

/** Names assigned by NAME=value tokens. */
function assignmentNames(tokens: string[]): string[] {
  const names: string[] = [];
  for (const t of tokens) {
    const m = ASSIGNMENT.exec(t);
    if (m?.[1]) names.push(m[1]);
  }
  return names;
}

/** Code-loading variables (LD_PRELOAD, GIT_*, PATH, NODE_OPTIONS...) are R3; benign ones add no risk. */
function assignmentFloor(names: string[]): RiskLevel {
  if (names.length === 0) return "R0";
  return names.some(isForbiddenEnvKey) ? "R3" : "R0";
}

/** How a wrapper option is consumed, or null when the grammar does not know it. */
function wrapperOption(g: WrapperGrammar, name: string, a: string): "flag" | "value" | null {
  if (g.flags.has(a)) return "flag";
  if (g.valueFlags.has(a)) return "value";
  const eq = a.indexOf("=");
  if (a.startsWith("--") && eq > 0) {
    const key = a.slice(0, eq);
    if (g.valueFlags.has(key) || g.flags.has(key)) return "flag"; // --opt=value
  }
  if (/^-[A-Za-z]./.test(a)) {
    const short = a.slice(0, 2);
    if (g.attachedFlags?.has(short)) return "flag"; // -iREPL, -e5, -l2
    if (g.valueFlags.has(short)) return "flag"; // -n5, -P4
  }
  if ((name === "nice" || name === "xargs") && /^-\d+$/.test(a)) return "flag";
  return null;
}

/** Strips leading NAME=value assignments and wrapper commands (env, xargs, sudo, ...). */
function unwrapWrapper(argv: string[]): Unwrapped | null {
  let i = 0;
  while (i < argv.length && ASSIGNMENT.test(argv[i] ?? "")) i++;
  let floor: RiskLevel = assignmentFloor(assignmentNames(argv.slice(0, i)));
  const name = normalizeCommandName(argv[i] ?? "");
  if (!WRAPPERS.has(name)) {
    return i > 0 ? { inner: argv.slice(i), wrapper: "env-assignment", floor } : null;
  }
  const grammar = WRAPPER_GRAMMAR[name] ?? { flags: set(), valueFlags: set() };
  const privileged = name === "sudo" || name === "doas"; // always R3, grammar does not matter
  let ambiguous = false;
  let j = i + 1;
  while (j < argv.length) {
    const a = argv[j] ?? "";
    if (a === "--") {
      j++;
      break;
    }
    if (name === "env" && ASSIGNMENT.test(a)) {
      floor = maxRisk(floor, assignmentFloor(assignmentNames([a])));
      j++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      // env -S/--split-string runs a whole command line from one argument: not parsed here.
      if (name === "env" && (a.startsWith("-S") || a.startsWith("--split-string"))) {
        ambiguous = true;
        j = argv.length;
        break;
      }
      const kind = privileged
        ? grammar.valueFlags.has(a)
          ? "value"
          : "flag"
        : wrapperOption(grammar, name, a);
      if (kind === null) {
        ambiguous = true;
        j++;
        continue;
      }
      j += kind === "value" ? 2 : 1;
      continue;
    }
    break;
  }
  if (name === "timeout" && j < argv.length) j++; // DURATION
  if (name === "command") {
    const flags = argv.slice(i + 1, j);
    if (flags.includes("-v") || flags.includes("-V")) {
      return { inner: [], wrapper: "command-lookup", floor: "R0" };
    }
  }
  if (privileged || ambiguous) floor = maxRisk(floor, "R3");
  return { inner: argv.slice(j), wrapper: name, floor };
}

const ENV_MUTATION_PATTERNS: RegExp[] = [
  /(?:^|[\s;&|(])\$env:([A-Za-z_]\w*)\s*\+?=/i,
  /(?:^|[\s;&|(])(?:export|declare\s+-x|typeset\s+-x|setx?|setenv)\s+([A-Za-z_]\w*)/i,
  /(?:set|new|clear|remove)-item\s+(?:-path\s+)?env:([A-Za-z_]\w*)/i,
  /setenvironmentvariable\(\s*['"]([^'"]+)['"]/i,
];

/** Risk of a command line that sets environment variables in-line, or null when it does not. */
function envMutationRisk(raw: string): RiskLevel | null {
  let found = false;
  for (const re of ENV_MUTATION_PATTERNS) {
    const m = re.exec(raw);
    if (!m) continue;
    found = true;
    if (isForbiddenEnvKey(m[1] ?? "")) return "R3";
  }
  return found ? "R2" : null;
}

/** Read-only commands whose arguments are file paths worth jail-checking. */
const PATH_READERS = new Set([
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "rg",
  "grep",
  "diff",
  "ls",
  "dir",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "get-childitem",
  "gci",
  "test-path",
]);

const SECRET_NAME_SAMPLES = [
  ".env",
  ".env.local",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "credentials.json",
  "id_rsa",
  "id_ed25519",
  "server.pem",
  "server.key",
  "vault.kdbx",
];

/** True when a glob pattern could expand to a secret file name. */
function globMatchesSecretName(pattern: string): boolean {
  const base = pattern.split(/[\\/]/).pop() ?? "";
  if (!/[*?[]/.test(base)) return false;
  let re = "";
  for (let k = 0; k < base.length; k++) {
    const ch = base[k] ?? "";
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "[") re += "[";
    else if (ch === "]") re += "]";
    else re += ch.replace(/[.+^$(){}|\\]/g, "\\$&");
  }
  let rx: RegExp;
  try {
    rx = new RegExp(`^${re}$`, "i");
  } catch {
    return true;
  }
  // A leading wildcard does not match dotfiles in a shell unless the pattern starts with ".".
  const dotted = base.startsWith(".");
  return SECRET_NAME_SAMPLES.some((n) => (n.startsWith(".") && !dotted ? false : rx.test(n)));
}

/**
 * True when a read-only file command points outside the workspace or at a secret file
 * (including home shortcuts, variables and secret-name globs).
 */
const PATTERN_FIRST_COMMANDS = new Set(["grep", "rg", "select-string", "sls"]);

function readsOutsideOrSecret(argv: string[], workspaceRoot: string): boolean {
  const cmd = normalizeCommandName(argv[0] ?? "");
  // grep/rg/Select-String: the first positional is a pattern, not a path, unless -e/--regexp
  // supplies it; the value after -e/--regexp is a pattern too.
  let patternPending = PATTERN_FIRST_COMMANDS.has(cmd);
  const args = argv.slice(1);
  for (let idx = 0; idx < args.length; idx++) {
    const a = args[idx] ?? "";
    if (/^(-e|--regexp|-pattern)$/i.test(a)) {
      patternPending = false;
      idx++; // skip the pattern value
      continue;
    }
    if (a.startsWith("-") && a.length > 1) continue;
    if (a === "-" || a === "") continue;
    if (patternPending) {
      patternPending = false;
      continue;
    }
    if (a.includes("$") || /%[^%]+%/.test(a) || a.startsWith("~")) return true;
    if (process.platform !== "win32" && isWindowsDriveOrUncPath(a)) return true;
    if (globMatchesSecretName(a)) return true;
    const resolved = path.resolve(workspaceRoot, a);
    if (!isWithin(workspaceRoot, resolved) || isSecretPath(resolved)) return true;
  }
  return false;
}

/** Commands that write to a destination named in their arguments (no redirect needed). */
const WRITE_COMMANDS = new Set([
  "cp",
  "mv",
  "tee",
  "install",
  "ln",
  "touch",
  "mkdir",
  "set-content",
  "sc",
  "add-content",
  "ac",
  "out-file",
  "copy-item",
  "cpi",
  "copy",
  "move-item",
  "mi",
  "move",
  "new-item",
  "ni",
]);

/** True when a write command names a destination outside the workspace or a protected path. */
function writesOutsideOrProtected(argv: string[], workspaceRoot: string): boolean {
  for (const a of argv.slice(1)) {
    if (a.startsWith("-") && a.length > 1) continue;
    if (a === "" || a === "-") continue;
    if (a.includes("$") || /%[^%]+%/.test(a) || a.startsWith("~")) return true;
    if (process.platform !== "win32" && isWindowsDriveOrUncPath(a)) return true;
    const resolved = path.resolve(workspaceRoot, a);
    if (!isWithin(workspaceRoot, resolved) || isProtectedPath(resolved, workspaceRoot)) return true;
  }
  return false;
}

/** ripgrep options that run external programs (--pre, decompressors, hostname). */
function rgRunsPrograms(argv: string[]): boolean {
  return argv.slice(1).some((a) => {
    const l = a.toLowerCase();
    return (
      l === "--pre" ||
      l.startsWith("--pre=") ||
      l === "--pre-glob" ||
      l.startsWith("--pre-glob=") ||
      l === "--search-zip" ||
      l === "--hostname-bin" ||
      l.startsWith("--hostname-bin=") ||
      (/^-[a-zA-Z]+$/.test(a) && a.includes("z"))
    );
  });
}

/** True when a path uses a Windows drive prefix (C:\...) or UNC prefix (\\server\...). */
function isWindowsDriveOrUncPath(p: string): boolean {
  return /^[A-Za-z]:/.test(p) || p.startsWith("\\\\") || p.startsWith("//");
}

/**
 * Checks whether a parsed redirection target stays safely inside the workspace root,
 * accounting for Windows drive/UNC paths on POSIX hosts, home shortcuts, and env vars.
 */
function isRedirectTargetInJail(workspaceRoot: string, target: string): boolean {
  if (target === "~" || target.startsWith("~/") || target.startsWith("~\\")) {
    return false;
  }
  if (target.includes("$") || /^%[^%]+%/.test(target)) {
    return false;
  }
  if (process.platform !== "win32" && isWindowsDriveOrUncPath(target)) {
    return false;
  }
  return isWithin(workspaceRoot, target);
}

/** Redirect targets that discard output; they never write a real file. */
function isHarmlessRedirectTarget(target: string): boolean {
  const t = target.toLowerCase();
  return t === "/dev/null" || t === "nul" || t === "nul:" || t === "$null";
}

/**
 * Classifies a single parsed subcommand.
 */
function classifySingle(
  sub: RawSubcommand,
  workspaceRoot: string,
  options: ClassifierOptions | undefined,
  depth: number,
): {
  cmd: ClassifiedSimpleCommand;
  flags: ClassifierFlag[];
  explanationPart?: string;
} {
  const argv = sub.argv;
  const raw = sub.raw;
  const flags: ClassifierFlag[] = [];

  if (depth > MAX_DEPTH) {
    flags.push("destructive");
    return {
      cmd: { argv, raw, risk: "R3", class: "unparseable", redirects: [] },
      flags,
      explanationPart: "Command nesting too deep to classify",
    };
  }

  // Evaluate redirects (done first so it also applies to redirect-only subcommands)
  const checkedRedirects: RedirectTarget[] = [];
  let redirectRisk: RiskLevel = "R0";

  for (const r of sub.redirects) {
    if (r.op === "<<" || r.op === "<<<") {
      continue;
    }
    if (isHarmlessRedirectTarget(r.target)) {
      continue;
    }
    const isTargetInJail = isRedirectTargetInJail(workspaceRoot, r.target);
    checkedRedirects.push({
      op: r.op,
      target: r.target,
      inJail: isTargetInJail,
    });

    if (!isTargetInJail) {
      redirectRisk = "R3";
      flags.push("outside-jail");
    } else if (isProtectedPath(path.resolve(workspaceRoot, r.target), workspaceRoot)) {
      // .git, .rylow settings/skills/commands/credentials: repository control files
      redirectRisk = "R3";
      flags.push("outside-jail");
    } else {
      // Writing to file inside workspace makes an R0 command at least R2
      redirectRisk = maxRisk(redirectRisk, "R2");
    }
  }

  if (argv.length === 0) {
    return {
      cmd: {
        argv: [],
        raw,
        risk: redirectRisk,
        class: "empty",
        redirects: checkedRedirects,
      },
      flags,
    };
  }

  // Wrapper commands and NAME=value prefixes: classify what actually runs.
  const unwrapped = unwrapWrapper(argv);
  if (unwrapped) {
    let risk: RiskLevel = unwrapped.floor;
    let explanationPart: string | undefined;
    let wrapperClass = unwrapped.wrapper;
    if (unwrapped.inner.length === 0) {
      // Bare wrapper (e.g. `env` dumps the environment, `sudo` alone): never below R2.
      risk = maxRisk(risk, unwrapped.wrapper === "command-lookup" ? "R0" : "R2");
    } else {
      const innerSub: RawSubcommand = { ...sub, argv: unwrapped.inner, redirects: [] };
      const innerRes = classifySingle(innerSub, workspaceRoot, options, depth + 1);
      risk = maxRisk(risk, innerRes.cmd.risk);
      for (const f of innerRes.flags) flags.push(f);
      explanationPart = innerRes.explanationPart;
      wrapperClass = `${unwrapped.wrapper}:${innerRes.cmd.class}`;
    }
    if (unwrapped.wrapper === "sudo" || unwrapped.wrapper === "doas") {
      flags.push("privilege");
      explanationPart = `Privilege escalation command '${unwrapped.wrapper}'`;
    } else if (unwrapped.floor === "R3") {
      flags.push("interpreter");
      explanationPart = "Environment override or wrapper options that can load or run other code";
    }
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk(risk, redirectRisk),
        class: wrapperClass,
        redirects: checkedRedirects,
      },
      flags,
      ...(explanationPart ? { explanationPart } : {}),
    };
  }

  // Setting environment variables in-line ($env:X=..., export X=..., Set-Item env:X, ...).
  const envMutation = envMutationRisk(raw);
  if (envMutation) {
    if (envMutation === "R3") flags.push("interpreter");
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk(envMutation, redirectRisk),
        class: "env-override",
        redirects: checkedRedirects,
      },
      flags,
      ...(envMutation === "R3"
        ? { explanationPart: "Sets an environment variable that can load or run other code" }
        : {}),
    };
  }

  const binary = argv[0] ?? "";
  const baseName = normalizeCommandName(binary);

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
  if (
    isDestructiveCommand(baseName, argv, depth) ||
    containerEscapesWorkspace(baseName, argv, workspaceRoot)
  ) {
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

  // 3. Dynamic interpreters (R3), including shells fed a script on stdin (`bash < x`)
  const stdinToShell =
    (SHELL_INTERPRETERS.has(baseName) || baseName === "pwsh" || baseName === "powershell") &&
    sub.redirects.some((r) => r.op.startsWith("<"));
  if (isDynamicInterpreter(baseName, argv) || stdinToShell) {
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

  // 3b. cmd /c <inner>: classify the inner command line; bare cmd is an interactive shell.
  if (baseName === "cmd") {
    const idx = argv.findIndex((a) => /^\/[ck]$/i.test(a));
    if (idx < 0) {
      flags.push("interpreter");
      return {
        cmd: { argv, raw, risk: "R3", class: "interpreter", redirects: checkedRedirects },
        flags,
        explanationPart: "cmd without /c starts an interactive or opaque shell",
      };
    }
    const innerCmd = argv.slice(idx + 1).join(" ");
    const innerRes = classifyInternal(innerCmd, options, depth + 1);
    for (const f of innerRes.flags) flags.push(f);
    return {
      cmd: {
        argv,
        raw,
        risk: maxRisk(innerRes.risk, redirectRisk),
        class: `cmd:${innerRes.commands[0]?.class ?? "unparseable"}`,
        redirects: checkedRedirects,
      },
      flags,
      ...(innerRes.risk === "R3" ? { explanationPart: innerRes.explanation } : {}),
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

  // 5. Version queries (e.g. `node -v`, `npm --version`): only the exact two-token form.
  const isVersionQuery =
    argv.length === 2 && ["--version", "-v", "-V", "version"].includes(argv[1] ?? "");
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
    if (baseName === "rg" && rgRunsPrograms(argv)) {
      flags.push("interpreter");
      return {
        cmd: { argv, raw, risk: "R3", class: "interpreter", redirects: checkedRedirects },
        flags,
        explanationPart: "ripgrep option that runs an external program",
      };
    }
    if (PATH_READERS.has(baseName) && readsOutsideOrSecret(argv, workspaceRoot)) {
      flags.push("outside-jail");
      return {
        cmd: {
          argv,
          raw,
          risk: maxRisk("R2", redirectRisk),
          class: "read-outside",
          redirects: checkedRedirects,
        },
        flags,
        explanationPart: `'${baseName}' reads outside the workspace or a secret file`,
      };
    }
    // If git, ensure it's not a modifying git command
    if (baseName === "git") {
      if (isReadOnlyGit(argv)) {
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

  // 8b. Commands that write to named destinations: outside the workspace or onto protected
  // paths is R3, like the same write through a redirection.
  if (WRITE_COMMANDS.has(baseName) && writesOutsideOrProtected(argv, workspaceRoot)) {
    flags.push("outside-jail");
    return {
      cmd: { argv, raw, risk: "R3", class: "write-outside", redirects: checkedRedirects },
      flags,
      explanationPart: `'${baseName}' writes outside the workspace or to a protected path`,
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

/** The first argv element of each pipeline stage after unwrapping env/xargs/etc. */
function effectiveCommandName(argv: string[]): string {
  let cur = argv;
  for (let n = 0; n < MAX_DEPTH; n++) {
    const un = unwrapWrapper(cur);
    if (!un) break;
    cur = un.inner;
  }
  return normalizeCommandName(cur[0] ?? "");
}

/**
 * Classifies an entire command line string or argv array.
 */
export function classifyCommand(
  command: string | string[],
  options?: ClassifierOptions,
): CommandAnalysis {
  const analysis = classifyInternal(command, options, 0);
  const envKeys = Object.keys(options?.env ?? {});
  if (envKeys.length === 0) return analysis;
  // Model-supplied env: a code-loading key is R3 (the runner refuses it anyway); any other
  // override is at least R2, so a "read-only" command with env never runs unprompted.
  const forbidden = envKeys.filter(isForbiddenEnvKey);
  const floor: RiskLevel = forbidden.length > 0 ? "R3" : "R2";
  if (RISK_PRECEDENCE[analysis.risk] >= RISK_PRECEDENCE[floor]) return analysis;
  const flags = new Set(analysis.flags);
  if (floor === "R3") flags.add("interpreter");
  return {
    ...analysis,
    risk: floor,
    flags: Array.from(flags),
    explanation:
      floor === "R3"
        ? `Sets env that can load or run other code: ${forbidden.join(", ")}`
        : "Runs with extra environment variables",
  };
}

function classifyInternal(
  command: string | string[],
  options: ClassifierOptions | undefined,
  depth: number,
): CommandAnalysis {
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : process.cwd();

  if (depth > MAX_DEPTH) {
    return {
      dialect: "bash",
      commands: [],
      risk: "R3",
      parseOk: false,
      flags: ["destructive"],
      explanation: "Command nesting too deep to classify",
    };
  }

  if (Array.isArray(command)) {
    const dialect = options?.dialect && options.dialect !== "auto" ? options.dialect : "bash";
    const sub: RawSubcommand = {
      argv: command,
      raw: command.join(" "),
      pipeToNext: false,
      redirects: [],
    };
    const { cmd, flags, explanationPart } = classifySingle(sub, workspaceRoot, options, depth);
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
  const tokenizeRes = tokenizeCommand(command, dialect);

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

  // Command / process substitution and subshells hide commands from the tokenizer.
  if (tokenizeRes.hasSubshellOrSubstitution) {
    allFlags.add("interpreter");
    const bodies = tokenizeRes.substitutionBodies ?? [];
    if (tokenizeRes.opaqueBlock || tokenizeRes.substitutionsOk === false || bodies.length === 0) {
      overallRisk = "R3";
      explanations.push("Command substitution, subshell or script block hides executed commands");
    } else {
      // The inner commands are classified: the substitution itself asks (R2); it is R3 when an
      // inner command is R3 or writes through a redirection.
      overallRisk = "R2";
      for (const body of bodies) {
        const inner = classifyInternal(body, options, depth + 1);
        if (
          !inner.parseOk ||
          inner.risk === "R3" ||
          inner.commands.some((c) => c.redirects.length > 0)
        ) {
          overallRisk = "R3";
          explanations.push("A command substitution runs a dangerous or redirecting command");
        } else {
          overallRisk = maxRisk(overallRisk, inner.risk);
        }
        for (const f of inner.flags) allFlags.add(f);
      }
      if (overallRisk !== "R3") explanations.push("Command substitution runs another command");
    }
  }

  // Check if pipeline feeds an interpreter (e.g. curl ... | sh, also via env/xargs wrappers)
  const subs = tokenizeRes.subcommands;
  let pipedToInterpreter = tokenizeRes.pipedToInterpreter === true;
  for (let idx = 0; idx < subs.length - 1 && !pipedToInterpreter; idx++) {
    const next = subs[idx + 1];
    if (subs[idx]?.pipeToNext && next && PIPE_INTERPRETERS.has(effectiveCommandName(next.argv))) {
      pipedToInterpreter = true;
    }
  }
  if (pipedToInterpreter) {
    allFlags.add("interpreter");
    allFlags.add("network");
    overallRisk = "R3";
    explanations.push("Pipeline streams content into a shell interpreter");
  }

  for (const sub of subs) {
    const { cmd, flags, explanationPart } = classifySingle(sub, workspaceRoot, options, depth);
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

/** curl short options that take a value; what follows them in the same token is that value. */
const CURL_VALUE_LETTERS = new Set("uHoAeXxwbcmKEQryYzCSVU".split(""));

/** True when a short-option token (-sd, -dfoo, -Ffile=@x, -T file) is an upload; -D is not. */
function curlShortUpload(token: string): boolean {
  if (!/^-[A-Za-z]/.test(token)) return false;
  for (const ch of token.slice(1)) {
    if (ch === "d" || ch === "F" || ch === "T") return true;
    if (CURL_VALUE_LETTERS.has(ch)) return false;
  }
  return false;
}
