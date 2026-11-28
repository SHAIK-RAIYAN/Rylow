<div align="center">

<img src="https://raw.githubusercontent.com/SHAIK-RAIYAN/Rylow/main/assets/rylow-banner.webp" alt="RYLOW — Terminal AI Coding Agent" width="760" />

<br />

**A terminal-native, multi-provider AI coding agent built for speed, safety, and control.**

[![npm package](https://img.shields.io/npm/v/%40rylow-ai%2Fcli?color=9D7CFF&label=%40rylow-ai%2Fcli)](https://www.npmjs.com/package/@rylow-ai/cli)
[![Node.js >= 22.19](https://img.shields.io/badge/Node.js-%3E%3D22.19.0-339933.svg)](https://nodejs.org/)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](https://github.com/SHAIK-RAIYAN/Rylow/blob/main/LICENSE)

</div>

---

## Install & Run

Requires **Node.js >= 22.19.0**.

```bash
# Run immediately without installing globally
npx -y @rylow-ai/cli@next

# Or install globally with npm
npm install -g @rylow-ai/cli@next
rylow

# Or run with Bun
bunx @rylow-ai/cli@next
```

---

## Why Rylow

Rylow gives you an interactive AI coding agent directly inside your terminal without vendor lock-in, fragile terminal rendering, or uncontrolled file edits:

- **Switch Models Anytime**: Move between OpenAI, Anthropic, Google Gemini, DeepSeek, xAI, Mistral, Groq, OpenRouter, Ollama, and 10 other providers mid-conversation without losing context.
- **Work Safely with `/undo`**: Every file modification is captured automatically in a hidden shadow-git checkpoint. Revert unintended edits instantly without touching your repository's real git history.
- **Built-In Path Jail & Risk Controls**: Tools are classified by risk (`R0`–`R3`), confined to your workspace directory, and gated by your chosen approval mode (`ask`, `plan`, `auto-edit`, `auto`, or `yolo`).
- **Clean Terminal UX**: Enclosed multiline prompt box, arrow-key menus (`/model`, `/effort`, `/theme`), `/` slash-command autocomplete, and 8 adaptive color themes.
- **Zero Native Addons**: Uses Node's built-in `node:sqlite` FTS5 engine for fast full-text session recall and context compaction.

---

## Quick Start

1. Run `rylow` in any project directory.
2. On first launch, follow the interactive setup wizard to choose your provider, model, reasoning effort, and API key (or choose **Ollama** for offline local models with no API key).
3. Type a coding task in plain English, or type `/` to browse slash commands.

### Essential Slash Commands

| Command | Purpose |
| :--- | :--- |
| `/help [topic]` | Browse interactive help guides or print command reference |
| `/setup` | Run the provider, model, and API key setup wizard |
| `/model [id]` | Open the interactive model selector or switch directly |
| `/effort [level]` | Set reasoning effort (`minimal`, `low`, `medium`, `high`, `max`) |
| `/theme [name]` | Switch theme (`rylow-dark`, `tokyo-night`, `nord`, `solarized-dark`, etc.) |
| `/mode [mode]` | Switch approval mode (`ask`, `plan`, `auto-edit`, `auto`, `yolo`) |
| `/login` / `/logout` | Manage provider API keys |
| `/undo` | Revert recent file changes via shadow-git checkpoints |
| `/review` | Run parallel code review on your current git diff |
| `/mcp` | Manage Model Context Protocol (MCP) servers |
| `/skills` | Manage Agent Skills (`.agents/skills/`) |
| `/compact` | Compress conversation history to save context tokens |
| `/recall <query>` | Search past session messages and tool outputs |
| `/resume` | Resume a previous session |

### Headless & CLI Commands

```bash
rylow run "Write unit tests for src/auth.ts"          # Run a single prompt
rylow run --json "Review current git diff"           # Output structured NDJSON
rylow doctor                                         # Check terminal capabilities
rylow auth status                                    # Inspect configured API keys
rylow acp                                            # Start Agent Client Protocol server
```

---

## Source & Documentation

- **GitHub Repository**: [https://github.com/SHAIK-RAIYAN/Rylow](https://github.com/SHAIK-RAIYAN/Rylow)
- **License**: Apache-2.0
