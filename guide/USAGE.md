# Usage

## First run

```bash
rylow
```

With no saved model, Rylow starts the setup wizard (also available as `/setup`). It picks a provider, a model and a reasoning effort, and asks for an API key unless the provider is local (see `PROVIDERS.md`). Then type what you want done, for example `Add unit tests for src/utils.ts`.

## Headless

```bash
rylow run "Summarize uncommitted changes"
rylow run --json "..."        # NDJSON events
rylow run --stdin < prompt.txt
```

## Approval modes

Switch with `/mode <name>` or `--mode`.

| Mode | Meaning |
| --- | --- |
| `plan` | Read-only. Edits, shell and external actions are refused. |
| `ask` | Reads run; edits and shell commands ask. This is the default unless a mode is set in settings or by flag. |
| `auto-edit` | Workspace edits run without asking. Shell commands still ask. |
| `auto` | Edits run. Shell commands (R2) run only when the OS sandbox is active, otherwise they ask (or are refused if `sandbox.failClosed`). R3 always asks. |
| `yolo` | Allows everything. Treated as `ask` unless `permissions.allowYolo` is true. Deny rules and credential protection still apply. |

An untrusted workspace is forced to `ask`. See `SECURITY.md`.

## Keys

| Key | Action |
| --- | --- |
| `Enter` | Send the prompt or confirm a menu item |
| `Shift+Enter`, `Alt+Enter`, `Ctrl+J` | New line (or end the line with `\`) |
| `Tab` | Accept the slash-command suggestion |
| `Up` / `Down` | Move through suggestions, menus and history |
| `Esc` | Dismiss a popup; interrupt a running turn |
| `Ctrl+C` | Cancel the running turn, clear the prompt, or press twice to exit |
| `Ctrl+D` | Exit on an empty prompt |

Key handling was tested with synthetic input and a virtual terminal. It has not been checked in a real terminal (KI-022, KI-028).

## Slash commands

Generated from the autocomplete registry (`npm run gen:guide`).

<!-- BEGIN GENERATED:slash-commands -->
| Command | Arguments | What it does |
| --- | --- | --- |
| `/help` | `[topic]` | Show documentation, keyboard shortcuts, and guides |
| `/model` | `[id]` | Select or switch LLM model with interactive selector |
| `/theme` | `[name]` | Switch terminal color theme (dark, tokyo-night, nord, ...) |
| `/effort` | `[level]` | Select reasoning effort (minimal/low/medium/high/max) |
| `/mode` | `[mode]` | Switch approval mode (ask/plan/auto-edit/auto/yolo) |
| `/login` | `[provider]` | Configure API key and authenticate provider |
| `/logout` | `[provider]` | Remove stored credentials for a provider |
| `/setup` |  | Run first-launch setup wizard |
| `/settings` | `[key] [value]` | View or configure user and workspace settings |
| `/cost` |  | Show token usage, costs, and budget status |
| `/undo` | `[list]` | Restore the latest checkpoint; repeat to go further back |
| `/git` |  | Show workspace git status, staged diff, and commits |
| `/tasks` |  | Show task ledger plan, objective, and modified files |
| `/todo` |  | Alias for /tasks |
| `/review` | `[flags]` | Run multi-model code review against git diff |
| `/skills` | `[subcmd]` | List, load, trust, or block Agent Skills |
| `/mcp` | `[subcmd]` | Inspect and manage MCP tool servers |
| `/agents` | `[cancel <id>]` | Monitor running subagents, or cancel one |
| `/context` |  | Show token budget and context allocation |
| `/compact` | `[focus]` | Trigger context history compaction (T1) |
| `/recall` | `<query>` | Search historical events via SQLite FTS5 |
| `/memory` | `[subcmd]` | View or manage project memory facts and decisions |
| `/init` |  | Analyze workspace and generate AGENTS.md rules |
| `/platform` |  | Choose a provider: log in, or pick one of its models |
| `/provider` |  | Alias for /platform |
| `/sessions` |  | Show current and recent session info |
| `/resume` | `[id]` | Resume previous session |
| `/new` |  | Start a fresh session |
| `/quit` |  | Exit Rylow |
| `/exit` |  | Alias for /quit |
<!-- END GENERATED:slash-commands -->

## Shell commands

Generated from the command registry.

<!-- BEGIN GENERATED:cli-commands -->
| Command | Subcommands | Flags | What it does |
| --- | --- | --- | --- |
| `rylow acp` |  |  | Run as an Agent Client Protocol server over stdio |
| `rylow auth` | `status` `login` `logout` | `--json` `--with-key-stdin` `--profile` `--no-verify` | Manage credentials and API keys |
| `rylow bench` | `list` `ci` `startup` `render` `memory` `tools-schema` `edit` `recovery` `streaming` `longctx` `multiagent` `security` | `--allow-paid` `--ci` | Run offline performance and capability benchmark suites |
| `rylow completion` | `bash` `zsh` `fish` `powershell` |  | Generate shell completion scripts |
| `rylow doctor` |  | `--json` | Probe terminal capabilities and system diagnostics |
| `rylow mcp` | `list` `add` `remove` `test` `import` `presets` | `--preset` `--stdio` `--http` `--from` | Manage Model Context Protocol servers |
| `rylow model` | `list` `info` `set` `refresh` | `--json` `--provider` `--role` `--free` `--force` `--offline` | Inspect, select, and refresh AI model catalog |
| `rylow provider` | `list` `show` `test` `add` `remove` | `--json` `--allow-paid` `--model` `--family` `--base-url` `--api-key-env` | Inspect and manage AI LLM providers and endpoints |
| `rylow resume` |  | `--json` `--last` | Resume previous session |
| `rylow run` |  | `-p` `--json` `--stream` `--stdin` `--yes` `--mode` `--model` `--effort` `--background` `--plain` | Run coding agent in headless mode |
| `rylow skills` | `list` `install` `remove` `update` `trust` `block` `validate` | `--scope` `--trust` `--json` | Manage Agent Skills |
| `rylow uninstall` |  | `--purge` | Show uninstall steps and optionally remove saved data |
| `rylow update` |  | `--check` | Check for a newer Rylow release |
<!-- END GENERATED:cli-commands -->
