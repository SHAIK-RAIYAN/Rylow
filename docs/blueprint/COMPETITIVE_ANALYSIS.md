# Competitive Analysis

**Purpose.** Compare Rylow's reference projects, and two adjacent tools for context, on the dimensions that decide Rylow's design. Then state where Rylow competes ("the wedge") and where it deliberately doesn't.

**Scope.**
- Reference projects: Pi, Hermes Agent, OpenCode, Claw Code, OpenAI Codex CLI, OpenHands, Cline.
- Context only: Claude Code, and Gemini CLI (replaced by Antigravity CLI for unpaid-tier and Google One users on 2026-06-18).

**Date:** 2026-11-15. Every cell is ⚡ fast-changing.

**Evidence legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking · — = no data. Details and sources are in [research/AGENT_A_REFERENCE_PROJECTS.md](research/AGENT_A_REFERENCE_PROJECTS.md) and [SOURCE_REGISTER.md](SOURCE_REGISTER.md).

> Rylow copies **no source code, prompts, branding or assets** from these projects. Where Rylow uses a project as an npm *dependency* (pi-tui, MIT), it does so under that license, with attribution in THIRD_PARTY_NOTICES.

---

## 1. Comparison table

| Dimension | Pi | Hermes Agent | OpenCode | Claw Code | Codex CLI | OpenHands | Cline | *Claude Code (context)* | *Gemini CLI (legacy context)* |
|---|---|---|---|---|---|---|---|---|---|
| Language / runtime | TS, Node ≥ 22.19 ✅🔎 | Python ✅ | TS on Bun 📄 | — | Rust 🧠 | Python 🧠 | TS; CLI uses native platform binaries 📄 | TS 🧠 | TS 🧠 |
| TUI | pi-tui: inline, differential, DEC 2026 ✅ | — | OpenTUI (Zig core, Solid) ✅ | — | Ratatui 🧠; primary screen buffer 📄(blog) | Web UI and CLI 🧠 | IDE extension and CLI 📄 | Custom React renderer after flicker rewrite 📄(blog) | Rolled back an alt-screen TUI 📄(blog) |
| Providers / auth | Multi-provider pi-ai; `/login` subscription or key 📄; listed in OpenAI SIWC open-source integrations ✅ | chat_completions, Responses, Anthropic native ✅; SIWC plan-usage partner ✅ | Multi-provider 🧠; listed in OpenAI SIWC integrations ✅ | — | ChatGPT OAuth, device, API key 📄 | Multi-provider 🧠 | OAuth (cline, openai-codex, oca) and many API keys 📄 | Anthropic only | Google |
| Sandbox | **None built in**; containers via extensions ✅ | — | **None by default** (file access allowed outside worktree) 📄 | — | Seatbelt / bubblewrap / native Windows; 3 modes ✅📄 | Docker container (workspace mount is writable) 📄 | — 🧠 | srt (Seatbelt/bwrap) 🧠 (srt itself ✅) | Seatbelt, Docker/Podman, Windows icacls, gVisor ✅ |
| Permissions / approvals | Opt-in extension gate ✅ | — | allow/ask/deny rules, last match wins; deny beats saved approvals; refuses unparseable shell 📄 | — | Approval policy on-request/never; auto-review agent 📄 | — | Plan (read-only) / Act modes; `--yolo` 📄 | 🧠 | Tool-level sandboxing 📄 |
| Subagents | **Excluded by design** ✅ | Delegation exists (budgets ❌ refuted) | Built-in `general` subagent via @-mention; explore agent 📄 | — | 🧠 | 🧠 | 🧠 | Read-only subtask agents (as of 2025) 📄(blog) | 🧠 |
| Context management | 🧠; separate pi-durable package ✅ | Per-phase overflow/truncation handlers ✅; thresholds ❌ | summary agent 📄 | — | Responses server compaction (opaque) 📄 | Condensers 🧠 | 🧠 | Summarize + keep 5 recent files ✅ | 🧠 |
| MCP / ACP / Skills | Skills, extensions, themes as packages ✅ | ACP clients via callbacks 📄 | MCP tools `<server>_<tool>`, skill action 📄 | — | MCP client (stdio + HTTP); MCP server mode removed 📄 | 🧠 | `cline mcp`, `--acp` 📄 | MCP, Skills 🧠 | MCP; ACP reference impl (zedIntegration.ts) 📄 |
| Headless | print/JSON, RPC, SDK ✅ | gateway 📄 | 🧠 | — | `codex exec --json` 📄 | `openhands serve` 📄 | `--json` NDJSON 📄 | 🧠 | 🧠 |
| Distribution | npm (`--ignore-scripts`), curl/PS scripts, Nix 📄 | 🧠 | `@opencode/cli` 2.3.0, curl, brew, AUR, mise, Nix ✅ | — | npm `@openai/codex` 🧠 | Docker/pip 🧠 | npm `cline` with platform optionalDependencies 📄 | npm 🧠 | npm 🧠 |
| License | MIT 📄🔎 | 🧠 | MIT 📄 | — | Apache-2.0 🧠 | MIT 📄 | Apache-2.0 📄 | Proprietary 🧠 | Apache-2.0 🧠 |
| Status | Active (v1.5.2, 2026-11-10) 🔎 | Active (pushed 2026-11-14) ✅ | Active, ~227k stars 📄 | **Unverified; reportedly an "exhibit". Non-reference.** | Active 📄 | Active 📄 | Active 📄 | Active | **Superseded by Antigravity CLI** ✅ |

## 2. Pattern summary

| Pattern | Who does it well | Rylow stance |
|---|---|---|
| Layered packages + headless modes | Pi | **Adopt** |
| Inline differential renderer, scrollback kept | Pi; Codex (primary buffer) | **Adopt** (spike S1 confirms) |
| Native high-performance TUI core | OpenTUI/OpenCode, Ratatui/Codex | **Defer**: native binaries and Node ≥ 26.4 break `npx` on LTS |
| OS sandbox with modes separate from approvals | Codex, srt, Gemini CLI | **Adopt** on macOS and Linux; Windows approval-gated by default |
| Declarative permission rules | OpenCode V2 | **Adopt**, with safer defaults (workspace jail, secrets as R3) |
| Read-only plan mode, per-role models | Cline, OpenCode | **Adopt** and generalize to 5 roles |
| Subscription OAuth for many providers | Cline, Pi | **Do not adopt** unless the provider documents permission and Rylow holds its own client ID |
| Opaque provider-side compaction | Codex/OpenAI | **Optional optimization only**; Rylow keeps its own portable summary |
| No built-in safety (extension-only) | Pi | **Avoid** |
| Docker-required sandbox | OpenHands | **Avoid as a requirement**; offer as an optional backend |

## 3. Rylow's wedge

Rylow does not compete on how many models it lists, which competitors can copy in a week. It competes on five things that are hard to copy and that the evidence shows are under-served.

1. **Agent reliability via verification.** The loop ends with *evidence*: configured checks re-run, the diff inspected, results in the final report. Anthropic's long-running harness work names "declaring done too early" as a core failure (📄 D2). Rylow makes verification a loop state, not a prompt suggestion.
2. **Ledger-based context that survives compaction.** Files changed, commands, test outcomes and checkpoints are recorded *deterministically from events*. Summaries carry only decisions and narrative and are cross-checked against the ledger. A `recall` tool searches the raw event log, so compacted details stay retrievable. This addresses "compaction alone is not enough" (📄 D2) without relying on opaque provider blobs (📄 D-8). It is measurable through the 4-cycle benchmark.
3. **Execution safety on by default.** Built in, not an extension:
   - workspace jail
   - risk levels R0–R3
   - allow/ask/deny rules where deny always wins
   - trusted-directory gate
   - OS sandbox on macOS and Linux, network off by default
   - shadow-git checkpoints and trash-instead-of-delete

   Pi and OpenCode default to wide access (✅/📄). Rylow defaults to safe.
4. **An inline TUI that works in every terminal.** Pure TypeScript, so `npx -y` works on Node 22/24/26 with no native build. Scrollback is kept. Capabilities are detected, with fallbacks (kitty keyboard probe, OSC 11 light/dark query, color depth, ASCII mode). Themes are fully customizable, including Rylow-painted backgrounds and an *optional* OSC 11 terminal background set that is restored on exit.
5. **Honest auth and cost transparency.**
   - API-key-first.
   - Subscription login only where officially allowed (Anthropic forbids it ✅; OpenAI requires a partner client ID ✅; Z.ai has an allowlist that excludes Rylow 📄).
   - Free-tier data-use warnings (Gemini ✅).
   - Per-role budgets that cover fallbacks.
   - Visible "why this model" routing.

## 4. Where Rylow is weaker (be honest)

- **No native rendering core.** Peak throughput on huge diffs may trail OpenTUI or Ratatui. Mitigations: virtualized diff view, and spike S1 thresholds.
- **No default sandbox on Windows** until a reliable approach exists. Codex has a native Windows sandbox (📄). Rylow compensates with stricter approvals on Windows.
- **No first-party subscription login** at launch, so users with ChatGPT or Claude plans but no API key cannot use those plans. This follows the providers' terms and is not a bug.
- **Late entrant** against tools with large communities (OpenCode ~227k stars 📄). Rylow can interoperate through ACP, MCP, Agent Skills and AGENTS.md rather than create lock-in.

## 5. Open questions
- Claw Code: fetch the README at a pinned commit to confirm its status and license.
- Codex Windows sandbox design: is it a usable model for Rylow? (The refuted "MXC" claim needs a primary-source re-check.)
- Will OpenAI approve an open-source CLI for a SIWC client ID with plan usage?
