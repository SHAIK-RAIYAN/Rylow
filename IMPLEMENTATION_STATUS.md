# Implementation Status — Rylow

**State:** alpha (`@rylow-ai/cli` 0.1.0-alpha.1 in `package.json`; nothing released from this branch).
This file replaces an earlier version that claimed "98/98 tasks, 100% complete". That claim was false and is withdrawn.

**Branch:** `fix/overhaul` (fix-plan phases P00-P13 done, P14 docs in progress, P14-T08 release not done).
**Last full run:** 2026-12-13, Windows 11, Node 24.21. `npm test`: 278 test files passed, 2150 tests passed, 5 skipped (2155 total), exit 0.
**CI follow-up:** Platform & Packaging Matrix run `49621511738` (2026-12-15) passed all 12 jobs, including the expanded Bun and cross-installer smoke tests on Windows, macOS, and Linux. The preceding Bun smoke failure (`49620184052`) is resolved by `scripts/bun-smoke.mjs`. Separate CI (`49621511599`) and Release (`49621511739`) runs failed in the offline test suite on existing tests for secret redaction, headless verification, command classification, sandbox profiles, and onboarding; those failures are unrelated to the Bun smoke change and remain untriaged.

## How far to trust this

Every phase P00-P13 was done and verified only on **Windows 11 / Node 24**, using scripted or mock model clients, fakes for external servers, and a virtual xterm.js terminal (`@xterm/headless`). Three levels are used below:

- **Tested with fakes:** automated tests pass, using scripted models, fake servers or fixtures. Never run against the real thing.
- **Verified on Windows only:** also run by hand on Windows 11. Not run on macOS or Linux.
- **Not verified:** code exists, but no test or manual run covers the real behavior.

Never run anywhere: real provider calls (no API keys, no Ollama), real MCP servers, LSP servers, GitHub or Vercel backends, the live DuckDuckGo page (KI-010), real-terminal visuals in Windows Terminal, macOS or Linux (KI-022), kitty-keyboard and bracketed-paste passthrough on Windows raw mode (KI-022 covers the visuals; the passthrough was not verified either).

## Per-area status

Status: **Real** = implemented and tested, **Partial** = works with a stated gap, **Unverified** = tested only against fakes for the external part.

| Area | Status | Evidence | Notes |
|---|---|---|---|
| Build, lint, typecheck, layering | Real | `npm run build`, `lint`, `typecheck`, `check:deps`, `node scripts/pack-smoke.mjs` (P00, P01) | Local verification was Windows only. Platform & Packaging Matrix run 49621511738 passed all 12 platform and Bun smoke jobs; separate CI test failures are noted above. |
| Packaging | Real | `scripts/pack-smoke.mjs`; `npm pack --dry-run -w @rylow-ai/cli` lists dist `.mjs` files, README, LICENSE, package.json | Prereleases publish to `next`; moving `latest` needs an `NPM_TOKEN` secret the owner must add. Never published. |
| Windows shell (pwsh, env allowlist) | Verified on Windows only | P02 tests | Not run on macOS/Linux shells in this repair. |
| Runtime bootstrap (settings, credentials, model resolution, system prompt) | Real (fake models) | P03 tests | Keychain is optional via `@napi-rs/keyring`, with an honest file fallback (DEC-0099). Real keychain not exercised. |
| Agent loop, approvals, sessions | Real (fake models) | P04 tests | No real provider run. |
| TUI renderer, input, resize, Ctrl+C | Partial | P05 golden frames on xterm headless | Real terminals not seen. Kitty keyboard and bracketed paste on Windows raw mode not verified (KI-022). |
| TUI design, themes, markdown, diff view | Partial | P12 golden frames | In-house syntax highlighter (KI-023). Never viewed in Windows Terminal/iTerm (KI-022). |
| Providers and codecs (19 providers, 4 codecs) | Unverified | P06 tests with recorded/scripted streams | No real provider call. Catalog edge cases in KI-005. |
| Local providers (Ollama, LM Studio, llama.cpp, vLLM) | Unverified | Unit tests only | No Ollama or local server was run. |
| Tools (23 always-registered built-ins) | Real | P07 tests | `grep` uses `rg` from PATH or a JS engine; no bundled ripgrep (KI-007). `repo_map` is regex-based, not AST (DEC-0097). |
| Path jail, classifier, redaction, SSRF | Real | P08 tests | `web_fetch` pins connections with `node:http(s)` (DEC-0100). |
| OS sandbox | Partial | P08-T07 unit tests | Windows has no OS sandbox: approval-gated. macOS/Linux tests are skipped on Windows (KI-009). `sandbox.network: "allowlist"` runs open (KI-008). |
| MCP (stdio, HTTP, OAuth) | Unverified | P09 with a scripted stdio server | No real MCP server run (KI-012). Preset npm package names were not checked against the registry. |
| LSP, semantic search | Unverified | Scripted transports, fake embeddings | No real language server run (KI-012). |
| web_search / web_fetch | Partial | Fixtures | Live DuckDuckGo parser never run (KI-010). |
| GitHub / Vercel tools | Partial | Fakes | Vercel CLI backend cannot start `.cmd` shims on Windows (KI-011). Real backends not run. |
| Context: compaction, recall, budgeter | Unverified | P10 with scripted models | No 30+ turn run with a real model (KI-013). |
| Subagents, `/review` | Unverified | P11 with scripted models | No real-model run (KI-016). Design limits in KI-017 to KI-019, KI-021. |
| Slash commands (30) and onboarding | Real (fake models) | P13 tests | Listed in `guide/USAGE.md`, generated from the autocomplete registry. |
| User docs | Real | `guide/*.md`, sync test | Tables generated from code. Prose reviewed by hand, not by a user. |
| Voice input (@rylow/voice) | Partial | UX2-V01..V08: package tests (offline), real-model tests on benchmark clips, measured latency | Engine, capture ladder, vocabulary pipeline and Deepgram are built, and so is the UI: hold Space (key release reports or key-repeat timing), Ctrl+Space, gray partial text, setup with on-demand runtime and model download, /settings Voice, /voice, doctor and help (DEC-0124, UX2-V10, UX2-V11). ElevenLabs and Soniox are stubs (KI-034); nothing ran against a real person's speech, a real cloud or a real terminal's key reports (KI-035, KI-037, KI-039). |
| Release (0.2.0-alpha.1) | Not done | n/a | P14-T08 needs owner approval: version bump, tag, push, publish. |

## Withdrawn claims

These earlier claims are removed: "1.0 release", "9-cell CI matrix" (workflow exists, never run), "tree-sitter" (removed in P01-T07, DEC-0097), "SECURITY_MATRIX.md", "REFERENCE_CHECK.md", "MCP_RECIPES.md" (not in the repo; `docs/` is gitignored), "98/98 complete". The per-milestone M0-M6 task tables were deleted: they marked work "done" that the audit showed was only a library with mock tests.

Open limitations are in `KNOWN_ISSUES.md`; decisions are in `DECISIONS.md`.
