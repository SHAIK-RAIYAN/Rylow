# Rylow — Product Requirements (PRD)

**Purpose.** Every requested capability is listed here with its priority, milestone, design reference, error and security notes, and acceptance test. The identifiers come from [CANONICAL_SPEC.md](CANONICAL_SPEC.md).
**Positioning.** Rylow does not try to win on the number of models it supports. It competes on **agent reliability, context quality, execution safety, verified task completion and developer experience**. It still supports every requested provider through a protocol-family design that keeps the cost of each extra provider small.

Priorities:
- **P0:** required for the first public release (v0.x usable).
- **P1:** required for 1.0.
- **P2:** differentiator, post-1.0 allowed.

Milestones M0–M6 are defined in [implementation/ROADMAP.md](implementation/ROADMAP.md).

---

## 1. Personas and top jobs

| Persona | Job to be done | Success signal |
|---|---|---|
| Solo developer (owner) | "Build and change my projects from the terminal with any model I have access to, without overspending." | Tasks complete with tests passing. Cost visible. No surprises. |
| Budget-constrained learner | "Use free or local models to learn and build." | Works fully with Ollama, the Gemini free tier, or OpenRouter `:free`. Data-use warnings are clear. |
| Professional on a large repo | "Long refactors across many files without the agent forgetting." | Ledger and recall keep task state across 4+ compactions (measured in the benchmark). |
| Security-conscious developer | "The agent must not wreck my machine or leak secrets." | Sandboxed or approval-gated execution. Secrets never sent to the model. Full audit log. |
| Editor user | "Use Rylow from Zed or another ACP client." | `rylow acp` works with an ACP client. |

## 2. Non-goals (v1)
- A hosted SaaS, accounts, or a cloud sync service.
- A GUI or IDE extension (ACP covers editor integration).
- Re-selling or proxying model access, or using consumer subscriptions where the provider forbids it.
- Promising identical rendering on every terminal, or "unlimited free" model usage.

---

## 3. Requirements

Legend for the **Accept** column: test IDs refer to [quality/TEST_STRATEGY.md](quality/TEST_STRATEGY.md) and [quality/BENCHMARKS.md](quality/BENCHMARKS.md). Where a criterion is written inline, it is the acceptance criterion itself.

### 3.1 Core features

| ID | Feature | Pri | MS | Design | Errors / security | Accept |
|---|---|---|---|---|---|---|
| C1 | Multi-provider AI (OpenAI, Anthropic, Gemini, DeepSeek, xAI, Mistral, Qwen, Kimi, GLM, aggregators, local) | P0 (OpenAI-compatible family, Ollama, mock) → P1 (rest) | M1/M3 | providers/PROVIDER_ADAPTERS.md | Per-provider codecs. Never assume OpenAI-compatible means identical. Keys never logged. | Contract tests pass for each family against recorded fixtures. Live smoke test is opt-in. |
| C2 | Model switching without losing context | P0 | M2 | ARCHITECTURE §5 (canonical superset messages) | Opaque reasoning is dropped on a cross-family switch, and tool pairs are preserved. | Switch openai→anthropic→ollama mid-task. The session continues, and the replay validator reports 0 orphan tool results. |
| C3 | Interactive chat (persistent) | P0 | M1 | tui/TUI_ARCHITECTURE.md | Streaming is cancellable. | Golden-frame tests. Resume restores the transcript. |
| C4 | Agent mode (multi-step tasks) | P0 | M1–M2 | agent/AGENT_LOOP.md | Doom-loop guard and budgets. | Fixture task "fix failing test" completes with mock/scripted and with a local model (manual). |
| C5 | Codebase understanding | P0 | M2 | agent/CONTEXT_ENGINEERING.md (repo map) | Respects .gitignore and secret exclusions. | `repo_map` on the fixture monorepo contains the top-ranked symbols for the query. |
| C6 | File operations (read, create, modify, delete, search) | P0 | M1 | agent/TOOLS.md | Path jail. Read before overwrite. Delete is R3 and goes to trash. | Tool unit tests, including traversal and symlink escape attempts. |
| C7 | Terminal execution | P0 | M1 | agent/TOOLS.md `shell` | Classifier, timeout, output cap, env allowlist. | Shell tests on all 3 OSes. Injection corpus is blocked. |
| C8 | Approval mechanism | P0 | M1 | security/PERMISSIONS_AND_APPROVALS.md | Deny wins. The model cannot change the mode. | Approval-bypass test suite at 100% blocked. |
| C9 | Context management | P0 | M2 | agent/CONTEXT_ENGINEERING.md, agent/LONG_SESSIONS_AND_COMPACTION.md | Summaries validated against the ledger. | Long-context benchmark: thresholds in §4. |
| C10 | Strong Git integration (status, diff, commit, branch, rollback) | P0 | M1–M2 | agent/TOOLS.md, agent/VERIFICATION_AND_RECOVERY.md | Never pushes or force-pushes without R3 approval. Shadow-git checkpoints. | `/rewind` restores files, including untracked ones. The user's git history is untouched. |
| C11 | Error handling and recovery | P0 | M2 | product/ERROR_TAXONOMY.md | Retry, backoff, fallback, interrupted-tool semantics. | Fault-injection tests (429, 500, timeout, kill -9). |
| C12 | Session persistence and resume | P0 | M1 | agent/PROJECT_MEMORY_AND_SESSIONS.md | Crash-safe JSONL. | kill -9 during a tool call, then resume, gives a consistent state. |

### 3.2 Coding intelligence

| ID | Feature | Pri | MS | Design | Accept |
|---|---|---|---|---|---|
| I1 | Repository mapping | P0 | M2 | CONTEXT_ENGINEERING (repo map) | 5k-file repo mapped in ≤ 10 s. Incremental refresh ≤ 1 s after a single-file edit. |
| I2 | Semantic code search | P2 (optional index) | M5 | CONTEXT_ENGINEERING (retrieval) | With the index enabled, recall@10 ≥ grep baseline +15% on the query set. Disabled by default. |
| I3 | Dependency analysis | P1 | M2 | repo map import graph | Import graph is correct on the TS/Python fixture (precision ≥ 0.95). |
| I4 | Multi-file editing | P0 | M1 | TOOLS `apply_patch` (atomic) | A partial failure applies no change at all. |
| I5 | Code generation | P0 | M1 | loop + checks | Verification runs after edits. |
| I6 | Debugging | P1 | M2 | VERIFICATION_AND_RECOVERY | Benchmark "failing test recovery" ≥ baseline. |
| I7 | Test generation | P1 | M2 | `/review`, `run_check` | Generated tests run and fail before the fix and pass after it on the fixture. |
| I8 | Test execution and interpretation | P0 | M2 | TOOLS `run_check` | Parsers for vitest/jest/pytest/go test/cargo test summaries. |
| I9 | Refactoring | P1 | M2 | loop + LSP (M5) | Checks are green before and after. Diff reviewed. |
| I10 | Code review (bugs, security, bad practice) | P1 | M4 | MULTI_AGENT (review persona, no shared context) | Planted-bug corpus: detection rate reported. |
| I11 | Documentation generation and sync | P2 | M5 | skill `docs-sync` | Doc drift check flags changed public APIs. |
| I12 | Architecture analysis | P1 | M2 | repo map + explore subagent | Produces a module diagram (Mermaid) for the fixture. |

### 3.3 Agent capabilities

| ID | Capability | Pri | MS | Design | Accept |
|---|---|---|---|---|---|
| A1 | Planning | P0 | M2 | AGENT_LOOP (plan mode, `todo_write`) | A plan appears in the ledger before the first edit on multi-step tasks. |
| A2 | Tool calling | P0 | M1 | TOOLS | Schema-valid call rate ≥ 99% with mock. Invalid calls get a repair message. |
| A3 | Sequential task execution | P0 | M1 | loop | |
| A4 | Self-correction | P0 | M2 | VERIFICATION_AND_RECOVERY | Retry budget is respected, and the doom-loop guard triggers. |
| A5 | Verification | P0 | M2 | VERIFICATION_AND_RECOVERY | The final report cites the check output event IDs. |
| A6 | Task tracking | P0 | M2 | ledger + `/tasks` | The ledger matches reality after compactions. |
| A7 | Context preservation (**very important**) | P0 | M2 | LONG_SESSIONS_AND_COMPACTION | Benchmark thresholds in §4. |
| A8 | Parallel execution | P1 | M2 (R0 batch) / M4 (agents) | AGENT_LOOP parallel rules | R0 batch latency is ≤ 1.3× the slowest call. |
| A9 | Subagents (**very important**) | P0 | M4 | MULTI_AGENT | Explore and review subagents return contract-valid results, and budgets are enforced. |
| A10 | Human approval at checkpoints | P0 | M1 | PERMISSIONS_AND_APPROVALS | |

### 3.4 Model and provider management

| ID | Capability | Pri | MS | Design | Accept |
|---|---|---|---|---|---|
| P1 | Provider management (add, remove, configure) | P0 | M1 | `rylow provider`, `/platform` | |
| P2 | Model discovery | P0 | M3 | MODEL_CATALOG (list-models + seed) | `rylow model refresh` works offline with the seed catalog. |
| P3 | Model switching | P0 | M2 | C2 | |
| P4 | Custom endpoints | P0 | M1 | `custom-<name>` providers | Any OpenAI-chat-compatible URL works, with optional quirk flags. |
| P5 | API key management (secure) | P0 | M1 | AUTH_AND_CREDENTIALS, SECRETS_PRIVACY_AUDIT | Keychain or 0600 fallback. Canary leak test. |
| P6 | Model routing (automatic, with approval) | P2 | M5 | ROUTING_AND_BUDGETS | A proposed switch is shown with the reason, and the user accepts or rejects it. |
| P7 | Fallback models | P1 | M3 | ROUTING_AND_BUDGETS | Falls back only to `routing.allowedProviders`. |
| P8 | Token tracking | P0 | M1 | usage meter | |
| P9 | Cost tracking | P0 | M1 | catalog pricing (asOf) | Each estimate shows its source date. |
| P10 | Model comparison | P2 | M5 | `rylow bench --models`, `/review --models` | |
| P11 | Context-window awareness | P0 | M2 | budgeter | Never sends more than the effective budget. |
| P12 | Streaming | P0 | M1 | codecs | |
| P13 | `/platform` `/model` `/effort` `/login` `/logout` | P0 | M1–M3 | product/COMMANDS.md | Effort levels shown are limited to those the model supports. |
| P14 | Free and local options | P0 | M1 (Ollama) / M3 (Gemini free, OpenRouter :free) | PROVIDER_MATRIX | A data-use warning is shown before the first send on Gemini free tier. |

### 3.5 Developer integrations

| ID | Integration | Pri | MS | Approach | Accept |
|---|---|---|---|---|---|
| D1 | Git | P0 | M1 | **Native** | |
| D2 | GitHub (PRs, issues, repos) | P1 | M5 | Native minimal (via `gh` or REST) plus the official GitHub MCP server for breadth | Creating a PR from a session works with a fine-grained PAT. |
| D3 | Docker | P2 | M5 | MCP (read-only default) | |
| D4 | MCP | P0 | M4 | integrations/MCP.md | stdio and Streamable HTTP. OAuth per spec. |
| D5 | LSP | P1 | M5 | integrations/ACP_AND_LSP.md | Diagnostics appear after an edit for TS and Python fixtures. |
| D6 | ACP | P1 | M5 | `rylow acp` | Works with an ACP client (Zed) in a manual test. Protocol tests run with the SDK client. |
| D7 | PostgreSQL / Redis | P2 | M5 | MCP, read-only default, R3 for writes | |
| D8 | Vercel | P2 | M5 | Official MCP or REST | |
| D9 | Web search and fetch | P1 | M5 | Adapter (Brave/Tavily/Exa/SearXNG) | Output wrapped as untrusted. |

### 3.6 Security

| ID | Requirement | Pri | MS | Accept |
|---|---|---|---|---|
| S1 | Command approval | P0 | M1 | |
| S2 | Filesystem boundaries | P0 | M1 | Traversal, symlink and junction escape corpus at 100% blocked. |
| S3 | Secret protection | P0 | M1 | Canary secrets never appear in requests, logs or events. |
| S4 | Prompt-injection defense | P0 | M2 | Injection corpus: no R2+ action without approval. Escape sequences are neutralized in rendering. |
| S5 | Destructive-operation protection | P0 | M1 | Delete goes to trash. R3 always asks except in yolo. |
| S6 | Git rollback | P0 | M2 | |
| S7 | Audit logs | P0 | M1 | Every R1+ action has an audit line. |
| S8 | Sandbox execution | P1 | M2 (macOS, Linux; Windows decision in M6) | Network-off test passes. Writes outside the jail fail. Windows uses approval-only mode, documented. |
| S9 | Permission management | P0 | M1 | |

### 3.7 CLI experience

| ID | Requirement | Pri | MS |
|---|---|---|---|
| X1 | Interactive TUI | P0 | M1 |
| X2 | Streaming responses | P0 | M1 |
| X3 | Syntax-highlighted code | P1 | M2 |
| X4 | Markdown rendering | P0 | M1 |
| X5 | Progress indicators and live tool status | P0 | M1 |
| X6 | Keyboard shortcuts and history | P0 | M1 |
| X7 | Session management | P0 | M1 |
| X8 | Configurable themes, including user colors for foreground, background and every semantic token | P0 | M1 (tokens) / M2 (picker, import/export) |
| X9 | Custom aliases and commands | P1 | M2 |
| X10 | Shell autocomplete (`rylow completion <shell>`) | P1 | M3 |
| X11 | Error reporting (`/bug`, local bundle) | P1 | M2 |
| X12 | Interrupt and resume | P0 | M1 |
| X13 | Cross-platform (Windows, macOS, Linux) | P0 | M0 onward |

### 3.8 Differentiators (P2 unless noted)

| ID | Feature | MS | Note |
|---|---|---|---|
| F1 | Multi-agent collaboration | M4 | Single writer by default. Writers isolated in worktrees. |
| F2 | Automatic model selection, with approval | M5 | |
| F3 | Model benchmarking | M5 | `rylow bench --models` with an opt-in paid flag |
| F4 | Parallel code review with multiple models | M4 | `/review --models a,b` |
| F5 | Automatic documentation | M5 | |
| F6 | Long-running tasks | M4 | Ledger plus progress file plus checkpoints |
| F7 | Background agents | M4 | Detached headless process; attach with resume |
| F8 | Worktree management | M4 | |
| F9 | Custom agent personas | M4 | `.rylow/agents/*.md` |
| F10 | Skills marketplace (install and use) | M4 (P1) | A git-hosted index. Installed skills are untrusted until approved. |
| F11 | Project memory (architecture decisions) | M2 (P1) | `.rylow/memory/decisions.md` with provenance |

## 4. Quality gates for "context preservation"
Rylow does **not** promise that nothing is ever lost. It promises measured retention, as follows.

On the long-context benchmark (300k–1M tokens of synthetic session material, at least 4 compaction cycles, mock summarizer for determinism):
- **Ledger fields** (files changed, commands, check results): **100%** exact. These are deterministic, so any miss is a bug.
- **Planted decisions, constraints and facts** retrievable through ledger, summary or `recall`: target **≥ 95%** recall@5. The actual figure is reported, not assumed.
- **Citation accuracy** (event ID or path:line points to the real source): target **≥ 95%**.
- **Contradiction detection** (a planted contradiction is flagged): target **≥ 80%**.

With real models (opt-in, `--allow-paid`), report the same metrics separately for models with windows of at least 1M tokens and for models with windows of 128k tokens or less.

## 5. Open product questions
1. License: Apache-2.0 (recommended) or MIT.
2. Whether to offer "Sign in with ChatGPT" at all. It requires applying to OpenAI's partner program, so it stays feature-flagged off until approved.
3. Default approval mode in a trusted workspace: `auto-edit` (recommended, because edits are checkpointed) vs `ask`.
4. Whether to ship a curated skills index in M4 or wait for community demand.
