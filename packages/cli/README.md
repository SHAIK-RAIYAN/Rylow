<div align="center">

<img src="https://raw.githubusercontent.com/SHAIK-RAIYAN/Rylow/main/assets/rylow-banner.webp" alt="Rylow" width="720" />

### The AI coding agent for your terminal. Any model: free, local, or your own key.

[![npm](https://img.shields.io/npm/v/%40rylow-ai%2Fcli?color=9D7CFF&label=npm)](https://www.npmjs.com/package/@rylow-ai/cli)
[![CI](https://github.com/SHAIK-RAIYAN/Rylow/actions/workflows/ci.yml/badge.svg)](https://github.com/SHAIK-RAIYAN/Rylow/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.19-339933.svg)](https://nodejs.org/)

```bash
npx @rylow-ai/cli
```

</div>

Rylow reads your code, makes changes, runs commands and checks its own work. It asks before anything
risky, and `/undo` puts your files back. No account, no telemetry, no subscription.

> **Alpha.** Expect rough edges. See [known issues](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/KNOWN_ISSUES.md).

## Why Rylow

**Start free, in seconds.** Rylow finds local models on its own (Ollama, LM Studio, llama.cpp, vLLM,
Jan) and lists free cloud models first. Bring a key for OpenAI, Anthropic, Google, Groq, DeepSeek,
Mistral, xAI and more, or point it at any OpenAI-compatible endpoint. Switch models mid-chat with `/model`.

**Works well with small models.** Tool calls are repaired and validated, models without native tool calling
get a text fallback, and the agent notices when it is going in circles.

**Safe by default.** Every edit and command is checked against your mode and rules. File access stays inside
your project, secrets are redacted, and commands can run in an OS sandbox (bubblewrap, Seatbelt, WSL or
Docker). Every change is checkpointed, so `/undo` restores your files.

**A terminal UI that stays out of the way.** Fullscreen, fast and quiet: streaming markdown, syntax
highlighting, word-level diffs, and calm animations that stop when idle. 21 themes, including Catppuccin,
Tokyo Night, Gruvbox, Dracula, Rosé Pine, Nord, GitHub and Solarized, with light and dark variants.

**Talk instead of type.** Hold `Space` to dictate, with a free speech model that runs on your machine and
knows developer words. Or use your own Deepgram key. Your words land in the input box; nothing is sent
until you press `Enter`.

**Built for real work.** Long sessions with context compaction, resume and full-text recall. Sub-agents that
work in parallel in their own git worktrees. MCP servers, agent skills, hooks, and an Agent Client Protocol
server for editors.

## Install

Requires [Node.js](https://nodejs.org) 22.19 or newer. Windows, macOS and Linux.

```bash
npx @rylow-ai/cli               # try it without installing
npm install -g @rylow-ai/cli    # or install the rylow command
```

Then run `rylow` in your project folder, pick a model, and ask:

```text
> fix the failing test in src/auth.ts
```

## Everyday commands

| Command | What it does |
| :-- | :-- |
| `/connect` | Add a provider or API key |
| `/model` | Switch model |
| `/mode` | Choose when Rylow asks first |
| `/undo` | Restore the files Rylow changed |
| `/diff` | Show your changes |
| `/theme` | Pick a theme |
| `/voice` | Set up voice input |
| `/settings` | All settings in one place |
| `/resume` | Continue an earlier chat |
| `/help` | All commands and keys |

**Keys:** `Enter` send · `Shift+Enter` new line · `Esc` stop · `Shift+Tab` change mode · hold `Space` talk · `?` shortcuts

## Scripts and CI

Run one task without the UI, with JSON events for tools:

```bash
rylow run "add tests for src/utils.ts"
rylow run "update the changelog" --json --yes
```

## Docs

[Install](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/INSTALL.md) · [Usage](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/USAGE.md) · [Providers](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/PROVIDERS.md) · [Headless](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/HEADLESS.md) · [Config](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/CONFIG.md) · [Themes](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/THEMES.md) · [MCP](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/MCP.md) · [Security](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/SECURITY.md) · [Troubleshooting](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/guide/TROUBLESHOOTING.md)

## Contributing

Contributions are welcome: read [CONTRIBUTING.md](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/CONTRIBUTING.md).
Report security issues privately, see [SECURITY.md](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/SECURITY.md).

## License

Copyright © 2026 Shaik Raiyan. Licensed under the [GNU AGPL-3.0](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/LICENSE).

You can use, study, change and share Rylow freely. If you share a modified version, or run one as a
service, you must publish its source under the same license. The Rylow name and logo are not covered by
the license.
