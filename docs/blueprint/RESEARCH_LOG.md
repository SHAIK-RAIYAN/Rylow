# Research Log

**Purpose.** A chronological record of how the Rylow blueprint research was done: what was run, what it found, what was checked by hand, and what is still unknown. It lets a reader judge how strong the evidence is behind each decision.
**Research date:** 2026-11-15 (all times are local and approximate).
**Constraint observed:** no paid accounts, LLM provider API calls, cloud resources or subscriptions were used for the research itself. Web pages and the public npm registry were read only.

Evidence legend: ✅ verified by 3-vote check · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking.

---

## Entry 1 — Scoping

- **Input:** the owner's brief (product vision, feature lists) plus `RYLOW_CLAUDE_RESEARCH_PROMPT.md`, which asks for research workstreams A–F and a large documentation tree.
- **Decision:** run the `deep-research` workflow, with the brief condensed into one research question that has five angles: (1) reference projects, (2) providers and auth, (3) TUI stack, (4) agent harness, context and multi-agent, (5) tools, integrations, security and distribution.
- **Note:** the owner allowed changes to the folder structure. The blueprint keeps every required topic. Where files were consolidated, `README.md` maps the original file names to their new locations.

## Entry 2 — Deep-research pass 1 (run `wf_f2d6ce47-dd2`)

| Metric | Value |
|---|---|
| Agents | 106 (0 errors) |
| Subagent tokens | 4,654,917 |
| Tool calls | 500 |
| Duration | ~11.1 min (666,952 ms) |
| Angles | Reference agent architectures (primary repos) · Provider APIs, OAuth/subscription terms, free tiers · TUI framework benchmarks and terminal capabilities · Context engineering and multi-agent practice · Protocols, sandboxing, secrets and npm distribution |
| Sources fetched | 24 (1 URL duplicate removed; 2 sources rated "unreliable" and contributed 0 claims) |
| Claims extracted | 110 |
| Claims verified (3 voters each) | 25 (5 dropped by budget) |
| Confirmed / refuted / unverified | **22 / 3 / 0** |
| Synthesized findings | 12 |

**Outcome:** strong evidence on Pi's architecture, pi-tui rendering, OpenTUI packaging, kitty keyboard detection, Anthropic and OpenAI auth policy, the Gemini free tier and data use, DeepSeek reasoning replay, and Anthropic compaction guidance.
**Refuted:** OpenCode Tab build/plan model (1-2), Hermes concurrency and budgets (0-3), Hermes compression thresholds (1-2).
**Gaps:** MCP, ACP, LSP and Skills; OS sandboxing; keychains; Codex, Cline, OpenHands and Claw Code; most providers; Ink and Ratatui; Windows console behavior.
**Owner decision (AskUserQuestion):** "Fill gaps, then write (Recommended)".

## Entry 3 — Raw outputs preserved

Copied `pass1-result.json` and `pass1-journal.jsonl` into `research/raw/` so they survive scratch-directory cleanup.

## Entry 4 — Local tool check

- Workspace `C:\rylow` was empty before the blueprint was written (inspected first; no user data at risk).
- `pandoc`, `xelatex` and `wkhtmltopdf` are **absent**. The Python `weasyprint` and `reportlab` packages are **absent**.
- **Microsoft Edge** is present (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`) and can print HTML to PDF headlessly. That is the planned free route for `LEARNING_GUIDE.pdf`.
- Node.js **v24.22.0** is installed.

## Entry 5 — Deep-research pass 2 (run `wf_336ca140-557`)

| Metric | Value |
|---|---|
| Agents | 107 (0 errors) |
| Subagent tokens | 5,104,567 |
| Tool calls | 502 |
| Duration | ~9.8 min (586,469 ms) |
| Angles | Integration protocols (MCP/ACP/LSP/Skills) · Per-OS sandboxing and credential storage · Reference agent projects · Remaining LLM providers and local runtimes · TUI libraries, terminal capabilities and npm distribution |
| Sources fetched | 25 (1 secondary: releases.sh) |
| Claims extracted | 124 |
| Claims verified | 25 (5 dropped by budget) |
| Confirmed / refuted / unverified | **23 / 2 / 0** |
| Synthesized findings | 13 |

**Outcome:**
- MCP 2026-07-28: stateless operation, MRTR, deprecations, OAuth, CIMD.
- ACP architecture.
- The Agent Skills spec.
- Codex sandbox modes and the bubblewrap move.
- srt for macOS and Linux, plus its Windows alpha.
- The Gemini CLI sandbox backends.

**Refuted:**
- ACP SDK package metadata (0-3). The npm registry check later contradicts this refutation; see Entry 6.
- Codex per-OS mechanism description (1-2).

**Gaps closed only by 📄 extraction:** none of these were adversarially verified.
- Ink 7/8, Node LTS schedule, npm trusted publishing, Bun on Windows, Windows Terminal 1.22 (OSC 10/11 queries, ConPTY).
- Node permission model.
- OpenCode V2 permissions, Cline, OpenHands.
- Z.ai coding-plan allowlist, Kimi Code third-party use, xAI reasoning, OpenRouter free limits, the Ollama Anthropic-compatible API.
- MCP TS SDK v2.4.

**Raw:** `research/raw/pass2-result.json` and `pass2-journal.jsonl`.

## Entry 6 — Direct npm registry checks 🔎

Command pattern: `npm view <pkg> version license engines.node deprecated time.modified --json`.

| Package | Version | License | engines.node | Last modified |
|---|---|---|---|---|
| ink | 8.0.0 | MIT | >=22 | 2026-10-03 |
| @opentui/core | 0.9.0 | MIT | >=26.4.0 | 2026-11-14 |
| @earendil-works/pi-tui | 1.5.2 | MIT | >=22.19.0 | 2026-11-10 |
| @earendil-works/pi-ai | 1.5.2 | MIT | >=22.19.0 | 2026-11-10 |
| @earendil-works/pi-coding-agent | 1.5.2 | MIT | >=22.19.0 | 2026-11-10 |
| @modelcontextprotocol/client | 2.4.0 | Apache-2.0 | >=20 | 2026-10-23 |
| @modelcontextprotocol/sdk | 1.32.2 | MIT | >=18 | 2026-10-23 |
| @agentclientprotocol/sdk | 2.7.0 | Apache-2.0 | (none) | 2026-11-14 |
| @napi-rs/keyring | 2.1.2 | MIT | >= 10 | 2026-10-19 |
| keytar | 7.9.0 | MIT | (none) | 2025-07-30 (metadata) |
| zod | 4.6.7 | MIT | (none) | 2026-10-12 |
| string-width | 9.0.0 | MIT | >=22 | 2026-11-11 |
| @xterm/headless | 6.0.0 | MIT | (none) | 2026-11-08 |
| vscode-jsonrpc | 10.0.0 | MIT | >=14.17.0 | 2026-10-22 |
| vscode-languageserver-protocol | 3.18.5 | MIT | (none) | 2026-10-22 |
| web-tree-sitter | 0.27.2 | MIT | (none) | 2026-11-07 |
| @anthropic-ai/sandbox-runtime | 0.0.83 | Apache-2.0 | >=22.12.0 | 2026-11-13 |
| openai | 7.57.0 | Apache-2.0 | >=22.0.0 | 2026-11-13 |
| @anthropic-ai/sdk | 1.8.0 | Apache-2.0 | (none) | 2026-11-10 |
| @google/genai | 3.3.0 | Apache-2.0 | >=22.0.0 | 2026-11-12 |
| vitest | 5.1.0 | MIT | ^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0 | 2026-11-02 |
| typescript | 7.0.2 | Apache-2.0 | >=16.20.0 | 2026-11-14 |
| tsdown | 0.23.7 | MIT | ^22.18.0 \|\| ^24.11.0 \|\| >=26.0.0 | 2026-11-06 |
| @biomejs/biome | 2.6.7 | MIT OR Apache-2.0 | >=14.21.3 | 2026-11-11 |
| execa | 10.2.1 | MIT | >=22 | 2026-10-23 |
| shiki | 4.6.0 | MIT | >=20 | 2026-11-02 |
| marked | 18.2.0 | MIT | >= 20 | 2026-11-09 |
| chalk | 6.0.1 | MIT | >=22 | 2026-09-27 |
| supports-color | 11.0.0 | MIT | >=22 | 2026-07-26 |
| better-sqlite3 | 13.2.0 | MIT | >=22 | 2026-11-14 |
| diff | 9.0.0 | BSD-3-Clause | >=0.3.1 | 2026-04-13 |
| ignore | 7.0.14 | MIT | >= 4 | 2026-10-23 |
| fast-glob | 3.3.3 | MIT | >=8.6.0 | 2025-01-05 |
| picomatch | 4.0.7 | MIT | >=12 | 2026-08-24 |
| @vscode/ripgrep | 1.18.0 | MIT | (none) | 2026-06-26 |
| undici | 8.12.4 | MIT | >=22.19.0 | 2026-11-05 |
| yaml | 2.9.1 | ISC | >= 14.6 | 2026-09-11 |
| simple-git | 4.0.2 | MIT | (none) | 2026-09-26 |
| cross-spawn | 7.0.6 | MIT | >= 8 | 2024-11-18 |

Additional checks:
- `npm view @rylow/cli` returns **E404 Not Found**, so the name was unclaimed on 2026-11-15. The `@rylow` npm org still has to be created by the owner.
- `ink` peerDependencies: `react >=19.3.0`, `@types/react >=19.3.0`, `react-devtools-core >=6.1.2`.
- `@opentui/core` optionalDependencies: 8 platform packages (linux x64/arm64, glibc and musl; darwin x64/arm64; win32 x64/arm64).
- `@earendil-works/pi-tui` dependencies: `marked 18.0.11`, `marked-cjk-friendly 0.1.2`, `get-east-asian-width 1.6.0`. No native modules.
- `gh` CLI is not installed, so GitHub repo metadata (for example whether keytar's repo is archived) **was not checked**. Treat keytar's maintenance status as 🧠.

## Entry 7 — Local runtime checks

- `node:sqlite` on **Node 24.22.0 / Windows 11** works: in-memory DB, `CREATE VIRTUAL TABLE … USING fts5`, and a `MATCH` query returns rows. **FTS5 is available.**
- `node --help` lists `--permission`, `--allow-fs-read`, `--allow-fs-write`, `--allow-wasi` and `--no-experimental-sqlite`. That confirms node:sqlite is on by default in this build.
- `Intl.Segmenter` is available (V8 13.6), so grapheme segmentation is possible without dependencies.

## Entry 8 — Blueprint writing

The core normative documents were written first: `CANONICAL_SPEC.md`, `TECH_STACK_DECISION.md` and `ARCHITECTURE.md`. Topic documents were then written in parallel by bounded writer agents, each told to treat those three files as normative and to log conflicts under `_audit/`. A consistency audit and gap analysis follow (see `GAP_ANALYSIS.md`).

## Known weaknesses of this research

1. Only 50 of 234 extracted claims went through 3-vote verification. Many details in the blueprint are 📄 (primary-source extraction) and are labeled that way.
2. There is **no direct evidence** about **Claw Code**'s current state, **Ink vs pi-tui performance** (no benchmark was run), **Groq, Mistral, Qwen, Cerebras, Together, Fireworks, Bedrock, Azure, Cohere**, **GitHub and Vercel MCP servers**, **web-search API free tiers**, or **keychain behavior on headless Linux**. All of these are marked 🧠 or as open questions.
3. Model IDs, prices, free tiers and auth programs change monthly. Every such fact has a date and source, and the catalog design treats them as refreshable data.
4. Secondary or blog sources (steipete.me, cognition.ai, releases.sh) are labeled and used only for context.
