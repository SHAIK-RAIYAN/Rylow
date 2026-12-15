<div align="center">

<img src="./assets/rylow-banner.webp" alt="RYLOW — Terminal AI Coding Agent" width="760" />

<br />

**A terminal-native, multi-provider AI coding agent built for speed, safety, and control.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)
[![Node.js >= 22.19](https://img.shields.io/badge/Node.js-%3E%3D22.19.0-339933.svg)](https://nodejs.org/)
[![CI](https://github.com/shaik-raiyan/rylow/actions/workflows/ci.yml/badge.svg)](https://github.com/shaik-raiyan/rylow/actions/workflows/ci.yml)
[![npm package](https://img.shields.io/npm/v/%40rylow-ai%2Fcli?color=9D7CFF&label=%40rylow-ai%2Fcli)](https://www.npmjs.com/package/@rylow-ai/cli)

</div>

---

## Install & Run

Requires **Node.js >= 22.19.0**.

```bash
# Run immediately without installing globally
npx -y @rylow-ai/cli

# Or install globally with npm
npm install -g @rylow-ai/cli
rylow

# Or run with Bun
bunx @rylow-ai/cli
```

---

## Status: alpha

Rylow is **alpha** software. This repair was done and checked locally only on Windows 11 with Node 24, using scripted models and a virtual terminal. GitHub Actions run `49620184052` passed dependency installation, build, pack, and `npx` smoke in the Bun matrix, but Bun's local-tarball smoke failed; the workflow now installs the tarball in a temporary Bun project and awaits a successful rerun. Details: [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) and [KNOWN_ISSUES.md](./KNOWN_ISSUES.md).

Never run: real provider calls (no API keys, no Ollama), real MCP or LSP servers, GitHub or Vercel backends, the live DuckDuckGo search page, real terminals (Windows Terminal, macOS, Linux), and the macOS/Linux OS sandbox.

- Windows has no OS sandbox; shell commands there are approval-gated.
- `sandbox.network: "allowlist"` runs with the network open (no proxy yet).
- The OS keychain is optional (`@napi-rs/keyring`); without it keys go to a `0600` file.
- `repo_map` is regex-based, not AST-based.
- Prereleases publish to the `next` dist-tag; the `latest` tag is moved by a later step that needs an `NPM_TOKEN` secret from the owner. Nothing is published from this branch.

## What Rylow Is and What It Solves

Most terminal AI coding tools either lock you into a single model vendor, dump unformatted text into your shell, or run file edits and shell commands without clear safety boundaries.

**Rylow** is a cross-platform terminal AI coding agent designed to work reliably in Windows Terminal (PowerShell 7), macOS, and Linux terminals:

1. **No Provider Lock-In**: Switch between 18 built-in cloud and local providers (plus custom endpoints) mid-session without losing your conversation history. Run completely offline with Ollama, LM Studio, llama.cpp, or vLLM.
2. **Safe by Default**: Every file edit is backed up automatically in a hidden shadow-git checkpoint so `/undo` restores your workspace cleanly without touching your real git history. Every tool action is classified by risk (`R0`–`R3`) and confined to a strict workspace path jail.
3. **Reliable Terminal UI**: Built with a custom differential terminal renderer, an enclosed multiline input box, arrow-key menus for `/model`, `/effort`, and `/theme`, and live slash-command autocomplete.
4. **Long-Session Memory**: Uses Node's built-in `node:sqlite` FTS5 engine for fast full-text event recall, structured context compaction, and workspace repository mapping.

---

## Key Features

### Multi-Provider AI & Reasoning Control
- **18 Built-in Providers** (plus custom OpenAI-compatible endpoints; none tested against a live service): OpenAI, Anthropic, Google Gemini, DeepSeek, xAI (Grok), Mistral, Groq, Fireworks, Together, Cerebras, OpenRouter, Qwen, Moonshot, Z.ai, Ollama, LM Studio, llama.cpp and vLLM.
- **Live Switching**: Run `/model` to open an interactive arrow-key selector or `/model <provider>/<model-id>` to switch directly.
- **Reasoning Effort**: Adjust thinking budgets via `/effort` (`minimal`, `low`, `medium`, `high`, `max`) where supported by the active model.

### Terminal Interface & Experience
- **First-Run Onboarding Wizard**: Guides new users through provider selection, model selection, reasoning effort, and masked API key entry with format checks.
- **Contained Input Composer**: Bordered prompt box with multiline editing (`Shift+Enter`), grapheme-aware cursor navigation, word wrapping, and paste handling.
- **Slash Autocomplete**: Typing `/` displays a filterable command popup above the composer with `Tab` completion and arrow-key selection.
- **8 Built-in Themes** (checked only in a virtual terminal): `rylow-dark` (default), `rylow-light`, `tokyo-night`, `nord`, `solarized-dark`, `solarized-light`, `high-contrast`, and `rylow-mono`, with automatic color-depth downsampling.

### Safety, Sandboxing & Recovery
- **Workspace Path Jail**: Blocks path traversal, symlink escapes, and access to protected secret files (such as `.env` or SSH keys).
- **Risk Classification (`R0`–`R3`)**:
  - `R0`: Read-only inspection (`read_file`, `list_dir`, `glob`, `grep`, `git_status`, `git_diff`, `git_log`).
  - `R1`: Local workspace modifications (`edit_file`, `write_file`, `apply_patch`, `move_path`, `delete_path`, `run_check`).
  - `R2` / `R3`: Shell command execution and external actions.
- **5 Approval Modes (`/mode`)**: `ask` (default), `plan` (read-only), `auto-edit`, `auto`, and `yolo`. `yolo` needs `permissions.allowYolo`.
- **Shadow-Git Checkpoints (`/undo`)**: Snapshots workspace state before edits so you can revert unintended changes without polluting your project's git commits.
- **Secret Redaction**: Automatically scrubs API keys and tokens from logs, session files, and tool outputs.

### Context, Tools & Extensibility
- **23 Built-in Tools** always registered, plus web, GitHub, Vercel, LSP, semantic-search, subagent and MCP tools when enabled: Filesystem operations, regex/ripgrep search, git inspection, `repo_map` (regex-based symbol extraction + PageRank), `run_check`, `batch`, `todo_write`, `memory_write`, `recall`, and `skill_load`.
- **MCP Support (`/mcp`)**: Connect stdio and Streamable HTTP Model Context Protocol servers with OAuth PKCE support (tested against a scripted fake server only).
- **Agent Skills (`/skills`)**: Load, trust, or block workspace and user skills (`.agents/skills/`).
- **Code Review (`/review`)**: Run model reviews against your uncommitted git diff (tested with scripted models only).
- **ACP Mode (`rylow acp`)**: Expose Rylow over stdio using the Agent Client Protocol for editor integrations.

---

## How to Use Rylow

### Interactive Mode

Launch Rylow in any project directory:

```bash
rylow
```

On first launch, the setup wizard helps you pick a provider, model, and API key (or select **Ollama** for zero-key local execution). After setup, type your coding request directly or use slash commands. This is a short list; `rylow` has 30 slash commands, all listed in [guide/USAGE.md](./guide/USAGE.md):

| Command | Description |
| :--- | :--- |
| `/help [topic]` | Open interactive help topics or print command reference |
| `/setup` | Re-run the guided onboarding wizard |
| `/model [id]` | Open the interactive model selector or switch directly |
| `/effort [level]` | Adjust reasoning effort (`minimal`, `low`, `medium`, `high`, `max`) |
| `/theme [name]` | Switch terminal color theme live |
| `/mode [mode]` | Change approval policy (`ask`, `plan`, `auto-edit`, `auto`, `yolo`) |
| `/login [provider]` | Configure and save an API key securely |
| `/logout [provider]` | Remove stored credentials for a provider |
| `/undo` | Revert the latest file edits using shadow-git checkpoints |
| `/git` | View workspace git status and diff summary |
| `/review` | Run code review against the current git diff |
| `/compact [focus]` | Compress conversation history to free context window space |
| `/recall <query>` | Full-text search across past session tool outputs and messages |
| `/resume [id]` | Resume a previous session |
| `/mcp` | Manage Model Context Protocol servers |
| `/skills` | List, trust, or block Agent Skills |
| `/cost` | Inspect token usage and estimated session cost |
| `/quit`, `/exit` | Exit Rylow |

**Essential Keybindings:**
- `Enter`: Submit prompt or confirm menu selection
- `Shift+Enter`: Insert a newline for multiline prompts
- `Tab`: Accept slash-command autocomplete suggestion
- `Up` / `Down`: Navigate suggestions, menus, or prompt history
- `Escape`: Dismiss popups or close selectors
- `Ctrl+C`: Cancel a running turn or clear the input box (press twice to exit)

### Headless & Scripting Mode

Run Rylow non-interactively in scripts or CI pipelines:

```bash
# Single prompt execution
rylow run "Add unit tests for src/utils.ts"

# Structured NDJSON streaming output
rylow run --json "Summarize uncommitted changes"

# Auto-approve edits in a controlled sandbox
rylow run --yes --mode auto-edit "Fix lint errors in src/"
```

### CLI Utility Subcommands

```bash
rylow doctor              # Probe terminal capabilities (color depth, Unicode, TTY)
rylow auth status         # Check configured providers and credential sources
rylow model list          # List available models from the catalog
rylow provider list       # List configured LLM providers
rylow resume              # List and resume saved sessions
rylow completion bash     # Generate shell completions (bash, zsh, fish, powershell)
```

---

## Configuration & Credentials

Rylow resolves configuration hierarchically:

1. **Global Settings**: `~/.rylow/settings.json`
2. **Project Settings**: `.rylow/settings.json` (and `.rylow/settings.local.json`)
3. **Project Instructions**: `AGENTS.md` in your workspace root (run `/init` to generate a starter file)

Credentials are resolved from environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, etc.), the OS keychain (optional), or permission-restricted local storage (`0600`) inside `~/.rylow/`.

## Guides

- [Install](./guide/INSTALL.md)
- [Usage, slash commands and keys](./guide/USAGE.md)
- [Providers](./guide/PROVIDERS.md)
- [Configuration and themes](./guide/CONFIG.md)
- [MCP servers](./guide/MCP.md)
- [Security model](./guide/SECURITY.md)
- [Troubleshooting](./guide/TROUBLESHOOTING.md)

---

## How It Is Built (Architecture)

Rylow is written in strict TypeScript (`Node >= 22.19.0`) as a layered monorepo with zero circular dependencies and a small set of runtime dependencies (listed in each package's `package.json`). It uses Node's built-in `node:sqlite` module rather than native C++ addons so installation works cleanly across Windows, macOS, and Linux.

### Monorepo Packages

| Package | Responsibility |
| :--- | :--- |
| [`@rylow-ai/cli`](./packages/cli) | Bundled CLI entry point (`tsdown`), interactive loop, onboarding, slash commands, headless runner |
| [`@rylow/core`](./packages/core) | Agent turn state machine, policy engine, session store, shadow-git checkpoints, context compaction, orchestrator |
| [`@rylow/ai`](./packages/ai) | Protocol codecs (`openai-chat`, `openai-responses`, `anthropic-messages`, `google-genai`), SSE streaming, model catalog, auth |
| [`@rylow/tui`](./packages/tui) | Differential terminal renderer, capability detection, theme tokens, composer, selectors, diff & tool cards |
| [`@rylow/tools`](./packages/tools) | Canonical built-in filesystem, search, git, shell, and verification tools |
| [`@rylow/sandbox`](./packages/sandbox) | Workspace path jail, shell command risk classifier, secret redaction, OS sandbox adapters |
| [`@rylow/integrations`](./packages/integrations) | MCP client (stdio & Streamable HTTP), OAuth PKCE, ACP server, LSP client, web fetch/search |
| [`@rylow/protocol`](./packages/protocol) | Shared Zod schemas, event types, error taxonomy, and tool contracts |
| [`@rylow/bench`](./packages/bench) | Offline benchmark suites (long-context, multi-agent, TUI performance) |
| [`@rylow/testkit`](./packages/testkit) | Deterministic mock providers, fake clocks, and repository fixtures |

### Building and Testing from Source

```bash
# Clone and install dependencies
git clone https://github.com/shaik-raiyan/rylow.git
cd rylow
npm ci

# Build the CLI bundle
npm run build

# Run the full offline test suite
npm test

# Verify lint, types, and layer boundaries
npm run lint
npm run typecheck
npm run check:deps

# Run Rylow locally from source
node packages/cli/dist/cli.mjs
```

---

## License

[Apache-2.0](./LICENSE)
