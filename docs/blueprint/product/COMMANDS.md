# Commands & Slash Commands Reference

**Purpose and scope.** The complete reference for Rylow's user-facing commands: top-level CLI commands, global flags, slash commands, keyboard shortcuts, shell completion, exit codes and non-interactive behavior. Names are normative from [CANONICAL_SPEC §4–5](../CANONICAL_SPEC.md). Additions are recorded in `_audit/security-product-notes.md`.
**Implementation:** `@rylow/cli` (`commands/`, `slash/`), argument parsing with `node:util.parseArgs` (built in, no dependency).

---

## 1. Facts and references

| Fact | Source (checked 2026-11-15) |
|---|---|
| `npx -y <pkg>` runs a package binary without prompting. `npx install` is not an install command. | npm docs (`npm exec`). Behavior known to be stable; **re-verify in spike S2** |
| Codex `exec` mode with `--json` prints NDJSON events and can resume sessions. Cline has `--json` NDJSON, `--yolo`, `-p/--plan`, and `--acp`. These are precedents for Rylow's headless and ACP modes. | https://developers.openai.com/codex/cli/reference · https://github.com/cline/cline (extracted) |
| Pi offers interactive, print/JSON, RPC and SDK modes. | https://github.com/earendil-works/pi |

## 2. Invocation

```
rylow [global flags] [prompt]                 # interactive TUI (inline mode)
rylow [global flags] <command> [args]
```

If stdout is not a TTY, interactive `rylow` refuses with a hint to use `rylow run` (exit 2), unless `--plain` is given. `--plain` runs the interactive conversation with line-oriented plain output and no TUI. This matches [tui/TUI_ARCHITECTURE.md](../tui/TUI_ARCHITECTURE.md).

### 2.1 Global flags

| Flag | Type | Default | Description |
|---|---|---|---|
| `--cwd <dir>` | path | `process.cwd()` | Working directory. The project root is the git toplevel of this directory, or the directory itself. |
| `--model <provider/model>` | model ref | `model.main` | Model for the main role this session |
| `--effort <level>` | `minimal\|low\|medium\|high\|max` | `effort` | Hidden if the model doesn't support it. An unsupported level is a usage error (exit 2) |
| `--mode <mode>` | `plan\|ask\|auto-edit\|auto\|yolo` | `permissions.mode` | `yolo` needs `permissions.allowYolo` |
| `--profile <name>` | string | `default` | Credential and settings profile |
| `--no-color` | bool | | Same as `NO_COLOR=1` |
| `--ascii` | bool | | ASCII-only glyphs (`ui.symbols=ascii`) |
| `--theme <name>` | string | `theme.name` | |
| `--config <path>` | path | | Extra settings file merged at the session scope |
| `--yes` | bool | false | Headless: auto-approve R1–R2 calls the mode allows. **Never R3** |
| `--trust` | bool | false | Headless: trust the workspace for this run without persisting (*added*) |
| `--max-cost <usd>` | number | `budget.maxCostUsd` | Hard stop |
| `--max-turns <n>` | int | `budget.maxTurns` | Hard stop |
| `--offline` | bool | false | Disable all network except local providers (`ollama`, `llamacpp`, `vllm`, `lmstudio`, `custom-*` on loopback) |
| `--plain` | bool | false | Line-oriented interactive mode without the TUI (screen readers, dumb terminals, pipes) (*added*) |
| `--accept-free-tier-terms` | bool | false | Headless consent for free-tier data-use warnings (*added*, see [SECRETS_PRIVACY_AUDIT §5](../security/SECRETS_PRIVACY_AUDIT.md)) |
| `-v, --version` / `-h, --help` | | | |

## 3. Top-level commands

### `rylow run "<prompt>"` (alias `rylow -p "<prompt>"`)
Headless execution until completion, block, or budget.

| Flag | Meaning |
|---|---|
| `--json` | NDJSON stream of `@rylow/protocol` events on stdout (persisted plus streaming events). stderr carries human logs |
| `--output <file>` | Write the final answer as Markdown |
| `--session <id>` | Continue an existing session |
| `--background` | Detach and print the session ID. Attach later with `rylow resume <id>` (M4) |
| `--stdin` | Append stdin to the prompt (`git diff \| rylow run --stdin "review this"`) |
| `--verify` / `--no-verify` | Override `checks.autoRun` |

Example:
```bash
rylow run --json --mode auto-edit --max-cost 0.50 "fix the failing test in src/date.ts" > run.ndjson
echo $?   # see exit codes §7
```

### `rylow resume [session-id]`
With no ID, opens a picker of recent sessions for this project, sorted by last activity. `--last` resumes the most recent one. Interrupted tool calls are shown as `INTERRUPTED` ([ARCHITECTURE §9](../ARCHITECTURE.md)).

### `rylow sessions [list|show|delete|export|reindex]`
- `list [--all-projects] [--json]`
- `show <id>`: summary, ledger, cost
- `delete <id> | --older-than <dur>`
- `export <id> [--format md|json] [--out file]`
- `reindex`: rebuild `~/.rylow/index.sqlite` from `events.jsonl` (*added subcommand*)

### `rylow auth [login|logout|status] [provider]`
- `login <provider> [--api-key-stdin] [--profile p]`: masked prompt, or stdin for scripts (`echo $KEY | rylow auth login openai --api-key-stdin`). Validates the key with a list-models call when available.
- `logout <provider> | --all`
- `status [--json]`: shows source (env, keychain, file) and a fingerprint, never the value.

### `rylow provider [list|add|remove|test|show] [id]`
- `list`: built-in and custom providers, with configured/unconfigured status
- `add custom-<name> --family openai-chat --base-url http://localhost:8000/v1 [--api-key-env VAR]`
- `test <id>`: connectivity, auth, list-models, a one-token streaming test (warns about cost unless the provider is local or mock)
- `show <id>`: effective config, quirks, data-policy note

### `rylow model [list|set|info|refresh] [model-ref]`
- `list [--provider id] [--capability tools,vision] [--free]`: the free filter shows only catalog entries with dated free-tier evidence
- `set <ref> [--role main|plan|subagent|review|summarize|title] [--scope user|project|local]`
- `info <ref>`: window, max output, capabilities, pricing (with as-of date and source), effort mapping
- `refresh [--provider id]`: re-query list-models endpoints and merge with the seed catalog

### `rylow config [get|set|unset|edit|path|validate] [key] [value]`
`--scope user|project|local` (default `user` for set). `edit` opens `$VISUAL` or `$EDITOR` (Windows: `notepad`). `validate` checks every scope against the schema and prints the merged result with each key's origin (`--explain`).

### `rylow theme [list|set|import|export|preview] [name]`
`import <file|url>` (a URL import asks for approval and validates against the schema). `preview <name>` renders a sample screen.

### `rylow skills [list|install|remove|update|trust|validate] [source]`
`install <git-url|path|npm:pkg> [--scope user|project]` installs as **untrusted**. `trust <name>` · `validate <dir>` (Agent Skills spec rules) · `search <query>` (configured `skills.indexes`; *added*) · `block <name>` (add to `skills.disabled`; *added*). See [integrations/SKILLS.md](../integrations/SKILLS.md).

### `rylow mcp [list|add|remove|enable|disable|test|login|logout] [name]`
`add <name> -- <command> [args…]` (stdio) or `add <name> --url https://…` (Streamable HTTP). `login <name>` runs MCP OAuth. `import [--from <file>]` (*added*) imports server definitions from another tool's MCP config file, previewing each before adding (read-only, never auto-trusted). See [integrations/MCP.md](../integrations/MCP.md).

### `rylow doctor [--json]`
Reports:
- the Node and Bun versions and install method
- terminal capabilities: color depth, kitty keyboard, OSC 11 background, synchronized output, hyperlinks, Unicode width test
- the sandbox probe and fix hints
- keychain availability
- git version
- ripgrep presence
- connectivity of each configured provider (local, no paid calls)
- settings validation
- credential file permissions

### `rylow update [--check]`
Detects the install method and prints or runs the right command. See [INSTALLATION_AND_RELEASE §5](INSTALLATION_AND_RELEASE.md).

### `rylow acp`
Runs Rylow as an ACP agent over stdio for Zed and other ACP clients. See [integrations/ACP_AND_LSP.md](../integrations/ACP_AND_LSP.md). The terminal UI is disabled, and logs go to stderr and the log file.

### `rylow bench [suite] [--allow-paid]`
Offline suites: `startup`, `render`, `memory`, `tools-schema`, `edit`, `recovery`, `streaming`, `longctx`, `multiagent`, `security`. `--allow-paid` is required for any non-local provider and prints an estimated cost first. See [quality/BENCHMARKS.md](../quality/BENCHMARKS.md) and [quality/PERFORMANCE_BUDGETS.md](../quality/PERFORMANCE_BUDGETS.md).

### `rylow completion <bash|zsh|fish|powershell>` (*added*)
Prints a completion script on stdout:

```bash
rylow completion bash >> ~/.bashrc
rylow completion zsh > "${fpath[1]}/_rylow"
rylow completion fish > ~/.config/fish/completions/rylow.fish
rylow completion powershell >> $PROFILE
```

Completions are generated from the command registry (one source of truth). Dynamic values such as provider IDs, model refs, session IDs and theme names come from `rylow __complete <words…>`, a hidden command that reads only local cached data, never the network, and must answer in under 100 ms.

### `rylow audit [--session id] [--since dur] [--kind k] [--json]` (*added*)
Filtered view of the local audit log ([SECRETS_PRIVACY_AUDIT §6.2](../security/SECRETS_PRIVACY_AUDIT.md)).

## 4. Slash commands

Typing `/` opens a fuzzy-filtered popup. Tab completes and Enter runs. Arguments complete contextually.

| Command | Args | Behavior | Headless equivalent |
|---|---|---|---|
| `/help` | `[command]` | Commands and keys; `/help keys` shows the keymap | `--help` |
| `/platform` (`/provider`) | `[id]` | Provider picker: configured ones first, then add new. Shows the data-policy note | `rylow provider` |
| `/model` | `[role] [ref]` | Model picker with capabilities, window, price and free-tier badges. Switching keeps the session and triggers codec conversion ([ARCHITECTURE §5](../ARCHITECTURE.md)) | `--model`, `rylow model set` |
| `/effort` | `[level]` | Only supported levels are listed | `--effort` |
| `/login` · `/logout` | `[provider]` | Masked key entry, or an officially permitted OAuth flow | `rylow auth` |
| `/mode` | `[mode]` | `yolo` requires typing `yolo` to confirm | `--mode` |
| `/plan` | | Toggle plan mode | `--mode plan` |
| `/permissions` (*added*) | `[explain <command>]` | Lists effective rules with their origin scope and removes saved "always" rules. `explain` shows the full policy evaluation trace | `rylow config get permissions` |
| `/context` | | Context inspector: manifest, tokens per section, compactions, and what is pruned | |
| `/compact` | `[focus text]` | Force tier T1 compaction with an optional focus | |
| `/recall` | `<query>` | FTS search over session history; results are inserted as a quoted context note | |
| `/memory` | `[add\|edit\|list]` | Project memory and decisions | |
| `/tasks` | | Task ledger view (Ctrl+T) | |
| `/agents` | `[cancel <id>]` | Subagent monitor | |
| `/diff` | `[--staged\|<file>]` | Session diff since session start (checkpoint base) | |
| `/undo` | | Restore to the checkpoint before the last R1 batch | |
| `/checkpoint` | `[name]` | Create a named checkpoint | |
| `/rewind` | `[checkpoint]` | Picker. Restores files and forks the conversation at that point | |
| `/git` | | Git status panel; stage, commit or create a branch with approvals | |
| `/review` | `[--models a,b] [--staged]` | Review the current changes; several models run as parallel read-only subagents | |
| `/skills` | `[name]` | List, activate or trust skills | `rylow skills` |
| `/mcp` | | MCP manager | `rylow mcp` |
| `/settings` | `[key]` | Settings UI with scope selector and validation | `rylow config` |
| `/theme` | `[name]` | Live preview while moving through the list | `rylow theme` |
| `/cost` | | Tokens and cost by model, role and agent; budgets | |
| `/sessions` · `/resume` · `/new` · `/fork` | | Session management. `/fork` branches the current session | `rylow sessions/resume` |
| `/init` | | Analyze the repo and propose `AGENTS.md`, shown as a diff for approval | |
| `/doctor` | | Inline doctor report | `rylow doctor` |
| `/alias` | `<name> <expansion>` | e.g. `/alias t /run-check test`. Stored in `aliases.*` | |
| `/export` | `[md\|json]` | | `rylow sessions export` |
| `/copy` (*added*) | `[code\|message]` | Copy the last code block or message. Uses OSC 52 only if `ui.clipboard=osc52`, otherwise the native clipboard tool if available, otherwise shows the text for manual selection | |
| `/bug` | | Build a redacted local bundle | |
| `/quit` (`/exit`) | | | |

**Custom commands:** `.rylow/commands/<name>.md` (project) and `~/.rylow/commands/<name>.md` (user) define `/name`. Frontmatter accepts `description`, `argument-hint`, `model`, `mode` (it can only *tighten*) and `allowed-tools` (advisory). The body is a prompt template with `$ARGUMENTS`, `$1..$9`, and `@path` file includes. If a project command and a user command share a name, the project command is shown as `/project:name`.

## 5. Keyboard shortcuts (defaults; remappable via `keybindings.*`)

| Key | Context | Action |
|---|---|---|
| `Enter` | composer | Submit |
| `Shift+Enter` / `Ctrl+J` / `Alt+Enter` | composer | New line. `Shift+Enter` works only when the kitty keyboard protocol is active; `Ctrl+J` always works |
| `Esc` | streaming or tool running | Cancel the current turn (same as the first Ctrl+C) |
| `Esc Esc` | composer empty | Open the `/rewind` picker |
| `Ctrl+C` | any | First press cancels the turn or clears the composer. A second press within 1.5 s exits |
| `Ctrl+D` | composer empty | Exit |
| `Ctrl+R` | composer | Reverse history search |
| `↑` / `↓` | composer at first or last line | History previous / next |
| `Tab` | composer | Complete a slash command, `@file` path or argument |
| `Shift+Tab` | any | Cycle the approval mode: `plan → ask → auto-edit → auto` (never into `yolo`) |
| `Ctrl+P` | any | Command palette |
| `Ctrl+T` | any | Toggle the task ledger panel |
| `Ctrl+O` | transcript | Expand or collapse the focused tool output |
| `Ctrl+L` | any | Redraw the screen (clears glitches; keeps scrollback) |
| `Ctrl+G` | composer | Open the composer in `$EDITOR` |
| `Ctrl+V` / terminal paste | composer | Paste (bracketed). Large pastes collapse to `[pasted 120 lines]` |
| `@` | composer | File mention picker |
| `!` at line start | composer | Shell passthrough: run the command yourself, output goes into context (classified and approved like `shell`) |
| `#` at line start | composer | Quick memory note, proposed to `/memory` |
| `y / s / a / n / e` | approval widget | once / session / always / deny / edit |
| `?` | any | Shortcut overlay |

Legacy terminals cannot tell `Ctrl+I` from `Tab`, or `Ctrl+M` from `Enter`. Defaults avoid depending on those distinctions (kitty keyboard protocol facts: https://sw.kovidgoyal.net/kitty/keyboard-protocol/, checked 2026-11-15).

## 6. Non-interactive behavior

| Situation | Behavior |
|---|---|
| No TTY on stdin | The prompt comes from args. `--stdin` appends stdin |
| No TTY on stdout | Plain text, no colors (unless `FORCE_COLOR`), no spinners |
| `ask_user` called | `--json`: emit the event and exit 3. Plain mode: print the question and exit 3 |
| Approval required | With `--yes`: R1–R2 calls the mode permits are auto-approved. Otherwise (and always for R3 unless a user- or managed-scope allow rule matches), emit `tool.approval.requested` and stop with exit 3 |
| Untrusted workspace | `plan` mode unless `--trust` |
| Free-tier consent missing | Exit 3 (`PROVIDER_POLICY_UNACKNOWLEDGED`) unless `--accept-free-tier-terms` |
| SIGINT | Cancel the turn, flush events, exit 130. SIGTERM does the same and exits 143 |
| Last NDJSON line | `{"type":"run.result","data":{outcome, exitCode, summary, ledger, usage}}` (synthetic, not persisted; see [agent/AGENT_LOOP.md §8](../agent/AGENT_LOOP.md)) |

## 7. Exit codes

These are normative from [agent/AGENT_LOOP.md §8](../agent/AGENT_LOOP.md) (the loop owner), and the same table appears in [ERROR_TAXONOMY.md](ERROR_TAXONOMY.md).

| Code | Outcome | Meaning |
|---|---|---|
| 0 | `done` | Completed (and verified, if verification ran) |
| 1 | `error` | Unrecoverable internal or provider/auth error after retries and fallback |
| 2 | `usage` | Usage or config error (bad flag, invalid settings, unknown model, interactive mode without a TTY) |
| 3 | `needs_input` | `ask_user`, an approval, or a consent (free-tier data use, trust) is needed in headless mode |
| 4 | `blocked_loop` / `blocked_checks` | Doom-loop guard, or checks still failing after `checks.maxFixAttempts` |
| 5 | `budget_exceeded` | A `budget.*` limit was hit |
| 6 | `policy_denied` | All remaining paths were denied by policy and the model gave up |
| 130 / 143 | `cancelled` | SIGINT / SIGTERM |

## 8. Failure modes

- Unknown slash command: suggest the nearest match (Damerau-Levenshtein ≤ 2).
- A custom command shadowing a built-in: the built-in wins, and the custom one is shown as `/user:name` or `/project:name`.
- Completion scripts going stale after an update: they call `rylow __complete` dynamically, so only command names are static.

## 9. Dependencies and licensing
Only `node:util.parseArgs` (built in). No CLI framework dependency.

## 10. Acceptance criteria and tests
- Snapshot test of `rylow --help` and every `<command> --help`, kept stable.
- Every slash command in §4 is registered, appears in `/help`, and has a unit test for argument parsing.
- `rylow completion <shell>` output passes `bash -n`, `zsh -n` and `fish --no-execute`, and PowerShell parses it (`[ScriptBlock]::Create`) in CI on the matching OS.
- `rylow __complete model set ` returns in under 100 ms with no network calls.
- Headless exit codes: one scripted mock scenario per code 0–6, plus 130.

## 11. Open questions
1. Should `!` shell passthrough bypass approval because the user typed it? Proposal: user-typed commands are trusted input, so they run without approval but are still audited, and the sandbox still applies in `auto`. Needs owner confirmation.
2. Do we need a `rylow serve` (HTTP or RPC) mode like Pi's RPC? Deferred: ACP plus `--json` cover the integration needs for v1.
