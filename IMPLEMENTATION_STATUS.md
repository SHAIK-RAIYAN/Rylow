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
| Headless `rylow run`, background runs, `rylow acp` | Real (fake models) | `headless-contract`, `background-worker-route`, `acp-runner` tests | Signals, time limit, exit codes and the `--json` contract are tested with scripted models (guide/HEADLESS.md). The detached background worker was not run end to end on macOS or Linux, and `rylow acp` was not tried against a real editor. |
| Agent loop, approvals, sessions | Real (fake models) | P04 tests | No real provider run. |

| Agent loop, approvals, sessions | Real (fake models) | P04 tests, `loop-hardening.test.ts` | No real provider run. Loop hardening in DEC-0122; open items in KI-034. |

| Session log durability, subagent budgets and worktrees | Real (fake models, real git) | `session-durability.test.ts`, `orchestrator-b6.test.ts` (UX3-B6, DEC-0122) | Per-event write, single-writer lock, redaction at write, token budgets enforced while running, dirty-tree worktree base. Named agents and .rylow/agents/*.md, merge ladder with rebase and one re-run, session fork/rewind/retention (DEC-0123). Host wiring gaps in KI-034. |
| TUI renderer, input, resize, Ctrl+C | Partial | P05 golden frames on xterm headless | Real terminals not seen. Kitty keyboard and bracketed paste on Windows raw mode not verified (KI-022). |
| TUI design, themes, markdown, diff view | Partial | P12 golden frames | In-house syntax highlighter (KI-023). Never viewed in Windows Terminal/iTerm (KI-022). |
| Providers and codecs (19 providers, 4 codecs) | Unverified | P06 tests with recorded/scripted streams | No real provider call. Catalog edge cases in KI-005. |
| Local providers (Ollama, LM Studio, llama.cpp, vLLM) | Unverified | Unit tests only | No Ollama or local server was run. |
| Tools (27 built-ins incl. shell_status/output/kill and git_commit) | Real | P07 + UX3-B4 tests | Tool results render as text under one 16 KB budget (DEC-0122); background shell jobs, git_commit and hardened git/fs tools are tested with fakes and temp repos only, not on macOS/Linux (KI-034). `grep` uses `rg` from PATH or a JS engine; no bundled ripgrep (KI-007). `repo_map` is regex-based, not AST (DEC-0097). |
| Path jail, classifier, redaction, SSRF | Real | P08 tests | `web_fetch` pins connections with `node:http(s)` (DEC-0100). |
| OS sandbox | Partial | P08-T07 unit tests | Windows has no OS sandbox: approval-gated. macOS/Linux tests are skipped on Windows (KI-009). `sandbox.network: "allowlist"` runs open (KI-008). |
| MCP (stdio, HTTP, OAuth) | Unverified | P09 with a scripted stdio server | UX3-B7: reconnect after a dead child or HTTP 404, per-call timeouts, persisted tool pins with a visible notice, safe untrusted wrapper (tested with scripted stdio and HTTP servers). No real MCP server run (KI-012). Preset npm package names were not checked against the registry. |

| OS sandbox | Partial (egress proxy on macOS, WSL/docker opt-in) | P08-T07 unit tests, B5 classifier/env/policy tests | Windows has no OS sandbox: approval-gated. macOS/Linux tests are skipped on Windows (KI-009). `sandbox.network: "allowlist"` runs open (KI-008). |
| MCP (stdio, HTTP, OAuth) | Unverified | P09 with a scripted stdio server | No real MCP server run (KI-012). Preset npm package names were not checked against the registry. |
| LSP, semantic search | Unverified | Scripted transports, fake embeddings | No real language server run (KI-012). |
| web_search / web_fetch | Partial | Fixtures | Live DuckDuckGo parser never run (KI-010). |
| GitHub / Vercel tools | Partial | Fakes | Vercel CLI backend cannot start `.cmd` shims on Windows (KI-011). Real backends not run. |
| Context: compaction, recall, budgeter | Unverified | P10 with scripted models | No 30+ turn run with a real model (KI-013). |
| Context v2: cache-stable layout, persisted masks, memory and instruction hardening | Real (scripted models) | UX3-B2 tests: request-context, context-v2, memory-hardening, instructions-v2, repo-map-v2 | Cache hit rates are not measured against a real provider (KI-034). |
| Subagents, `/review` | Unverified | P11 with scripted models | No real-model run (KI-016). Design limits in KI-017 to KI-019, KI-021. |
| Slash commands (30) and onboarding | Real (fake models) | P13 tests | Listed in `guide/USAGE.md`, generated from the autocomplete registry. |
| Provider layer v2 (UX3-B3) | Real, offline-tested | `packages/ai/src/error-taxonomy.ts`, `breaker.ts`, `untrusted.ts`, `codecs/*` | Error classes, mid-stream restart, fallback chain with circuit breaker, structured output, images, thinking modes, countTokens (Anthropic). Not run against real providers. Fallback is not wired into the CLI yet (KI-034). |
| User docs | Real | `guide/*.md`, sync test | Tables generated from code. Prose reviewed by hand, not by a user. |
| Bench: edit and swe-mini suites (B8) | Real, replay only | `packages/bench/src/swe`, `packages/bench/traces`, `bench-baselines/{edit,swe-mini}.json`, CI step "Bench gate (replay)" | 6 edit tasks and 8 mini SWE tasks run through the real loop and real tools with replayed golden traces (about 15 s, no network). Traces come from the scripted oracle; a real model was never run (KI-034). |

| Voice input (@rylow/voice) | Partial | UX2-V01..V08: package tests (offline), real-model tests on benchmark clips, measured latency | Engine, capture ladder, vocabulary pipeline and Deepgram are built, and so is the UI: hold Space (key release reports or key-repeat timing), Ctrl+Space, gray partial text, setup with on-demand runtime and model download, /settings Voice, /voice, doctor and help (DEC-0140, UX2-V10, UX2-V11). ElevenLabs and Soniox are stubs (KI-034); nothing ran against a real person's speech, a real cloud or a real terminal's key reports (KI-035, KI-037, KI-039). |
| Release (0.2.0-alpha.1) | Not done | n/a | P14-T08 needs owner approval: version bump, tag, push, publish. |

## Withdrawn claims

These earlier claims are removed: "1.0 release", "9-cell CI matrix" (workflow exists, never run), "tree-sitter" (removed in P01-T07, DEC-0097), "SECURITY_MATRIX.md", "REFERENCE_CHECK.md", "MCP_RECIPES.md" (not in the repo; `docs/` is gitignored), "98/98 complete". The per-milestone M0-M6 task tables were deleted: they marked work "done" that the audit showed was only a library with mock tests.

Open limitations are in `KNOWN_ISSUES.md`; decisions are in `DECISIONS.md`.
