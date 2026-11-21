# Implementation Roadmap

**Purpose.** A dependency-ordered plan from an empty repo to Rylow 1.0, in which **every milestone ships a working, tested product**.
**Milestone names** follow [CANONICAL_SPEC.md §13](../CANONICAL_SPEC.md). Task-level detail is in [TASK_BREAKDOWN.md](TASK_BREAKDOWN.md).
**Effort assumption:** one AI implementer (Gemini Flash in Antigravity) plus the owner reviewing. Sizes are relative; no calendar dates are promised.

---

## 1. Ordering rationale (changes from the original proposal)

| Change | Why |
|---|---|
| **M1 ships the `openai-chat` protocol family (one codec), not one vendor.** It enables Ollama (free, local), OpenRouter (`:free` variants), the OpenAI Chat API and any custom compatible endpoint from day one. | It allows real, zero-cost model testing early. Ollama is free and local, and OpenRouter `:free` models are rate-limited (20 rpm, 50 req/day under 10 purchased credits per https://openrouter.ai/docs/api/reference/limits, checked 2026-11-15). One codec covers many endpoints. |
| **Policy engine, approvals and the path jail land in M1, not M6.** | Safety is a differentiator. Retrofitting permissions onto a working agent is how bypasses happen. |
| **The context engine (ledger, compaction, recall, checkpoints) comes in M2, before provider expansion (M3).** | Context quality is the main reliability lever. Testing it with the mock and Ollama costs nothing. Adding providers first would multiply codec work before the core is stable. |
| **OS sandbox (macOS/Linux) moves to M2.** | The `auto` approval mode depends on it ([CANONICAL_SPEC §6](../CANONICAL_SPEC.md)). Windows stays approval-gated, and a Windows sandbox decision is part of M6. |
| **Anthropic and Gemini codecs come in M3**, alongside OpenAI Responses. | These are new protocol families with their own reasoning, caching and auth rules, so they are done together with the catalog and cost work. |
| **First npm publish (`0.1.0-alpha.x`) happens at the end of M1.** | It validates `npx`/`bunx`/global install, Windows shims and trusted publishing early (spike S2) instead of at the end. |
| **MCP moves to M4 with subagents and skills; ACP/LSP/GitHub/Vercel go to M5.** | MCP widens the attack surface. It ships after the policy engine has been proven, and the integrations come after the core is stable. |

```mermaid
flowchart LR
  M0[M0 Foundations & spikes] --> M1[M1 Usable local agent]
  M1 --> M2[M2 Reliable harness & context]
  M2 --> M3[M3 Provider expansion]
  M2 --> M4[M4 Subagents, skills, MCP]
  M3 --> M5[M5 Ecosystem integrations]
  M4 --> M5
  M5 --> M6[M6 Hardening & 1.0 release]
```

M3 and M4 can overlap after M2, but the single implementer should run them **sequentially** (M3 then M4) to avoid conflicting edits in `@rylow/core`.

---

## M0 — Foundations & spikes

**Goal.** Prove the risky technical choices and lay down the contracts everything else builds on.

**Deliverables**
- Monorepo skeleton ([REPOSITORY_STRUCTURE.md](REPOSITORY_STRUCTURE.md)): npm workspaces, TS config, Biome, vitest, tsdown, and CI matrix (ubuntu/macos/windows × Node 22/24/26 + Bun smoke).
- `@rylow/protocol` v0: event envelope + all event types from [CANONICAL_SPEC §8](../CANONICAL_SPEC.md), canonical message/content-block types, tool contract type, error codes, settings schema skeleton. All are zod schemas with tests.
- `@rylow/testkit` v0: fake clock, seeded ULID, fixture-repo builder, and the `mock/scripted` provider in strict mode.
- **Spike S1 (TUI):** pi-tui adapter vs Ink 8, using the benchmark from [TECH_STACK_DECISION.md §3](../TECH_STACK_DECISION.md). The decision is recorded in `DECISIONS.md` and ADR-0002 is updated.
- **Spike S2 (packaging):** a `@rylow/cli` stub package that prints version + `doctor` output. It is packed and installed via `npm i -g`, `npx -y` (tarball) and `bunx` on all three OSes in CI. Windows `.cmd`/`.ps1` shims are verified.
- **Spike S3 (sandbox):** wrap `node --test` in a fixture repo using `@anthropic-ai/sandbox-runtime` on macOS + Ubuntu runners, with network off and writes outside the root blocked.
- **Spike S4 (sqlite):** `node:sqlite` FTS5 on Node 22.19/24/26 across OSes, plus `bun:sqlite`.
- **Spike S5 (tree-sitter):** web-tree-sitter loading TS/Python grammars lazily, and a 5k-file repo map timing.
- Terminal capability probe prototype (`rylow doctor` prints color depth, kitty keyboard support, OSC 11 background query result, sync output support, and TTY/non-TTY).

**Exit criteria**
- CI is green on 9 cells + Bun. `npm pack` tarball installs and runs `rylow --version` and `rylow doctor` on Windows/macOS/Linux.
- S1–S5 results are written to `DECISIONS.md` with numbers. No open "unknown" remains on runtime, TUI or packaging.
- `@rylow/protocol` has 100% schema test coverage.

**Risks.** Ink and pi-tui could both fail S1, which means building our own renderer (+1 milestone of work). srt could fail on CI runners, in which case Rylow generates its own bwrap/Seatbelt profile.

---

## M1 — Usable local agent

**Goal.** A developer can install Rylow, connect Ollama or any OpenAI-compatible endpoint, chat, and let the agent read, search, edit and run commands with approvals, safely and persistently.

**Vertical slices (each one is demoable on its own)**
1. **Chat slice:** the `openai-chat` codec + SSE parser, provider registry with `ollama`, `openai`, `openrouter` and `custom-*`, and an inline TUI conversation with streaming markdown. `rylow run "…"` headless mode is also included.
2. **Read slice:** `read_file`, `read_many`, `list_dir`, `glob`, `grep`, `batch`. Tool cards in the TUI, and the path jail.
3. **Edit slice:** `write_file`, `edit_file`, `apply_patch`, and checkpoints (shadow git) with `/undo`. Diff view in the approval UI.
4. **Execute slice:** `shell` with the command classifier, timeouts and output cap. `process_*` tools. The approval modes `plan`/`ask`/`auto-edit` (`auto` is locked until M2 provides the sandbox).
5. **Session slice:** the `events.jsonl` store, `rylow resume`, `/sessions`, `/new`, and crash-resume with `INTERRUPTED`.
6. **Credentials slice:** `/login`/`/logout`/`rylow auth` with API keys, `@napi-rs/keyring` as an optional dependency, the credentials-file fallback, and env vars.
7. **Git slice:** `git_status`, `git_diff`, `git_log`, and a `/git` panel.
8. **Settings slice:** user/project/local settings merge with validation, `/settings` (read-only view in M1), `/model`, `/platform`, `/mode`, `/theme` (2 built-in themes + NO_COLOR + ASCII).

**Exit criteria**
- Integration scenarios 1, 4, 5, 6, 7 and 13 from [TEST_STRATEGY.md §9](../quality/TEST_STRATEGY.md) pass with `mock/scripted`.
- Manual demo with Ollama: fix a bug in the `ts-small` fixture end to end on Windows and one POSIX OS.
- The security suite subset (path jail, classifier, secret canaries) passes and is blocking in CI.
- `0.1.0-alpha.1` is published to npm via trusted publishing **if the owner has created the `@rylow` npm org**. Otherwise a tarball is attached to a GitHub release.

**Risks.** Windows shell quoting for `shell`: use argument arrays and `cmd /d /s /c` handling, tested in CI. Ollama tool-calling quality varies by model: document recommended local models as "tested with" entries, not guarantees.

---

## M2 — Reliable harness & context

**Goal.** Long tasks stay correct: the loop plans, verifies, self-corrects and survives compaction and model switches.

**Vertical slices**
1. **Task ledger + `todo_write` + `/tasks`.** Deterministic projections from events.
2. **Context budgeter + manifest + `/context`.** Stable prefix ordering for cache hits.
3. **Compaction T0/T1/T2 + `/compact`.** `mock/summarizer` for tests, with the structured summary schema ([../agent/LONG_SESSIONS_AND_COMPACTION.md](../agent/LONG_SESSIONS_AND_COMPACTION.md)).
4. **`recall` tool + FTS5 index + `/recall`.**
5. **Verification:** `run_check` with configured commands, auto-detection of test/lint/build commands with user confirmation, verify-after-edit, the retry budget, the doom-loop guard, and a `Blocked` report.
6. **Repo map:** tree-sitter + regex fallback, the `repo_map` tool, and incremental refresh.
7. **Model switching mid-session:** reasoning-drop note and tool-pair integrity. `/model` switches without losing the session.
8. **OS sandbox (macOS Seatbelt, Linux bwrap)** via `SandboxProvider`. This unlocks `auto` mode where a sandbox is available.
9. **Project memory:** `memory_write`, `/memory`, `AGENTS.md` chain loading, and `/init`.
10. **Error taxonomy + retry/backoff + fallback chain** within the same provider set.

**Exit criteria**
- The `longctx` configuration C gates pass ([BENCHMARKS.md §5.6](../quality/BENCHMARKS.md)): ≥ 4 cycles, files-changed exactness 100%, recall@10 ≥ 95%.
- `recovery` (mock) has false-done = 0. `edit` scores 100%.
- Integration scenarios 2, 3, 8, 9, 10 and 12 pass.
- Baselines are committed (`bench-baselines/m2.json`).
- `0.2.0-alpha` is published.

**Risks.** Summary drift: mitigated by the ledger and recall, and measured. Tree-sitter WASM size: fetch grammars on demand.

---

## M3 — Provider expansion

**Goal.** First-class support for the major hosted providers, with honest auth, capability data, usage and cost.

**Vertical slices**
1. **`openai-responses` codec:** OpenAI, then xAI. Encrypted reasoning items are replayed to the same model only.
2. **`anthropic-messages` codec:** Anthropic **API key only** (Anthropic forbids third-party Claude.ai OAuth; https://code.claude.com/docs/en/legal-and-compliance, checked 2026-11-15), prompt caching markers, and thinking/effort mapping.
3. **`google-genai` codec:** Gemini Developer API key. Show the free-tier **data-use warning** before the first send (https://ai.google.dev/gemini-api/terms, checked 2026-11-15).
4. **Quirk providers on `openai-chat`:** DeepSeek (`reasoning_content` replay), Mistral, Qwen (DashScope intl/CN endpoints), Moonshot/Kimi (honest User-Agent), Z.ai (pay-as-you-go endpoint; Coding Plan endpoint **not** offered while Rylow is absent from Z.ai's allowlist), Groq, Together, Fireworks, Cerebras, and local `llamacpp`/`vllm`/`lmstudio`.
5. **Model catalog:** a seed catalog with `verifiedAt`, refresh via list-models endpoints, user overrides, and `rylow model refresh`.
6. **Usage and cost meter:** `/cost`, budgets (`budget.*`), and `budget.warning`/`budget.exceeded` events.
7. **Effort mapping per model:** `/effort` shows only the supported levels.

**Exit criteria**
- Every provider has contract fixtures covering the required cases ([TEST_STRATEGY.md §4](../quality/TEST_STRATEGY.md)), all passing offline.
- `rylow provider test <id>` works against the live endpoint only when the user runs it with their own key. It is never run in CI.
- The provider matrix in [../providers/PROVIDER_MATRIX.md](../providers/PROVIDER_MATRIX.md) is regenerated from catalog data with `asOf` dates.
- `0.3.0-beta` is published.

**Risks.** Provider APIs change, so pin `verifiedAt` and use contract tests. Subscription-login routes are excluded unless officially permitted. OpenAI "Sign in with ChatGPT" requires an approved client ID, so it stays behind a disabled feature flag until then.

---

## M4 — Subagents, skills, MCP

**Goal.** Delegation that saves time without losing correctness, extensibility through skills, and external tools through MCP.

**Vertical slices**
1. **`delegate` / `agent_wait` / `agent_cancel` + Orchestrator:** read-only roles first (`explore`, `review`), with budgets, concurrency of 3 and depth of 1. Add the `/agents` monitor.
2. **Worktree writers:** the `git_worktree` tool, file-scope declarations, and merge/review by the main agent. Conflict detection.
3. **Skills:** discovery (`.rylow/skills`, `.agents/skills`, `~/.rylow/skills`), the Agent Skills spec validator, progressive disclosure (index → `skill_load` → resources), the trust model, and `rylow skills install` from a git URL or path (no marketplace server).
4. **MCP client:** stdio + Streamable HTTP via `@modelcontextprotocol/client@2.4`, both spec revisions (2025-11-25 handshake and 2026-07-28 stateless), OAuth for HTTP servers (PKCE S256, RFC 9728 discovery, CIMD → DCR fallback), env-only secrets for stdio, per-tool approvals, and `/mcp`.
5. **Background agents:** `rylow run --background` plus attach via `rylow resume`.

**Exit criteria**
- The `multiagent` (mock) suite has unverified-done = 0 and a conflict rate of 0 on disjoint-scope tasks.
- Integration scenarios 11, 14 and 15 pass. MCP security cases pass.
- `0.4.0-beta` is published.

**Risks.** Multi-agent cost blow-up (Anthropic reports ~15× tokens on research tasks; https://www.anthropic.com/engineering/multi-agent-research-system, checked 2026-11-15). This is mitigated by budgets and by the router not delegating where benchmarks show no gain. MCP spec churn (2026-07-28 is recent) is handled by depending on the SDK and pinning it.

---

## M5 — Ecosystem integrations

**Goal.** Rylow works with the developer's wider toolchain.

**Vertical slices**
1. **`web_search` / `web_fetch`:** adapter interface with Brave, Tavily, Exa and self-hosted SearXNG backends (user-supplied keys). Content is untrusted-wrapped.
2. **GitHub:** native read operations (repo, issues, PRs, checks) via REST with a user token. Mutations (comment, create PR) ask for approval. The official GitHub MCP server is documented as an alternative.
3. **Vercel:** read-only native adapter (projects, deployments, logs), and deploy as R3. Alternatively, the official Vercel MCP server.
4. **ACP:** `rylow acp` stdio mode via `@agentclientprotocol/sdk` (stable v1), mapping Rylow events to `session/update` and approvals to `session/request_permission`.
5. **LSP:** spawn configured language servers, `diagnostics` after edits feed into verification, and symbol lookup feeds into the repo map.
6. **Optional tools via MCP recipes:** Docker, PostgreSQL and Redis (read-only by default). Native integrations are not built.
7. **Routing:** per-role models, automatic routing proposals with user approval (`routing.mode: "suggest"`), and fallback chains.
8. **Real-model benchmarking:** `rylow bench --allow-paid`, plus model comparison reports.

**Exit criteria**
- Each integration has mocked tests: a fixture HTTP server for GitHub/Vercel/search and the ACP client harness from the SDK.
- Zed (or another ACP client) can drive `rylow acp` in a manual test that is documented.
- `0.5.0-beta` is published.

---

## M6 — Hardening & 1.0 release

**Goal.** A production-quality 1.0.

**Deliverables**
- The full security suite and threat-model review. Every risk-register entry has a passing test.
- **Windows sandbox decision:** evaluate the srt Windows alpha (one-time elevated install; OS TLS fails inside the sandbox per the srt README, https://github.com/anthropics/sandbox-runtime, checked 2026-11-15) and Docker/WSL2 backends. The default stays approval-gated unless the evaluation passes.
- Performance budgets met on all OSes ([../quality/PERFORMANCE_BUDGETS.md](../quality/PERFORMANCE_BUDGETS.md)).
- The terminal matrix is verified manually and recorded.
- Docs site (static, free hosting), troubleshooting guide, and documented upgrade and uninstall steps.
- `rylow update` and an update-available notice, opt-out and cached daily.
- `1.0.0` released with provenance.

**Exit criteria.** All of [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) is satisfied.

---

## 2. Cross-milestone definition of done (every task)
1. Tests were added and pass locally and in CI, and the output is quoted.
2. No new runtime dependency without a `DECISIONS.md` entry (license, size, maintenance).
3. Docs updated: the relevant blueprint section if behavior changed, and the user-facing docs.
4. `IMPLEMENTATION_STATUS.md` updated.
5. No secret, network call or paid API in tests.
