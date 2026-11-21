# Task Breakdown

**Purpose:** Break each milestone in [ROADMAP.md](ROADMAP.md) into tasks. Each task is **one reviewable PR**: at most about 600 changed lines excluding fixtures and goldens, with tests included.
**Format:** `ID · Title · Size (S ≤ 150 LOC, M ≤ 400, L ≤ 600)`, followed by **Files**, **Depends**, **Tests**, and **Done when**.
**Rule:** Do tasks in ID order inside a milestone unless the `Depends` field allows otherwise. Before starting a task, mark it `in-progress` in `IMPLEMENTATION_STATUS.md`.

---

## M0 — Foundations & spikes

**M0-T01 · Monorepo skeleton · M**
- **Files:** root `package.json`, `tsconfig.base.json`, `tsconfig.json`, `biome.json`, `vitest.workspace.ts`, `vitest.setup.ts`, `.gitattributes`, `.nvmrc`, and the `packages/*/package.json` stubs from [REPOSITORY_STRUCTURE.md](REPOSITORY_STRUCTURE.md).
- **Depends:** none.
- **Tests:** a trivial test in each package; the network guard test (a fetch to example.com throws `NETWORK_IN_TEST`).
- **Done when:** `npm ci && npm run lint && npm run typecheck && npm test` pass locally.

**M0-T02 · CI workflow · S**
- **Files:** `.github/workflows/ci.yml`.
- **Depends:** T01.
- **Tests:** the CI run itself.
- **Done when:** all 9 matrix cells plus the Bun job are green.

**M0-T03 · Dependency-direction check · S**
- **Files:** `scripts/check-deps.mjs`, the `biome.json` restricted imports.
- **Depends:** T01.
- **Tests:** a fixture with a forbidden import fails.
- **Done when:** the check runs in CI.

**M0-T04 · protocol: ids, errors, content blocks · M**
- **Files:** `protocol/src/{ids,errors,messages}.ts`.
- **Depends:** T01.
- **Tests:** schema accept and reject cases for every block type.
- **Done when:** coverage is 100% for these files.

**M0-T05 · protocol: event envelope + all event types · M**
- **Files:** `protocol/src/events.ts`.
- **Depends:** T04.
- **Tests:** every type in [CANONICAL_SPEC §8](../CANONICAL_SPEC.md) has a valid example and an invalid one.
- **Done when:** a JSON Schema is exported for NDJSON consumers.

**M0-T06 · protocol: tool contract + risk levels · S**
- **Files:** `protocol/src/tools.ts`.
- **Depends:** T04.
- **Tests:** contract validation.
- **Done when:** `ToolContract<I,O>` carries `name`, `description`, the input/output zod schemas, `risk`, and `concurrencySafe`.

**M0-T07 · protocol: settings schema skeleton + defaults + migration framework · M**
- **Files:** `protocol/src/settings.ts`, `scripts/gen-schema.mjs`.
- **Depends:** T04.
- **Tests:** defaults validate; the v0→v1 migration fixture works.
- **Done when:** `schemas/settings.schema.json` is generated and checked in CI.

**M0-T08 · testkit: clock, ids, fixture builder · M**
- **Files:** `testkit/src/{clock,ids,fixtures}.ts`, `scripts/gen-fixtures.mjs` (`ts-small`).
- **Depends:** T04.
- **Tests:** a fixture is created with git and has a deterministic commit SHA.
- **Done when:** helpers are documented in the testkit README.

**M0-T09 · ai: `ModelClient` interface + `mock/scripted` (strict mode) · M**
- **Files:** `ai/src/index.ts`, `testkit/src/mock-provider/`.
- **Depends:** T05, T08.
- **Tests:** scenario playback, expectation failure diffs, faults (`http429`, `disconnectMidStream`).
- **Done when:** the scenario format in [TEST_STRATEGY §5](../quality/TEST_STRATEGY.md) is implemented (strict mode only).

**M0-T10 · cli stub + `--version` + `doctor` (caps probe prototype) · M**
- **Files:** `cli/src/{cli,args}.ts`, `cli/src/commands/doctor.ts`, `tui/src/caps/*`.
- **Depends:** T01.
- **Tests:** caps detection unit tests (env combinations: `NO_COLOR`, `FORCE_COLOR`, `COLORTERM`, `TERM=dumb`, non-TTY).
- **Done when:** `rylow doctor --json` reports color depth, TTY, kitty keyboard (probe with timeout), OSC 11 result, and sync output.

**M0-T11 · Spike S2: pack + install smoke · M**
- **Files:** `scripts/pack-smoke.mjs`, `.github/workflows/platform.yml`, `cli/tsdown.config.ts`.
- **Depends:** T10.
- **Tests:** the workflow itself.
- **Done when:** `npm i -g` tarball, `npx -y` tarball and `bunx` all run `rylow --version` on 3 OSes, and the results are in `DECISIONS.md`.

**M0-T12 · Spike S1: TUI renderer comparison · L**
- **Files:** `bench/src/suites/tui-s1/*`, `tui/src/renderer/{interface,adapter-pitui,adapter-ink}.ts`; throwaway branch allowed.
- **Depends:** T10.
- **Tests:** the benchmark from [TECH_STACK_DECISION §3](../TECH_STACK_DECISION.md).
- **Done when:** numbers are recorded, the winner is recorded, and the losing adapter is deleted.

**M0-T13 · Spike S3: sandbox · M**
- **Files:** `sandbox/src/providers/{seatbelt-srt,bwrap-srt}.ts` (prototype).
- **Depends:** T01.
- **Tests:** macOS + Ubuntu CI: network blocked, writes outside the root blocked, `node --test` passes inside.
- **Done when:** the results are in `DECISIONS.md`.

**M0-T14 · Spikes S4 + S5: sqlite FTS5, tree-sitter · M**
- **Files:** `core/src/session/index-sqlite.ts` (prototype), `core/src/context/repo-map.ts` (prototype).
- **Depends:** T01.
- **Tests:** FTS5 query on 3 OSes; grammar lazy-load timing.
- **Done when:** the results are in `DECISIONS.md`.

**M0-T14b · Reference & fast-changing-fact re-check · S**
- **Files:** `docs/REFERENCE_CHECK.md` (new), `DECISIONS.md`.
- **Depends:** none (can run in parallel with T01).
- **Work:** Re-open the primary sources for every ⚡ fast-changing fact the M0–M1 code depends on. Record the date, the URL and the commit/version for each. The list:
  - npm versions/engines in TECH_STACK_DECISION §5 (`npm view`)
  - Node LTS lines
  - the MCP spec revision + `@modelcontextprotocol/client` version
  - `@agentclientprotocol/sdk` stable entry point
  - pi-tui / Ink 8 versions
  - srt version
  - each reference project's README, license and latest commit (Pi, OpenCode, Codex, Cline, OpenHands, Hermes, and **Claw Code's maintenance status**)
- **Tests:** none (documentation task). The output is reviewed by the owner.
- **Done when:** every row has a date + URL, and any change that contradicts the blueprint is logged in `DECISIONS.md` with the blueprint section to update.

**M0-T15 · M0 exit review · S**
- **Files:** `IMPLEMENTATION_STATUS.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`.
- **Depends:** all M0 tasks.
- **Done when:** the M0 exit criteria are checked with evidence links.

## M1 — Usable local agent

**M1-T01 · SSE parser · S**
- **Files:** `ai/src/sse.ts`.
- **Tests:** chunk-split fuzz over byte offsets, CRLF, comments, `[DONE]`.
- **Done when:** 100% branch coverage.

**M1-T02 · openai-chat codec (text + tools + usage) · L**
- **Files:** `ai/src/codecs/openai-chat.ts`.
- **Depends:** T01, M0-T09.
- **Tests:** contract fixtures (handwritten from docs) for text, tool calls, parallel tool calls, and usage.
- **Done when:** the canonical ↔ wire round trip passes.

**M1-T03 · Provider registry + ollama/openai/openrouter/custom defs + retry · M**
- **Files:** `ai/src/{registry,retry}.ts`, `ai/src/providers/{ollama,openai,openrouter,custom}.ts`.
- **Depends:** T02.
- **Tests:** backoff schedule, `retry-after`, error mapping.
- **Done when:** `rylow provider list` shows the configured providers.

**M1-T04 · Session store: JSONL append, fold, fsync policy · M**
- **Files:** `core/src/session/{store,fold}.ts`.
- **Depends:** M0-T05.
- **Tests:** crash simulation (truncated last line), fold correctness.
- **Done when:** P21/P22 are measured.

**M1-T05 · Agent loop v1 (single agent, no compaction) · L**
- **Files:** `core/src/loop/*`, `core/src/tools/{registry,executor}.ts`.
- **Depends:** T03, T04, M0-T06.
- **Tests:** integration scenario 1 (with a fake tool); stop conditions; cancellation.
- **Done when:** events are emitted per [CANONICAL_SPEC §8](../CANONICAL_SPEC.md).

**M1-T06 · Policy engine: modes × risk table, deny rules, workspace trust · M**
- **Files:** `core/src/policy/*`.
- **Depends:** T05.
- **Tests:** exhaustive decision table; untrusted workspace → `plan`.
- **Done when:** the [CANONICAL_SPEC §6](../CANONICAL_SPEC.md) table is implemented exactly.

**M1-T07 · Path jail · M**
- **Files:** `sandbox/src/path-jail.ts`.
- **Tests:** all path cases in [TEST_STRATEGY §8](../quality/TEST_STRATEGY.md) (`SEC-PATH-*`).
- **Done when:** the cases pass on 3 OSes.

**M1-T08 · Read tools: read_file, read_many, list_dir, glob, batch · M**
- **Files:** `tools/src/fs/*`, `tools/src/meta/batch.ts`.
- **Depends:** T06, T07.
- **Tests:** ignore rules, limits, truncation markers, `batch` max-risk.
- **Done when:** schemas are documented in [agent/TOOLS.md](../agent/TOOLS.md).

**M1-T09 · grep (rg + JS fallback) · M**
- **Files:** `tools/src/search/grep.ts`.
- **Depends:** T08.
- **Tests:** parity tests between the rg and JS paths on the fixture.
- **Done when:** P13/P14 are measured.

**M1-T10 · Checkpoints (shadow git) + /undo · M**
- **Files:** `core/src/session/checkpoints.ts`.
- **Depends:** T04.
- **Tests:** create/restore including untracked files; the user's repo is untouched.
- **Done when:** a `checkpoint.created` event is emitted before each R1 batch.

**M1-T11 · Edit tools: write_file, edit_file, apply_patch, move_path, delete_path (trash) · L**
- **Files:** `tools/src/fs/*`.
- **Depends:** T08, T10.
- **Tests:** the `edit` corpus subset (≥ 60 cases); atomicity.
- **Done when:** 100% pass on the subset.

**M1-T12 · Command classifier (posix, PowerShell, cmd) · L**
- **Files:** `sandbox/src/classifier/*`.
- **Tests:** `SEC-SHELL-*` tables (≥ 80 cases).
- **Done when:** unclassifiable → R3.

**M1-T13 · ProcessRunner + shell + process_* tools · M**
- **Files:** `sandbox/src/runner.ts`, `tools/src/shell/*`.
- **Depends:** T12.
- **Tests:** timeout, output cap, env allowlist, Windows argument quoting.
- **Done when:** no shell-string interpolation of model input.

**M1-T14 · Secret redaction + canary tests · M**
- **Files:** `sandbox/src/redact.ts`, `core/test/security/secrets.test.ts`.
- **Depends:** T05, T13.
- **Tests:** `SEC-SECRET-*`.
- **Done when:** zero canary leaks.

**M1-T15 · Credentials: keyring optional + file fallback + env · M**
- **Files:** `ai/src/auth/*` (or `cli/src/commands/auth.ts`).
- **Tests:** fallback when the keyring import throws; file permissions (POSIX mode, Windows ACL check).
- **Done when:** `rylow auth login|logout|status` works.

**M1-T16 · TUI: renderer adapter + theme tokens + 2 built-in themes + caps-based downsampling · L**
- **Files:** `tui/src/{renderer,theme}/*`.
- **Depends:** M0-T12.
- **Tests:** golden frames for a streaming message in 4 color modes.
- **Done when:** NO_COLOR and ASCII modes work.

**M1-T17 · TUI components: message, markdown, tool card (6 states), composer with history, statusline · L**
- **Files:** `tui/src/components/*`.
- **Depends:** T16.
- **Tests:** goldens at 80×24, 120×40, 40×20.
- **Done when:** the components are reviewed in the PR.

**M1-T18 · Approval UI with diff + approve once / session / always-pattern · M**
- **Files:** `tui/src/components/approval.ts`, `core/src/policy/rules.ts`.
- **Depends:** T06, T17.
- **Tests:** integration scenario 4.
- **Done when:** "always" writes a rule to project-local settings.

**M1-T19 · Interactive app wiring + slash commands: /help /model /platform /mode /new /quit /undo /sessions · L**
- **Files:** `cli/src/interactive/*`.
- **Depends:** T17, T18.
- **Tests:** e2e with mock (`RYLOW_TEST_TTY`).
- **Done when:** a demo session works end to end.

**M1-T20 · Headless: `rylow run`, `--json` NDJSON, exit codes · M**
- **Files:** `cli/src/headless/*`.
- **Depends:** T05.
- **Tests:** integration scenario 13.
- **Done when:** the output validates against the protocol schemas.

**M1-T21 · Resume + interrupted-tool handling · M**
- **Files:** `core/src/session/*`, `cli/src/commands/resume.ts`.
- **Depends:** T04, T05.
- **Tests:** scenario 7.
- **Done when:** `rylow resume` works after kill -9.

**M1-T22 · Git read tools + /git panel · S**
- **Files:** `tools/src/git/{status,diff,log}.ts`.
- **Tests:** fixture repo.
- **Done when:** R0 tools are wired.

**M1-T23 · Settings merge (user/project/local/env/flags) + validation errors · M**
- **Files:** `core/src/settings/*` (or `protocol`).
- **Tests:** precedence matrix tests.
- **Done when:** [product/SETTINGS.md](../product/SETTINGS.md) precedence is implemented.

**M1-T24 · Release workflow (trusted publishing) + 0.1.0-alpha.1 · S**
- **Files:** `.github/workflows/release.yml`.
- **Depends:** all M1 tasks.
- **Done when:** the release follows [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) (alpha subset).

## M2 — Reliable harness & context

**M2-T01 · Task ledger projections + todo_write + /tasks · M**
- **Tests:** fold from an event fixture.
- **Done when:** the ledger file list equals `git diff --name-only`.

**M2-T02 · Token estimator + budgeter + context manifest + /context · L**
- **Tests:** allocation by priority; the stable prefix order is byte-identical across turns.
- **Done when:** P15 is met.

**M2-T03 · Compaction T0 (tool-output stubs) · S**
- **Tests:** stubs reference event ids.
- **Done when:** the trigger respects `context.compactAt`.

**M2-T04 · Structured summary schema + mock/summarizer + T1 + /compact · L**
- **Tests:** schema validation; cross-check against the ledger (mismatch → ledger wins + warning).
- **Done when:** 4 consecutive compactions run in a test.

**M2-T05 · T2 working-set re-attach (fresh reads) · S**
- **Tests:** a stale copy is never re-attached.

**M2-T06 · SQLite FTS5 index + recall tool + /recall · M**
- **Tests:** recall@10 on a planted-fact fixture.
- **Done when:** the index can be rebuilt from JSONL.

**M2-T07 · run_check + detect commands (asks user to confirm) · M**
- **Tests:** detection for npm, pnpm, yarn, pytest, go test, cargo test (fixtures).
- **Done when:** results are structured (pass/fail counts, failing test names when parseable).

**M2-T08 · Verify-after-edit, retry budget, doom-loop guard, Blocked report · M**
- **Tests:** scenarios 2, 3, 12.
- **Done when:** false-done = 0 in `recovery` (mock).

**M2-T09 · Repo map (tree-sitter + regex fallback) + repo_map tool · L**
- **Tests:** symbol extraction for 6 languages; P11/P12.

**M2-T10 · Model switch mid-session (reasoning drop note, pair integrity) · M**
- **Tests:** scenario 9.

**M2-T11 · SandboxProvider + srt adapters (macOS/Linux) + `auto` mode unlock · L**
- **Tests:** S3 tests promoted to CI; `auto` without a sandbox → ask.

**M2-T12 · Project memory + AGENTS.md chain + /memory + /init · M**
- **Tests:** precedence of nested `AGENTS.md`; untrusted memory edits require approval.

**M2-T13 · Error taxonomy wiring + fallback chain + 400-repair · M**
- **Tests:** scenario 10.

**M2-T14 · longctx bench (config C) + baselines m2 · L**
- **Done when:** the [BENCHMARKS §5.6](../quality/BENCHMARKS.md) gates pass and `bench-baselines/m2.json` is committed.

**M2-T15 · Session snapshots every 500 events (P10) · S**

## M3 — Provider expansion

| ID | Title | Size |
|---|---|---|
| M3-T01 | openai-responses codec (+ encrypted reasoning replay, same model only) | L |
| M3-T02 | OpenAI provider on Responses; chat fallback | S |
| M3-T03 | anthropic-messages codec (thinking blocks + signatures, cache_control markers) | L |
| M3-T04 | Anthropic provider (API key only; no OAuth code path exists) | S |
| M3-T05 | google-genai codec (function calling, thinking config) | L |
| M3-T06 | Gemini provider + free-tier data-use warning gate | S |
| M3-T07 | DeepSeek quirks (reasoning_content replay when tools present; ignored sampling params) | S |
| M3-T08 | xAI provider (Responses; strip stop/penalties for reasoning models; effort mapping) | S |
| M3-T09 | Mistral, Qwen (intl/CN base URLs), Moonshot (honest UA), Z.ai (PAYG), Groq, Together, Fireworks, Cerebras defs + fixtures | L (split into 2 PRs if needed) |
| M3-T10 | Local defs: llamacpp, vllm, lmstudio; Ollama native `/api/tags` discovery | M |
| M3-T11 | Seed catalog with verifiedAt + list-models refresh + overrides + `rylow model refresh` | M |
| M3-T12 | Usage/cost meter + /cost + budgets + budget events | M |
| M3-T13 | Effort mapping per model + /effort UI | S |
| M3-T14 | `rylow provider test` (user-run live check, never in CI) | S |
| M3-T15 | Regenerate PROVIDER_MATRIX from catalog (script) | S |

Each M3 task: **Tests** = contract fixtures for the required cases ([TEST_STRATEGY §4](../quality/TEST_STRATEGY.md)). **Done when** the fixtures pass offline and the provider doc section is updated.

## M4 — Subagents, skills, MCP

| ID | Title | Size | Key tests |
|---|---|---|---|
| M4-T01 | Orchestrator: delegate/agent_wait/agent_cancel, budgets, concurrency 3, depth 1 | L | depth/budget enforcement |
| M4-T02 | Subagent result contract (zod) + main-agent verification hook | M | unverified-done = 0 |
| M4-T03 | /agents monitor UI | M | goldens |
| M4-T04 | git_worktree tool + writer subagents with file scopes | L | conflict detection |
| M4-T05 | Merge/review flow (main agent applies worktree diff, re-runs checks) | M | scenario 11 |
| M4-T06 | Skills discovery + spec validator + index injection | M | invalid names rejected |
| M4-T07 | skill_load + resources on demand + trust prompts | M | scenario 14 |
| M4-T08 | `rylow skills install/remove/update/trust` (git URL/path; pinned commit) | M | no auto-trust |
| M4-T09 | MCP stdio client via @modelcontextprotocol/client; tool bridge `mcp__server__tool` | L | scenario 15 |
| M4-T10 | MCP Streamable HTTP + both spec revisions | M | fake server for each revision |
| M4-T11 | MCP OAuth (PKCE S256, RFC 9728, RFC 8707 resource, CIMD→DCR, issuer-keyed creds) | L | auth fixture server |
| M4-T12 | /mcp manager + per-tool approvals + output sanitization | M | MCP security cases |
| M4-T13 | Background runs (`--background`) + attach | M | e2e |
| M4-T14 | multiagent bench (mock) | M | suite passes |

## M5 — Ecosystem integrations

| ID | Title | Size |
|---|---|---|
| M5-T01 | web_search adapter + Brave/Tavily/Exa/SearXNG backends | M |
| M5-T02 | web_fetch (HTML→MD, size cap, untrusted wrapper) | M |
| M5-T03 | GitHub native read ops + approved mutations | L |
| M5-T04 | Vercel read ops + deploy (R3) | M |
| M5-T05 | `rylow acp` (stable v1) + event/permission mapping | L |
| M5-T06 | LSP client + diagnostics-after-edit + symbol lookup | L |
| M5-T07 | MCP recipes doc + tested configs for Docker/Postgres/Redis (read-only) | S |
| M5-T08 | Routing: per-role models, suggest mode, fallback UI | M |
| M5-T09 | Model comparison / parallel review (`/review --models a,b`) | M |
| M5-T10 | `rylow bench --allow-paid` cost guard + compare reports | M |

## M6 — Hardening & 1.0

| ID | Title | Size |
|---|---|---|
| M6-T01 | Threat-model review; map every risk to SEC tests | M |
| M6-T02 | Windows sandbox evaluation (srt alpha, Docker, WSL2) → decision | M |
| M6-T03 | Performance pass to budgets on all OS | L |
| M6-T04 | Terminal matrix manual verification + fixes | L |
| M6-T05 | `rylow update` + update notice (opt-out, daily cache) | S |
| M6-T06 | User docs + troubleshooting + uninstall | M |
| M6-T07 | Accessibility pass (screen-reader-friendly plain mode, reduced motion) | M |
| M6-T08 | 1.0 release per checklist | S |

## Coverage additions (consistency audit, 2026-11-15)

The consistency audit found PRD requirements with no scheduled task. Each one is assigned below to the milestone that [PRODUCT_REQUIREMENTS.md](../PRODUCT_REQUIREMENTS.md) gives it. At milestone kick-off, insert these into that milestone's list.

| ID | PRD | Title | Size | Key tests |
|---|---|---|---|---|
| M2-T16 | X3 | Syntax highlighting: lazy-loaded shiki, theme-token mapping, downsampling for 16/256 colors, cache | M | Golden frames in truecolor/256/16/no-color; first highlight ≤ 150 ms after load |
| M2-T17 | X8 | `/theme` picker with live preview; `rylow theme import/export/preview`; theme JSON schema validation | M | Invalid theme rejected with JSON-pointer errors; round-trip export/import is byte-identical |
| M2-T18 | X9 | Aliases (`aliases.*`, `/alias`) and custom Markdown commands (`.rylow/commands/*.md`) | S | Alias expansion; project commands require a trusted workspace |
| M2-T19 | X11 | `/bug`: local redacted bug-report bundle (no upload) | S | Canary secrets absent from the bundle |
| M2-T20 | C10 | `/rewind` (restore files + fork the conversation at an event) on top of M1-T10 checkpoints | M | Restores untracked files; original session left intact |
| M3-T16 | X10 | `rylow completion <bash\|zsh\|fish\|powershell>` + hidden `__complete` | S | Completion latency < 100 ms; scripts lint clean |
| M3-T17 | D9 (moved) | **Note:** web search/fetch are scheduled in M5-T01/T02. The PRD's D9 milestone was corrected from M3 to M5 to match the roadmap. | – | – |
| M5-T11 | I2 | Optional semantic index (Ollama/provider embeddings, SQLite vectors, brute-force cosine), off by default | M | recall@10 vs grep+BM25 baseline reported on the query set |
| M5-T12 | I11/F5 | `docs-sync` skill + doc-drift check for changed public APIs | S | Flags a changed exported signature in the fixture |
