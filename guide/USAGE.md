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
| `Tab` | Accept the highlighted slash command or `@file` |
| `@` | Mention a file: type `@` and a few letters; Rylow is told which files you named |
| `!` | On an empty prompt: shell mode (the command still asks first) |
| `Up` / `Down` | Move between lines of the prompt, then through history; move in menus |
| `Ctrl+R` | Search the prompt history (`Ctrl+R` older, `Enter` use, `Esc` cancel) |
| `Ctrl+G` | Edit the prompt in `$VISUAL` / `$EDITOR` (Notepad on Windows) |
| `Ctrl+A` / `Ctrl+E`, `Home` / `End` | Start / end of the line or row |
| `Ctrl+K` / `Ctrl+U` / `Ctrl+W`, `Ctrl+Y` | Cut to line end / line start / previous word; paste it back |
| `Alt+B` / `Alt+F`, `Ctrl+Left` / `Ctrl+Right`, `Alt+D` | Move by word; delete the next word |
| `Esc` `Esc` | Clear the draft; `Up` or `Ctrl+Z` brings it back |
| `Esc` | Dismiss a popup; skip a question; interrupt a running turn |
| `Ctrl+C` | Cancel the running turn, clear the prompt, or press twice to exit |
| `Ctrl+D` | Exit on an empty prompt |
| `Space` held 1 s, `Ctrl+Space` | Voice: talk, let go to stop; start or stop talking (only when voice is on, see Voice below) |

Pastes of more than 3 lines or 800 characters show as a chip such as `[Pasted text #1 · 300 lines]`; the chip moves and deletes as one unit and the full text is sent. Prompts typed while a turn runs wait above the prompt as `Queued: ...` and run in order.

Key handling was tested with synthetic input and a virtual terminal. It has not been checked in a real terminal (KI-022, KI-028).

## Voice

Talk instead of typing. English only. Your words appear in the prompt; Rylow never sends them for you, so you read them and press `Enter`.

| Do this | What happens |
| --- | --- |
| `/voice` | Turn voice on (the first time it sets itself up) or off |
| Hold `Space` for 1 second | Starts listening. Let go to stop. A quick tap, or typing a space, never starts it, and the spaces you held are removed |
| `Ctrl+Space` | Start or stop talking without holding anything |
| `Esc` | Throw away what was heard |
| `Ctrl+Z` (within 5 seconds) or `/voice raw` | Put back the words exactly as heard, undoing the code and word fixes |
| `/voice status` | Say whether voice can start and what is missing |
| `/voice setup` | Run the one-time setup again |

While you talk, a row above the prompt shows `Listening` with a small level meter, and gray words appear at the cursor and change as you speak. When you stop, they firm up in place. The status line shows `mic`. Screen readers and plain output get `Listening` and `Done` lines instead.

The first time, `/voice` asks before it downloads about 33 MB of speech runtime (installed with npm into `~/.rylow/voice-runtime`) and about 450 MB of speech model (for the default Standard quality). Esc cancels a download and the next try carries on where it stopped. Nothing leaves your machine with the default Local engine.

`/settings`, Voice, has: Voice input, Hold to talk, Engine (Local is free; Deepgram uses your own key and sends audio to Deepgram), Quality (Light, Standard, Best), Language (English; accent applies to Deepgram only), Microphone, My words (names and terms to listen for), Fix spoken code, the Deepgram key (kept like other keys, never shown), Voice status and Voice models (download or remove). All of them apply at once. A folder settings file cannot turn voice on or pick the cloud engine.

Hold-to-talk uses key release reports where the terminal has them (kitty protocol: kitty, WezTerm, Ghostty, iTerm2, recent Windows Terminal), and key repeat otherwise, which needs OS key repeat to be on. If holding Space does nothing, use `Ctrl+Space`. Over SSH there is no microphone. `rylow doctor` shows a Voice line. Key handling here has only been tested with synthetic input (KI-039).

## Slash commands

Generated from the autocomplete registry (`npm run gen:guide`).

<!-- BEGIN GENERATED:slash-commands -->
| Command | Arguments | What it does |
| --- | --- | --- |
| `/help` | `[topic]` | Show help and keyboard shortcuts |
| `/model` | `[id]` | Choose the AI model |
| `/mode` | `[mode]` | Choose when Rylow asks before acting |
| `/theme` | `[name]` | Change colors: 21 themes, dark and light |
| `/new` |  | Start a new chat (same as /clear) |
| `/clear` |  | Same as /new |
| `/resume` | `[id]` | Continue an earlier chat |
| `/undo` | `[list]` | Restore files changed by Rylow |
| `/diff` |  | Show your uncommitted changes |
| `/status` |  | Show model, mode, folder and context use |
| `/cost` |  | Show what this chat has cost |
| `/compact` | `[focus]` | Shorten the chat to free up space |
| `/init` |  | Create an AGENTS.md for this project |
| `/connect` | `[provider]` | Connect a provider: free, key or local |
| `/login` | `[provider]` | Same as /connect |
| `/logout` | `[provider]` | Remove a saved API key |
| `/effort` | `[level]` | Set how hard the model thinks |
| `/export` | `[file]` | Save this chat as a Markdown file |
| `/copy` |  | Copy the last answer |
| `/context` |  | Show how full the context is |
| `/memory` | `[subcmd]` | View or edit what Rylow remembers |
| `/recall` | `<query>` | Search earlier parts of this chat |
| `/sessions` |  | List recent chats in this folder |
| `/tasks` |  | Show the current plan and changed files |
| `/todo` |  | Same as /tasks |
| `/agents` | `[cancel <id>]` | Show helper agents, or stop one |
| `/git` |  | Show branch, changes and recent commits |
| `/review` | `[flags]` | Have AI models review your changes |
| `/skills` | `[subcmd]` | List, load or block skills |
| `/mcp` | `[subcmd]` | Manage connected tool servers |
| `/settings` | `[search]` | Change settings |
| `/voice` | `[subcmd]` | Talk instead of typing |
| `/platform` |  | Choose a provider and its model |
| `/provider` |  | Same as /platform |
| `/setup` |  | Run the first-time setup again |
| `/quit` |  | Exit Rylow |
| `/exit` |  | Same as /quit |
<!-- END GENERATED:slash-commands -->

## Shell commands

Generated from the command registry.

<!-- BEGIN GENERATED:cli-commands -->
| Command | Subcommands | Flags | What it does |
| --- | --- | --- | --- |
| `rylow acp` |  |  | Run as an Agent Client Protocol server over stdio |
| `rylow auth` | `status` `login` `logout` | `--json` `--with-key-stdin` `--profile` `--no-verify` `--all` | Manage credentials and API keys |
| `rylow bench` | `list` `ci` `startup` `render` `memory` `tools-schema` `edit` `recovery` `streaming` `longctx` `multiagent` `security` | `--allow-paid` `--ci` | Run offline performance and capability benchmark suites |
| `rylow completion` | `bash` `zsh` `fish` `powershell` |  | Generate shell completion scripts |
| `rylow doctor` |  | `--json` | Probe terminal capabilities and system diagnostics |
| `rylow mcp` | `list` `add` `remove` `enable` `disable` `test` `import` `presets` | `--preset` `--stdio` `--http` `--from` `--oauth` `--bearer-env` | Manage Model Context Protocol servers |
| `rylow model` | `list` `info` `set` `refresh` | `--json` `--provider` `--all` `--offline` | Inspect, select, and refresh AI model catalog |
| `rylow provider` | `list` `show` `test` `add` `remove` | `--json` `--allow-paid` `--yes` `--model` `--family` `--base-url` `--api-key-env` `--default-model` `--num-ctx` `--allow-insecure` | Inspect and manage AI LLM providers and endpoints |
| `rylow resume` |  | `--json` `--last` `--cwd` `--plain` | Resume previous session |
| `rylow run` |  | `-p` `--json` `--stream` `--stdin` `--yes` `--mode` `--model` `--effort` `--background` `--allow-background` `--cwd` `--session` `--plain` | Run coding agent in headless mode |
| `rylow skills` | `list` `install` `remove` `update` `trust` `block` `validate` | `--scope` `--trust` `--all` `--check` `--json` | Manage Agent Skills |
| `rylow uninstall` |  | `--purge` `--dry-run` `--yes` `--json` | Show uninstall steps and optionally remove saved data |
| `rylow update` |  | `--check` `--force` `--json` | Check for a newer Rylow release |
<!-- END GENERATED:cli-commands -->
