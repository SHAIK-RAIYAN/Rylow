<div align="center">

<a href="https://rylow.vercel.app/"><img src="./assets/rylow-banner.webp" alt="Rylow: the AI coding agent for your terminal" width="820" /></a>

**An AI coding agent for your terminal. Any model: free, local, or your own key.**

[![npm](https://img.shields.io/npm/v/%40rylow-ai%2Fcli?color=9D7CFF&label=npm)](https://www.npmjs.com/package/@rylow-ai/cli)
[![CI](https://github.com/SHAIK-RAIYAN/Rylow/actions/workflows/ci.yml/badge.svg)](https://github.com/SHAIK-RAIYAN/Rylow/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.19-339933.svg)](https://nodejs.org/)

</div>

Rylow reads your code, makes changes, runs commands and checks its work, and asks before anything risky.
It runs on Windows, macOS and Linux.

> **Status:** alpha. Expect rough edges. See [known issues](./KNOWN_ISSUES.md).

## Install

Requires [Node.js](https://nodejs.org) 22.19 or newer.

```bash
npx @rylow-ai/cli          # try it
npm install -g @rylow-ai/cli
rylow                      # start in your project folder
```

## Quick start

<a href="https://rylow.vercel.app/video/quickstart-1080.mp4"><img src="./assets/rylow-quickstart.webp" alt="Quick start: install Rylow, run it in a project, ask for a fix, approve the edit, tests pass" width="820" /></a>

<sub>Quick start, 38 s. Click to watch it in full.</sub>

1. Run `rylow` in a project folder.
2. Pick a model: a **free** one, a **local** one (Ollama, LM Studio, llama.cpp, vLLM, Jan are found automatically), or **your own API key**.
3. Ask: `fix the failing test in src/auth.ts`

## Features

- **Any model**: 19 providers plus any OpenAI-compatible endpoint. Switch with `/model` without losing your chat.
- **Safe by default**: asks before edits and commands, stays inside your folder, `/undo` restores files.
- **Clean terminal UI**: streaming markdown, syntax highlighting, word-level diffs, themes (auto, dark, light, OLED, high contrast).
- **Built for long sessions**: context compaction, session resume, full-text recall.
- **Extensible**: MCP servers, agent skills, headless mode for scripts and CI.

## Commands

| Command | What it does |
| :-- | :-- |
| `/connect` | Add a provider or API key |
| `/model` | Switch model |
| `/mode` | Choose when Rylow asks first |
| `/undo` | Restore files Rylow changed |
| `/diff` | Show your changes |
| `/compact` | Free up context |
| `/resume` | Continue an earlier chat |
| `/help` | All commands and keys |

Keys: `Enter` send · `Shift+Enter` new line · `Esc` stop · `Shift+Tab` change mode · `?` shortcuts

Run once without the UI:

```bash
rylow run "add tests for src/utils.ts"
```

## Docs

[Install](./guide/INSTALL.md) · [Usage](./guide/USAGE.md) · [Headless](./guide/HEADLESS.md) · [Providers](./guide/PROVIDERS.md) · [Config](./guide/CONFIG.md) · [MCP](./guide/MCP.md) · [Security](./guide/SECURITY.md) · [Troubleshooting](./guide/TROUBLESHOOTING.md)

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) to get started.
Report security issues privately, see [SECURITY.md](./SECURITY.md).

## License

Copyright © 2026 Shaik Raiyan. Licensed under the [GNU AGPL-3.0](./LICENSE).

You can use, study, change and share Rylow freely. If you share a modified version, or run one as a
service, you must publish its source under the same license. The Rylow name and logo are not covered by
the license.
