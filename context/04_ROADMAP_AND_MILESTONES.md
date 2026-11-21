# Roadmap & Milestone Breakdown — Rylow

Dependency-ordered implementation plan from M0 through M6.

---

## 1. Milestones Overview

```
M0: Foundations & Spikes
 └── M1: Usable Local Agent (openai-chat codec, basic loop, fs/shell tools, TUI, policy)
      └── M2: Reliable Harness & Context (ledger, tiered compaction, recall, checkpoints, verify)
           ├── M3: Provider Expansion (responses, messages, genai codecs, catalog, cost)
           └── M4: Subagents, Skills & MCP (orchestrator, worktree writers, MCP client)
                └── M5: Ecosystem Integrations (ACP, LSP, GitHub/Vercel MCP, search)
                     └── M6: Hardening & 1.0 Release (full security suite, performance budgets)
```

---

## 2. Milestone M0 — Foundations & Spikes

- **M0-T01 · Monorepo Skeleton:** Root `package.json` (npm workspaces), `tsconfig.base.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `vitest.setup.ts`, `.gitattributes`, `.nvmrc`, and package stubs.
- **M0-T02 · CI Workflow:** `.github/workflows/ci.yml` (9-cell matrix: Ubuntu, macOS, Windows × Node 22, 24, 26 + Bun).
- **M0-T03 · Dependency Direction Check:** `scripts/check-deps.mjs` ensuring layering rules.
- **M0-T04 · Protocol: IDs, Errors, Messages:** Zod schemas for IDs, error codes, and canonical content blocks.
- **M0-T05 · Protocol: Event Envelope & Types:** Zod schemas for all 20+ event types in CANONICAL_SPEC §8.
- **M0-T06 · Protocol: Tool Contract & Risk:** Schema for `ToolContract<I, O>` with risk levels R0–R3.
- **M0-T07 · Protocol: Settings Schema Skeleton:** Settings schema with defaults and migration framework.
- **M0-T08 · Testkit: Clock, IDs, Fixtures:** Deterministic fake clock, seeded ULID, synthetic repo builder (`ts-small`).
- **M0-T09 · AI: ModelClient & mock/scripted:** Mock provider supporting YAML scenario playback.
- **M0-T10 · CLI Stub & Doctor:** `rylow --version` and `rylow doctor` terminal capability probe.
- **M0-T11 · Spike S2: Pack & Install Smoke:** `npm pack` smoke test on Windows, macOS, Linux.
- **M0-T12 · Spike S1: TUI Renderer Comparison:** Benchmark evaluating `@earendil-works/pi-tui` vs Ink 8.
- **M0-T13 · Spike S3: Sandbox Runtime:** `@anthropic-ai/sandbox-runtime` probe on macOS and Ubuntu.
- **M0-T14 · Spikes S4 & S5: SQLite FTS5 & Tree-sitter:** `node:sqlite` FTS5 verification and WASM grammars timing.
- **M0-T14b · Reference & Fact Re-check:** Verification of external fast-changing facts.
- **M0-T15 · M0 Exit Review:** Audit against exit criteria.

---

## 3. Milestone M1 — Usable Local Agent

- Codecs & Providers: `ai/src/sse.ts`, `openai-chat` codec, provider registry (`ollama`, `openai`, `openrouter`, `custom-*`).
- Core & Policy: `events.jsonl` store, agent loop v1, policy engine (modes × risk table), path jail.
- Tools: `read_file`, `read_many`, `list_dir`, `glob`, `grep`, `write_file`, `edit_file`, `apply_patch`, `shell`, `process_*`, shadow-git `checkpoint`, `/undo`.
- Security & Credentials: Redaction engine, OS keychain + credentials file fallback, env allowlist.
- TUI: Renderer adapter, 2 themes, message/tool-card/approval components, composer with history, interactive app.
- Headless & CLI: `rylow run`, `--json` NDJSON events, stable exit codes (0–6).

---

## 4. Definition of Done (Per Task)

1. Tests added and passing locally and in CI. Real test output pasted in session report.
2. No new runtime dependencies without a `DECISIONS.md` entry.
3. Relevant blueprint and user docs updated if behavior diverged.
4. `IMPLEMENTATION_STATUS.md` updated.
5. Zero network calls or paid API keys used in tests.
