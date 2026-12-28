<div align="center">

<a href="https://shaik-raiyan.github.io/Rylow/"><img src="https://cdn.jsdelivr.net/npm/@rylow-ai/cli@latest/assets/rylow-banner.webp" alt="Rylow" width="720" /></a>

### The AI coding agent for your terminal.
Any model: free, local, or your own key.

[![npm](https://img.shields.io/npm/v/%40rylow-ai%2Fcli?color=9D7CFF&label=npm)](https://www.npmjs.com/package/@rylow-ai/cli)
[![downloads](https://img.shields.io/npm/dm/%40rylow-ai%2Fcli?color=9D7CFF)](https://www.npmjs.com/package/@rylow-ai/cli)
[![license](https://img.shields.io/badge/license-AGPL--3.0-blue)](#license)
[![node](https://img.shields.io/badge/node-%E2%89%A522.19-339933)](https://nodejs.org/)

**[Website](https://shaik-raiyan.github.io/Rylow/)** · **[Docs](https://shaik-raiyan.github.io/Rylow/docs/)**

</div>

```bash
npx @rylow-ai/cli
```

Rylow reads your code, edits files, runs commands and checks its own work. It asks before anything
risky, and `/undo` puts your files back. No account, no telemetry.

> **Alpha.** Expect rough edges.

## Install

Node.js 22.19 or newer, on Windows, macOS or Linux.

```bash
npm install -g @rylow-ai/cli
rylow
```

Pick a model the first time, then ask:

```text
> fix the failing test in src/auth.ts
```

## What you get

- **Any model.** Local servers (Ollama, LM Studio, llama.cpp, vLLM, Jan) are found on their own, free
  cloud models are listed first, or bring a key for OpenAI, Anthropic, Google, Groq, DeepSeek, Mistral,
  xAI and more. Switch mid-chat with `/model`.
- **Asks first.** Five modes decide what runs without asking. File access stays in your project, secrets
  are redacted, and every change is checkpointed for `/undo`.
- **Voice.** Hold `Space` to talk. The speech model runs on your machine; nothing is sent until `Enter`.
- **Long sessions.** Resume, recall, automatic compaction, sub-agents in their own git worktrees, MCP
  servers, skills and hooks.
- **Scripts and CI.** `rylow run "task" --json` streams JSON events and exits with a meaningful code.

## Commands

| | |
| :-- | :-- |
| `/model` · `/connect` | Switch model, add a provider |
| `/mode` | When Rylow asks first |
| `/undo` · `/diff` | Restore files, see changes |
| `/voice` · `/theme` | Talk, pick one of 21 themes |
| `/resume` · `/recall` | Continue or search a chat |
| `/settings` · `/help` | Everything else |

`Enter` send · `Shift+Enter` new line · `Esc` stop · `Shift+Tab` mode · `?` keys

## Docs

[Install](https://shaik-raiyan.github.io/Rylow/docs/install/) ·
[Models](https://shaik-raiyan.github.io/Rylow/docs/models/) ·
[Modes](https://shaik-raiyan.github.io/Rylow/docs/modes/) ·
[Commands](https://shaik-raiyan.github.io/Rylow/docs/commands/) ·
[Voice](https://shaik-raiyan.github.io/Rylow/docs/voice/) ·
[Scripts and CI](https://shaik-raiyan.github.io/Rylow/docs/headless/) ·
[Configuration](https://shaik-raiyan.github.io/Rylow/docs/config/) ·
[Security](https://shaik-raiyan.github.io/Rylow/docs/security/) ·
[Troubleshooting](https://shaik-raiyan.github.io/Rylow/docs/troubleshooting/)

## License

Copyright © 2026 Shaik Raiyan. [AGPL-3.0](https://www.npmjs.com/package/@rylow-ai/cli?activeTab=code):
use, study, change and share it. If you share a modified version or run one as a service, publish its
source under the same license. The Rylow name and logo are not covered by the license.
