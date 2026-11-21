# Consistency Audit & Gap Analysis

**Date:** 2026-11-15.
**Scope:** every Markdown file in this folder except `research/raw/`.
**Method:** automated checks plus a manual pass over the conflict notes from each section writer in `_audit/`.

## 1. How the blueprint was produced
- **Research:** two deep-research workflow passes.
  - Each pass had 5 search angles, roughly 106 agents and 24–25 fetched sources.
  - In each pass, 25 claims were put to 3-vote adversarial verification: pass 1 confirmed 22 and refuted 3, pass 2 confirmed 23 and refuted 2.
  - These were followed by direct npm-registry checks and local checks.
  - All raw outputs are in `research/raw/`.
- **Writing:**
  - The parent wrote the canonical core: CANONICAL_SPEC, ARCHITECTURE, TECH_STACK_DECISION, ADR-0001, the PRD and this audit.
  - Seven parallel section writers then each filled one folder. Every writer had the full research context and logged conflicts in `_audit/*.md`.

## 2. Automated checks run

| Check | Result |
|---|---|
| Relative Markdown links resolve (all 91 `.md` files) | ✅ 0 broken. Fixed: several links to a non-existent `security/PERMISSIONS_AND_SANDBOX.md` and 1 to `quality/BENCHMARKS_AND_PERF_BUDGETS.md` |
| Mermaid syntax (all 38 diagrams parsed with mermaid 12.3.0 in headless Edge) | ✅ 38/38 parse. Fixed: 1 sequence diagram in `agent/MULTI_AGENT.md` (a `;` inside a message) |
| Agent Skills frontmatter (13 skills) | ✅ name = directory, lowercase-hyphen, description ≤ 1024 chars, body < 500 lines (checked by the handoff writer) |
| Stale settings keys (`model.roles.*`, `permissions.defaultMode`, `git.checkpointMax*`, `web.blockedDomains`, `review.validateTop`, `providers.*.dataPolicyAcknowledged`, `routing.auto`, `update.check`, `ui.plain`, `model.catalogOverrides`) | ✅ 0 remaining outside `_audit/` |
| Non-canonical tool names (`run_command`, `search_text`, `list_files`, `delegate_task`, …) | ✅ none. `file_diff` is documented as an alias of `git_diff` |
| `LEARNING_GUIDE.pdf` | ✅ 87 pages, "page N of 87" footer on every page, a table of contents, and 9/9 diagrams rendered. Text extraction confirms it runs through the last glossary entry |

## 3. Conflicts resolved (decision → where recorded)

| Conflict | Decision | Recorded in |
|---|---|---|
| Settings namespaces missing (`tools`, `session`, `checkpoints`, `catalog`, `locks`) | Added | CANONICAL_SPEC §9 |
| Model role keys | `model.main\|plan\|subagent\|review\|summarize\|title` | CANONICAL_SPEC §9, SETTINGS |
| `context.maxTokens` default (`null` vs 200k) | **200,000** by default; `null` means the full window. Reasons: cost and context rot | SETTINGS, CONTEXT_ENGINEERING, MODEL_CATALOG |
| Summarizer model default | Cheapest model **of the same provider as `main`**, for data locality | LONG_SESSIONS_AND_COMPACTION, ROUTING_AND_BUDGETS |
| Reasoning replay on model switch | Same provider: replay. Cross-provider: drop. Before a compaction boundary: drop | ARCHITECTURE §5, PROVIDER_ADAPTERS §7.1 |
| Tool output cap (30 KB vs 1 MB) | 30 KB is sent to the model (`tools.maxOutputBytes`). The 1 MB figure is the separate in-memory capture buffer | PERFORMANCE_BUDGETS, SETTINGS |
| Headless exit codes | 0 ok · 1 error · 2 usage · 3 needs input/approval/consent · 4 blocked · 5 budget · 6 policy · 130/143 | AGENT_LOOP §8, COMMANDS, ERROR_TAXONOMY, CANONICAL_SPEC §4 |
| Free-tier consent in headless mode | Exit 3 `PROVIDER_POLICY_UNACKNOWLEDGED` unless `--accept-free-tier-terms` | AUTH_AND_CREDENTIALS, COMMANDS |
| `run.result` event | Added as a headless-only, non-persisted event | CANONICAL_SPEC §8 |
| New tools (LSP, MCP search/resource, GitHub) | Added with risk levels | CANONICAL_SPEC §7 |
| New commands and flags (`completion`, `audit`, `uninstall`, `sessions reindex`, `skills search/block`, `mcp import`, `doctor --reset-terminal`, `/permissions`, `/copy`, `--trust`, `--plain`, `--accept-free-tier-terms`) | Added | CANONICAL_SPEC §4–5 |
| New paths (trust store, history, lockfiles, checkpoints, trash, personas, managed policy, …) | Added | CANONICAL_SPEC §3 |
| Roadmap reordering (openai-chat, policy and path jail in M1; sandbox in M2) | Accepted | ROADMAP §1, PRD S8 |
| Web search milestone (PRD M3 vs roadmap M5) | M5 | PRD D9, TASK_BREAKDOWN |
| PRD features with no task (syntax highlighting, theme import/export, aliases, `/bug`, `/rewind`, completion, semantic index, docs sync) | Tasks added | TASK_BREAKDOWN "Coverage additions" |
| Missing reference re-check | Added task M0-T14b | TASK_BREAKDOWN |
| ACP SDK: research claim refuted 0-3, but npm shows `@agentclientprotocol/sdk@2.7.0` Apache-2.0 | **The npm registry is authoritative** 🔎. The refutation concerned the repo page wording | TECH_STACK_DECISION §5, research/AGENT_E |

## 4. Remaining gaps (not resolvable from available evidence)

| # | Gap | Risk | Mitigation in plan |
|---|---|---|---|
| G1 | Claw Code's current status and architecture were not verified | Low: not used as a reference | M0-T14b re-check |
| G2 | Codex's Windows sandbox backend is unverified (the claim was refuted 1-2) | Medium: the Windows safety design | M6-T02 evaluation. Windows stays approval-gated meanwhile |
| G3 | Provider facts for Mistral, Qwen, Groq, Together, Fireworks, Cerebras, Cohere, Bedrock and Azure are mostly 🧠 | Medium: adapter quirks may differ | Contract tests with recorded fixtures before each provider ships (M3) |
| G4 | Free tiers other than Gemini, OpenRouter and local are unverified | Medium: user expectations | The PROVIDER_MATRIX §4 "Free-access summary" advertises only verified ones |
| G5 | GitHub and Vercel official MCP server details, and web-search API free tiers | Low | Marked UNVERIFIED. M5 tasks begin with doc re-checks |
| G6 | How Google Antigravity loads rules and skills, and its quotas | Medium: handoff friction | The handoff docs give a fallback ("paste the rules at session start") |
| G7 | Whether `bunx @rylow/cli` runs under Node or Bun on each OS | Low | Spike S2 |
| G8 | TUI renderer choice (pi-tui vs Ink 8) | High: UX | Spike S1 with numeric gates. The `Renderer` interface isolates the choice |
| G9 | Real-model retention across ≥ 4 compactions is unmeasured | High: the core claim | The `longctx` benchmark (deterministic mock gates in M2; opt-in paid runs report separately for ≥1M and ≤128k windows) |
| G10 | Performance targets are unmeasured | Medium | Spikes S1, S2 and S5, plus the M6 perf pass |
| G11 | No commit SHAs were pinned for the reference repos; research used the default-branch state on 2026-11-15 | Low | M0-T14b records SHAs |
| G12 | Some redaction patterns depend on provider key formats (🧠) | Medium: secret leakage | Exact-value redaction of known secrets is primary; pattern redaction is secondary |

## 5. Owner decisions still open
1. License (Apache-2.0 recommended).
2. npm org `@rylow` and GitHub repo creation.
3. A domain for the theme schema and MCP CIMD document (`rylow.dev` is a placeholder; GitHub Pages works).
4. Whether to apply for OpenAI "Sign in with ChatGPT".
5. `session.retentionDays` (default 90). Deleting history by default may surprise users.
6. Default approval mode in a trusted workspace (`auto-edit` recommended).
