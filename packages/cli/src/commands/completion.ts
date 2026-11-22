import { defaultModelCatalog, defaultRegistry } from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import type { DoctorIO } from "./doctor.js";

export const SUPPORTED_SHELLS = ["bash", "zsh", "fish", "powershell"] as const;
export type SupportedShell = (typeof SUPPORTED_SHELLS)[number];

export interface CommandSpec {
  name: string;
  description: string;
  subcommands?: string[] | undefined;
  flags?: string[] | undefined;
}

export const COMMAND_REGISTRY: Record<string, CommandSpec> = {
  agents: {
    name: "agents",
    description: "Monitor and manage subagents",
    subcommands: ["list", "cancel"],
  },
  auth: {
    name: "auth",
    description: "Manage credentials and API keys",
    subcommands: ["status", "login", "logout"],
    flags: ["--json"],
  },
  doctor: {
    name: "doctor",
    description: "Probe terminal capabilities and system diagnostics",
    flags: ["--json"],
  },
  provider: {
    name: "provider",
    description: "Inspect and manage AI LLM providers and endpoints",
    subcommands: ["list", "show", "test", "add", "remove"],
    flags: ["--json", "--allow-paid", "--model", "--family", "--base-url", "--api-key-env"],
  },
  model: {
    name: "model",
    description: "Inspect, select, and refresh AI model catalog",
    subcommands: ["list", "info", "set", "refresh"],
    flags: ["--json", "--provider", "--role", "--free", "--force", "--offline"],
  },
  resume: {
    name: "resume",
    description: "Resume previous session",
    flags: ["--json"],
  },
  run: {
    name: "run",
    description: "Run coding agent in headless or interactive mode",
    flags: ["-p", "--json", "--yes", "--mode", "--model", "--plain"],
  },
  config: {
    name: "config",
    description: "Manage Rylow settings and configurations",
    subcommands: ["get", "set", "unset", "edit", "path", "validate"],
    flags: ["--scope", "--explain"],
  },
  theme: {
    name: "theme",
    description: "Configure and preview terminal UI themes",
    subcommands: ["list", "set", "import", "export", "preview"],
  },
  skills: {
    name: "skills",
    description: "Manage Agent Skills",
    subcommands: ["list", "install", "remove", "update", "trust", "validate"],
    flags: ["--scope"],
  },
  mcp: {
    name: "mcp",
    description: "Manage Model Context Protocol servers",
    subcommands: ["list", "add", "remove", "enable", "disable", "test", "login", "logout"],
    flags: ["--url"],
  },
  completion: {
    name: "completion",
    description: "Generate shell completion scripts",
    subcommands: ["bash", "zsh", "fish", "powershell"],
  },
  bench: {
    name: "bench",
    description: "Run offline performance and capability benchmark suites",
    subcommands: [
      "startup",
      "render",
      "memory",
      "tools-schema",
      "edit",
      "recovery",
      "streaming",
      "longctx",
      "multiagent",
      "security",
    ],
    flags: ["--allow-paid", "--ci"],
  },
};

/**
 * Fast dynamic completions for `rylow __complete <words...>`
 * Must execute in < 100 ms using local cached data only.
 */
export function getCompletions(words: string[]): string[] {
  // If no words passed, complete top-level commands
  if (words.length === 0) {
    return Object.keys(COMMAND_REGISTRY);
  }

  const primaryCmd = words[0];
  const spec = primaryCmd ? COMMAND_REGISTRY[primaryCmd] : undefined;
  if (!spec) {
    return [];
  }

  // Completing subcommand or flags for the primary command
  if (words.length === 1) {
    const subcmds = spec.subcommands ?? [];
    const flags = spec.flags ?? [];
    return [...subcmds, ...flags];
  }

  // Dynamic completions based on subcommand
  const subcmd = words[1];

  // Provider IDs for `provider test <id>` or `provider show <id>`
  if (primaryCmd === "provider" && (subcmd === "test" || subcmd === "show")) {
    return defaultRegistry.list().map((p) => p.id);
  }

  // Model refs for `model info <ref>` or `model set <ref>`
  if (primaryCmd === "model" && (subcmd === "info" || subcmd === "set")) {
    return defaultModelCatalog
      .listModels()
      .map((m) => m.ref)
      .filter((r): r is string => Boolean(r));
  }

  // Shells for `completion <shell>`
  if (primaryCmd === "completion") {
    return [...SUPPORTED_SHELLS];
  }

  return spec.flags ?? [];
}

/**
 * Generate shell completion script for the target shell.
 */
export function generateCompletionScript(shell: SupportedShell): string {
  switch (shell) {
    case "bash":
      return `# Bash completion for Rylow
_rylow_completions() {
  local cur prev words cword
  _init_completion || return

  local completions
  completions=$(rylow __complete "\${words[@]:1}")
  COMPREPLY=( $(compgen -W "$completions" -- "$cur") )
}
complete -F _rylow_completions rylow
`;

    case "zsh":
      return `#compdef rylow
# Zsh completion for Rylow

_rylow() {
  local -a completions
  completions=(\${(f)"$(rylow __complete \${words[2,-1]})"})
  _describe 'rylow' completions
}

_rylow "$@"
`;

    case "fish":
      return `# Fish completion for Rylow
complete -c rylow -f -a "(rylow __complete (commandline -cop)[2..-1])"
`;

    case "powershell":
      return `# PowerShell completion for Rylow
Register-ArgumentCompleter -Native -CommandName rylow -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $elements = $commandAst.Elements | Select-Object -Skip 1 | ForEach-Object { $_.Value }
    $completions = rylow __complete @elements
    $completions | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}
`;
  }
}

/**
 * Handle `rylow completion <shell>` CLI command.
 */
export function runCompletionCommand(args: ParsedArgs, io: DoctorIO): number {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? io.stdout ?? process.stderr;
  const shell = args.positionals[0] as SupportedShell | undefined;

  if (!shell || !SUPPORTED_SHELLS.includes(shell)) {
    stderr.write(
      `Error: Missing or unsupported shell '${shell ?? ""}'.\nSupported shells: ${SUPPORTED_SHELLS.join(", ")}\n\nUsage:\n  rylow completion <bash|zsh|fish|powershell>\n`,
    );
    return 1;
  }

  const script = generateCompletionScript(shell);
  stdout.write(script);
  return 0;
}

/**
 * Handle hidden `rylow __complete <words...>` CLI command.
 */
export function runCompleteHiddenCommand(args: ParsedArgs, io: DoctorIO): number {
  const stdout = io.stdout ?? process.stdout;
  const words = args.positionals;
  const completions = getCompletions(words);

  for (const c of completions) {
    stdout.write(`${c}\n`);
  }
  return 0;
}
