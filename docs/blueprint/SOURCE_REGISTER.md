# Source Register

**Purpose.** Lists every source behind a claim in the Rylow blueprint: what it is, who publishes it, when it was checked, and what it supports.
**Date checked:** 2026-11-15 for every entry unless noted. **Type:** P = primary (official docs, spec, repo, registry); S = secondary; B = blog/opinion; U = rated unreliable by the research harness (fetched, not used for claims).
**Evidence levels:** ✅ verified by 3-vote check · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry. Pass = research pass that fetched it.

> Fast-changing sources (model IDs, pricing, auth programs, SDK versions) are marked ⚡. Re-check them before relying on them in code.

## A. Reference projects

| # | Title | Org | URL | Type | Pass | Claims supported |
|---|---|---|---|---|---|---|
| A1 | Pi monorepo README | Earendil Works | https://github.com/earendil-works/pi | P | 1 | ✅ Package layering (pi-ai, pi-agent-core, pi-coding-agent, pi-tui, pi-durable, pi-telemetry); run modes interactive/print-JSON/RPC/SDK; no built-in permissions or sandbox; no subagents or plan mode by design; 📄 Node ≥ 22.19, MIT, `npm i -g --ignore-scripts` install |
| A2 | pi-tui README (v0.80.2) and dist/tui.js | Earendil Works (via jsDelivr) | https://cdn.jsdelivr.net/npm/@earendil-works/pi-tui@0.80.2/README.md | P | 1 | ✅ Differential rendering strategy, DEC 2026 synchronized output; 📄 inline main-screen, kitty keyboard, bracketed paste, component model |
| A3 | OpenCode README | Anomaly | https://github.com/anomalyco/opencode | P | 1 | ✅ `@opencode/cli` scoped npm package; install channels; OpenTUI pinned in root package.json; ❌ Tab build/plan claim refuted |
| A4 | OpenCode V2 permissions docs ⚡ | Anomaly | https://opencode.ai/v2/docs/permissions/ | P | 2 | 📄 Rule model (action, resource, effect); allow/ask/deny; last match wins; built-in agents build/plan/explore/title/summary; default allows all; shell command scanner |
| A5 | Hermes Agent developer guide: agent loop | Nous Research | https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop | P | 1 | ✅ Python AIAgent, conversation_loop.py, turn_*.py phases, three API modes normalized to OpenAI dicts; ❌ concurrency/budget and compression-threshold claims refuted |
| A6 | OpenAI Codex CLI reference ⚡ | OpenAI | https://developers.openai.com/codex/cli/reference | P | 2 | 📄 `codex exec --json`; `codex sandbox`; MCP client config; `codex login` methods; approval policies on-request/never |
| A7 | Codex sandboxing concept page ⚡ (moved to learn.chatgpt.com) | OpenAI | https://developers.openai.com/codex/concepts/sandboxing | P | 1, 2 | ✅ Three sandbox modes, workspace-write default, network off, `--yolo`, bubblewrap since 0.115, WSL1 unsupported; ❌ per-OS "MXC" detail refuted |
| A8 | Cline Plan & Act docs | Cline Bot Inc. | https://docs.cline.bot/core-workflows/plan-and-act | P | 2 | 📄 Plan mode read-only, Act mode edits; separate models per mode; Apache-2.0; CLI `cline` package with `--acp`, `--json`, `--yolo` |
| A9 | OpenHands Docker sandbox docs | All Hands AI | https://docs.openhands.dev/openhands/usage/sandboxes/docker.md | P | 2 | 📄 Docker default sandbox, SANDBOX_VOLUMES mounts, port assignment, runtime image hashing, MIT license |
| A10 | Gemini CLI sandbox docs ⚡ | Google | https://geminicli.com/docs/cli/sandbox/ | P | 2 | ✅ Seatbelt/Docker/Podman/Windows icacls/gVisor/LXC backends; six Seatbelt profiles; Gemini CLI superseded by Antigravity CLI (2026-06-18) |
| A11 | Gemini CLI permissive-open.sb profile | Google | https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md | P | 2 | ✅ Profile starts from `(deny default)`; write scope; denies credential files |

## B. Providers and auth

| # | Title | Org | URL | Type | Pass | Claims supported |
|---|---|---|---|---|---|---|
| B1 | Claude Code legal & compliance ⚡ | Anthropic | https://code.claude.com/docs/en/legal-and-compliance | P | 1 | ✅ Third parties may not offer Claude.ai login or route plan credentials; must use API keys or a cloud provider; no collecting session tokens |
| B2 | Sign in with ChatGPT ⚡ (redirects to learn.chatgpt.com/docs/sign-in-with-chatgpt) | OpenAI | https://developers.openai.com/codex/sign-in-with-chatgpt | P | 1 | ✅ Partner program; sign-in and plan usage are separate permissions; listed partners; client ID request required |
| B3 | Using your ChatGPT plan in other apps | OpenAI | https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites | U | 1 | none (fetch unreliable) |
| B4 | Gemini API pricing ⚡ (redirects to aistudio.google.com/docs/pricing) | Google | https://ai.google.dev/gemini-api/docs/pricing | P | 1 | ✅ Free tier models; free-tier data used to improve products; frontier models not free; 📄 Dec 1 2026 routing and price changes |
| B5 | Gemini API terms ⚡ (effective 2026-03-23) | Google | https://ai.google.dev/gemini-api/terms | P | 1 | ✅ Unpaid services data use; EEA/UK/CH paid terms apply to all |
| B6 | DeepSeek thinking mode guide ⚡ | DeepSeek | https://api-docs.deepseek.com/guides/thinking_mode/ | P | 1 | ✅ `reasoning_content` replay required with tools (else HTTP 400); 📄 effort mapping; sampling params ignored |
| B7 | xAI reasoning docs ⚡ | xAI | https://docs.x.ai/developers/model-capabilities/text/reasoning | P | 2 | 📄 reasoning_effort levels per model; rejected params; encrypted reasoning; base URL `https://api.x.ai/v1` |
| B8 | OpenRouter limits ⚡ | OpenRouter | https://openrouter.ai/docs/api/reference/limits | P | 2 | 📄 `:free` 20 rpm and 50/1000 per day; `/api/v1/key` usage endpoint; BYOK not counted |
| B9 | Z.ai devpack, other tools ⚡ | Zhipu / Z.ai | https://docs.z.ai/devpack/tool/others | P | 2 | 📄 GLM Coding Plan limited to an allowlist of tools; coding endpoints; best-effort support for general agents |
| B10 | Kimi Code third-party agents ⚡ (301 then 404; content from docs overview) | Moonshot AI | https://www.kimi.com/code/docs/en/third-party-agents.html | P | 2 | 📄 Members may use API keys in third-party coding tools; must send an honest User-Agent; coding endpoints |
| B11 | Ollama Anthropic compatibility | Ollama | https://docs.ollama.com/api/anthropic-compatibility | P | 2 | 📄 `/v1/messages` partial support; missing features; placeholder key locally |
| B12 | OpenAI Responses compaction guide ⚡ | OpenAI | https://developers.openai.com/api/docs/guides/compaction | P | 1 | 📄 Server-side `context_management.compact_threshold`; encrypted compaction item; `/responses/compact` |

## C. Terminal UI and platform

| # | Title | Org | URL | Type | Pass | Claims supported |
|---|---|---|---|---|---|---|
| C1 | OpenTUI README | Anomaly | https://cdn.jsdelivr.net/gh/anomalyco/opentui@main/README.md | P | 1 | ✅ Zig native core, React/Solid bindings; 📄 MIT; Bun 1.4.1 + Zig 0.17.1 to develop |
| C2 | "Signature flicker" article | Peter Steinberger | https://steipete.me/posts/2025/signature-flicker | B | 1 | 📄 Claude Code renderer rewrite; alt-screen downsides; OpenTUI terminal issues (dated); Pi named as reference differential renderer |
| C3 | Kitty keyboard protocol spec | Kovid Goyal | https://sw.kovidgoyal.net/kitty/keyboard-protocol/ | P | 1 | ✅ Detection via `CSI ? u` + DA1; flag bits; push/pop; separate stacks per screen |
| C4 | Ink releases ⚡ | Vadim Demedes | https://github.com/vadimdemedes/ink/releases | P | 2 | 📄 v7 (Node 22, React 19.2), v8 (React 19.3, incremental rendering), kitty auto-detect, alt screen, usePaste, Windows fixes |
| C5 | Windows Terminal Preview 1.22 | Microsoft | https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-22-release | P | 2 | 📄 OSC 10/11/12/4/17 queries; grapheme-aware measurement; new ConPTY; Sixel |
| C6 | Bun installation docs ⚡ | Oven | https://bun.com/docs/installation | P | 2 | 📄 Windows 10 1809+ support, x64/arm64, v1.4.4 current, macOS 13+, Linux kernel guidance |

## D. Context engineering and multi-agent

| # | Title | Org | URL | Type | Pass | Claims supported |
|---|---|---|---|---|---|---|
| D1 | Effective context engineering for AI agents | Anthropic | https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents | P | 1 | ✅ Compaction preserves decisions/bugs/details; tool-result clearing; 📄 just-in-time retrieval, context rot, structured notes, subagent condensed returns |
| D2 | Effective harnesses for long-running agents | Anthropic | https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents | P | 1 | 📄 Compaction not sufficient alone; initializer + coding agent; JSON feature list with `passes`; progress file; one feature per session |
| D3 | How we built our multi-agent research system | Anthropic | https://www.anthropic.com/engineering/multi-agent-research-system | P | 1 | 📄 ~15x token cost; coding less parallelizable; external memory; lightweight references; tool-description effects |
| D4 | Don't build multi-agents | Cognition | https://cognition.ai/blog/dont-build-multi-agents | B | 1 | 📄 Shared full context; conflicting implicit decisions; history compression model |
| D5 | Multi-agents working (follow-up) | Cognition | https://cognition.com/blog/multi-agents-working | B | 1 | 📄 Single writer; read-only subagents; fresh-context reviewer; map-reduce-and-manage |

## E. Protocols, security and distribution

| # | Title | Org | URL | Type | Pass | Claims supported |
|---|---|---|---|---|---|---|
| E1 | MCP spec 2025-11-25: Authorization | MCP project | https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization | P | 1, 2 | ✅ Auth optional, HTTP only, stdio uses env; RFC 9728 PRM; RFC 8414 + OIDC discovery; PKCE S256; registration priority; CIMD rules; 📄 RFC 8707 resource param; token rotation |
| E2 | MCP spec 2026-07-28 changelog ⚡ | MCP project | https://modelcontextprotocol.io/specification/2026-07-28/changelog | P | 2 | ✅ Stateless (no initialize/session), `_meta` version/capabilities, `server/discover`, MRTR, `resultType`, deprecations of Roots/Sampling/Logging/HTTP+SSE/DCR; 📄 tasks moved to extension, no SSE resumability |
| E3 | MCP versioning | MCP project | https://modelcontextprotocol.io/specification/versioning | P | 2 | ✅ Current version is 2026-07-28 |
| E4 | MCP 2026-07-28 deprecated features | MCP project | https://modelcontextprotocol.io/specification/2026-07-28/deprecated | P | 2 | ✅ Deprecation window ≥ 12 months |
| E5 | MCP 2026-07-28 authorization subpages | MCP project | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization | P | 2 | ✅ RFC 9207 `iss` validation; issuer-keyed credentials; DCR `application_type` |
| E6 | MCP TypeScript SDK releases ⚡ | releases.sh (aggregator) | https://releases.sh/modelcontextprotocol/mcp-typescript-sdk.md | S | 2 | 📄 v2.4.0 split packages; v1.32.2 maintained; supports both spec revisions; Apache-2.0 |
| E7 | Agent Client Protocol site and architecture | Zed Industries / ACP | https://agentclientprotocol.com/overview/architecture | P | 1, 2 | ✅ JSON-RPC over stdio; editor launches agent subprocess; notifications; reuses MCP types; 📄 v1 stable, v2 draft; multiple sessions per connection |
| E8 | ACP TypeScript SDK repo ⚡ | ACP | https://github.com/agentclientprotocol/typescript-sdk | P | 2 | ✅ Builder API (medium confidence); ❌ package metadata claim refuted (contradicted by 🔎 npm check) |
| E9 | Agent Skills specification | agentskills.io | https://agentskills.io/specification | P | 1, 2 | ✅ SKILL.md layout; name/description rules; optional fields; three-stage progressive disclosure; skills-ref validator |
| E10 | Anthropic sandbox-runtime (srt) ⚡ | Anthropic | https://github.com/anthropic-experimental/sandbox-runtime | P | 2 | ✅ Seatbelt/bubblewrap; proxy network filtering, deny by default; Apache-2.0; beta; Windows alpha design |
| E11 | Node.js Permissions API | OpenJS / Node.js | https://nodejs.org/api/permissions.html | P | 2 | 📄 Stable `--permission`; a seat belt, not a security boundary; symlinks not jailed; known gaps |
| E12 | npm trusted publishers ⚡ | GitHub / npm | https://docs.npmjs.com/trusted-publishers | P | 1, 2 | 📄 OIDC requirements (npm ≥ 11.5.1, Node ≥ 22.14.0), automatic provenance for public repo + package, `npm stage publish` default after 2026-09-03 |
| E13 | Node.js releases ⚡ | OpenJS / Node.js | https://nodejs.org/about/releases/ | P | 2 | 📄 LTS lines 26/24/22, v20 EOL, v27 alpha |
| E14 | Evolving the Node.js release schedule | OpenJS / Node.js | https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule | P | 2 | 📄 One major per year from v27; every line becomes LTS |
| E15 | Building the Codex Windows sandbox | OpenAI | https://openai.com/index/building-codex-windows-sandbox/ | U | 1 | none (fetch unreliable) |

## F. npm registry entries 🔎 (checked directly 2026-11-15)

Registry base: https://registry.npmjs.org/ . The versions, licenses and engines checked are listed in [RESEARCH_LOG.md](RESEARCH_LOG.md) Entry 6 and [TECH_STACK_DECISION.md](TECH_STACK_DECISION.md) §5.

| Package | URL | Claims supported |
|---|---|---|
| @rylow/cli | https://www.npmjs.com/package/@rylow/cli | Not found (E404), so the name is available |
| ink | https://www.npmjs.com/package/ink | 8.0.0, MIT, Node ≥ 22, peer React ≥ 19.3 |
| @opentui/core | https://www.npmjs.com/package/@opentui/core | 0.9.0, MIT, Node ≥ 26.4.0, 8 native optionalDependencies |
| @earendil-works/pi-tui | https://www.npmjs.com/package/@earendil-works/pi-tui | 1.5.2, MIT, Node ≥ 22.19.0, deps marked + get-east-asian-width |
| @modelcontextprotocol/client | https://www.npmjs.com/package/@modelcontextprotocol/client | 2.4.0, Apache-2.0, Node ≥ 20 |
| @modelcontextprotocol/sdk | https://www.npmjs.com/package/@modelcontextprotocol/sdk | 1.32.2, MIT, Node ≥ 18 |
| @agentclientprotocol/sdk | https://www.npmjs.com/package/@agentclientprotocol/sdk | 2.7.0, Apache-2.0 |
| @anthropic-ai/sandbox-runtime | https://www.npmjs.com/package/@anthropic-ai/sandbox-runtime | 0.0.83, Apache-2.0, Node ≥ 22.12.0 |
| @napi-rs/keyring | https://www.npmjs.com/package/@napi-rs/keyring | 2.1.2, MIT |
| keytar | https://www.npmjs.com/package/keytar | 7.9.0 latest (no recent version) |
| zod, string-width, @xterm/headless, vscode-jsonrpc, vscode-languageserver-protocol, web-tree-sitter, openai, @anthropic-ai/sdk, @google/genai, vitest, typescript, tsdown, @biomejs/biome, shiki, marked, diff, ignore, picomatch, yaml, undici, better-sqlite3, execa, chalk, supports-color, fast-glob, @vscode/ripgrep, simple-git, cross-spawn | https://www.npmjs.com/package/<name> | See RESEARCH_LOG Entry 6 |

## G. Background knowledge 🧠 (not fetched in this research; verify before relying)

| Topic | Suggested primary source |
|---|---|
| ECMA-48 / xterm control sequences (CSI, OSC 8/10/11/52/111) | https://invisible-island.net/xterm/ctlseqs/ctlseqs.html |
| Unicode East Asian Width and grapheme clusters | https://www.unicode.org/reports/tr11/ , https://www.unicode.org/reports/tr29/ |
| NO_COLOR convention | https://no-color.org/ |
| Server-Sent Events | https://html.spec.whatwg.org/multipage/server-sent-events.html |
| OAuth 2.1 draft, PKCE (RFC 7636), RFC 8707, RFC 9728 | https://datatracker.ietf.org/ |
| LSP 3.17/3.18 spec | https://microsoft.github.io/language-server-protocol/ |
| tree-sitter | https://tree-sitter.github.io/tree-sitter/ |
| SQLite FTS5 | https://www.sqlite.org/fts5.html |
| node:sqlite | https://nodejs.org/api/sqlite.html |
| npm `bin` and package.json | https://docs.npmjs.com/cli/configuring-npm/package-json#bin |
| git worktree | https://git-scm.com/docs/git-worktree |
| bubblewrap | https://github.com/containers/bubblewrap |
| OWASP Top 10 for LLM Applications | https://genai.owasp.org/ |
| GitHub REST API, GitHub MCP server | https://docs.github.com/rest , https://github.com/github/github-mcp-server |
| Vercel REST API and MCP | https://vercel.com/docs/rest-api |
| Ollama API | https://docs.ollama.com/api |
| llama.cpp server, vLLM, LM Studio | https://github.com/ggml-org/llama.cpp , https://docs.vllm.ai/ , https://lmstudio.ai/docs |
| Claw Code status | https://github.com/ultraworkers/claw-code (not fetched) |
