# Workstream D: Agent Harness, Context Engineering and Multi-Agent Orchestration

**Scope.** Agent loop patterns, context assembly and budgets, compaction across repeated cycles, durable state and resume, subagent orchestration, routing, and how to benchmark long-horizon work.

**Method.** This workstream draws on the pass-1 angle "Context engineering and multi-agent practice" (Anthropic ×3, Cognition ×2, OpenAI compaction guide) and on Hermes and Pi findings from workstream A. One claim was adversarially verified (compaction guidance). The rest are 📄 extractions from those pages. **No benchmark was run.**

**Legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🧠 background knowledge, needs checking · ❌ refuted · (B) = blog source.

---

## 1. Findings

### 1.1 Compaction and long horizons
| # | Finding | Evidence |
|---|---|---|
| D-1 | Claude Code compacts by having the model summarize history. It keeps **architectural decisions, unresolved bugs and implementation details**, drops redundant tool output, and continues with the summary plus the **five most recently accessed files**. **Tool-result clearing** is "one of the safest lightest touch forms of compaction." | ✅ D1 |
| D-2 | Compaction alone is **not enough** for long-running agents. A compacted summary can lose clear instructions, so the next session needs **explicit persisted state**. | 📄 D2 |
| D-3 | Anthropic's long-running harness has an **initializer** that writes a feature list, `claude-progress.txt` and `init.sh`, then a **coding agent** that makes incremental progress each session. Task state is a **JSON feature list** where each feature starts failing and the agent may only flip `passes` (JSON was chosen because models are less likely to clobber it). | 📄 D2 |
| D-4 | Observed failure modes: trying to one-shot the whole app, and declaring the project done too early. Fixes: one feature per session, plus git commits with descriptive messages so bad changes can be reverted. End-to-end browser testing helped a lot. | 📄 D2 |
| D-5 | **Just-in-time retrieval**: keep lightweight identifiers (paths, queries, links) and load data with glob or grep on demand instead of preloading. | 📄 D1 |
| D-6 | **Context rot**: recall accuracy falls as context grows, so treat context as a finite attention budget and don't fill the window. | 📄 D1 |
| D-7 | Keep the tool set small and non-overlapping, with token-efficient results. If a human can't tell which tool to use, neither can the agent. Use structured notes outside the window (NOTES.md). | 📄 D1 |
| D-8 | OpenAI Responses offers server-side compaction (`context_management.compact_threshold`). Its output is an **encrypted, opaque** item that is useless as a human-readable or portable summary. `/responses/compact` is stateless and ZDR-friendly. | 📄 B12 |
| D-9 | Cognition: a dedicated model that compresses history into key details, events and decisions is hard to get right. They fine-tuned small models for it. | 📄 D4 (B) |

### 1.2 Multi-agent
| # | Finding | Evidence |
|---|---|---|
| D-10 | Multi-agent systems use about **15× the tokens** of chat. Token usage explains about 80% of performance variance on BrowseComp. | 📄 D3 |
| D-11 | Orchestration fits **coding less well than research**, because coding has fewer truly parallel subtasks and more shared context. | 📄 D3 |
| D-12 | Orchestrator–worker (Opus 4 lead with Sonnet 4 workers) beat a single Opus 4 agent by 90.2% on Anthropic's internal research eval. | 📄 D3 |
| D-13 | The lead agent saves its plan to external memory (context beyond 200k tokens is truncated). Subagents write to external stores and return **lightweight references**. The system resumes from the point of failure. | 📄 D3 |
| D-14 | Subagents explore with tens of thousands of tokens and return condensed summaries of **1,000–2,000 tokens**. | 📄 D1 |
| D-15 | Rewriting a tool description cut task time by 40%. Parallel tool calls cut research time by up to 90%. | 📄 D3 |
| D-16 | Cognition: the default should be a single-threaded agent that shares full context. Parallel subagents given only the original task make **conflicting implicit decisions** (the Flappy Bird example). | 📄 D4 (B) |
| D-17 | Cognition (follow-up): in practice, **one writer**; read-only subagents behave like tool calls. A **reviewer with no shared prior context** works best (Devin Review catches ~2 bugs/PR, 58% severe, self-reported). Use a map-reduce-and-manage shape and avoid swarms. A cheap model consulting an expensive "smart friend" did not work with SWE-1.5 as the primary. | 📄 D5 (B) |

### 1.3 Loop mechanics (from reference projects)
| # | Finding | Evidence |
|---|---|---|
| D-18 | Hermes splits turn phases into modules (prep, API call, API error, overflow, truncation, recovery). | ✅ |
| D-19 | Hermes: never inject partial responses on interrupt; fall back to other providers on 429/5xx/401/403. | 📄 |
| D-20 | Pi ships a separate durable-state package (`pi-durable`). | ✅ |
| D-21 | Codex `exec --json` gives NDJSON events, with resume and fork. | 📄 |

## 2. Synthesis → Rylow design (see agent/CONTEXT_ENGINEERING.md, agent/MULTI_AGENT.md)

1. **Deterministic task ledger** (from D-2, D-3, D-13). Files touched, commands and results, check outcomes and checkpoints come from *events*, not from summaries. The plan and decisions change only through tools (`todo_write`, `memory_write`). The ledger is rendered into every request and survives any number of compactions.
2. **Tiered compaction** (from D-1, D-6):
   - T0: clear tool results, leaving stubs with event IDs.
   - T1: write a structured summary with fixed fields (objective, constraints, decisions with rationale, open bugs, files, commands, tests, next actions, provenance IDs), then validate it against the ledger.
   - T2: re-read the working set fresh.
3. **Recall tool** (from D-5). Raw events stay in JSONL and are indexed in FTS5, so compacted details can be retrieved on demand. This is the mechanism that makes "lost" details recoverable. Rylow still does **not** claim that nothing is lost.
4. **Provider server compaction is optional** (D-8). It never replaces Rylow's portable summary.
5. **Subagents as tool calls** (D-14, D-16, D-17):
   - Read-only by default.
   - At most one writer per file scope, using a worktree.
   - Output contract capped at about 1.5k tokens, with `path:line` evidence.
   - Reviewers get a **fresh context**.
   - Hard token and concurrency budgets (D-10).
   - Avoid parallel writers on shared concerns (D-11, D-16).
6. **Verification over claims** (D-4). Run configured checks and inspect the diff before reporting done. Use one feature at a time for long tasks, with checkpoints.
7. **Routing caution** (D-17). Cheap-primary plus expensive-advisor routing is not a proven win, so make routing suggestions user-approved and measure them with `rylow bench`.

## 3. Benchmark implications
- There is no published 3–4-cycle retention benchmark among these sources. Rylow must build its own (see quality/BENCHMARKS.md and quality/PERFORMANCE_BUDGETS.md): planted facts across 4 forced compactions, ledger exactness against the git diff, decision retention, and recall precision, run offline with the mock provider plus an optional local model.
- Context rot (D-6) means the benchmark should compare "full window" against "budgeted plus recall" on quality, not only on cost.

## 4. Refuted claims
- Hermes compression thresholds and lineage (1-2).
- Hermes concurrency and iteration budgets (0-3).
Rylow's defaults (compact at 0.75 of the effective budget, R0 concurrency 8, max subagent depth 1) are Rylow's own choices and must be tuned by benchmark, not copied.

## 5. Gaps
- No verified data on repo-map quality (tree-sitter vs ctags), on embedding retrieval vs grep for code, or on prompt-cache hit rates per provider.
- No public long-horizon benchmark adopted yet. Candidates such as SWE-bench-style tasks were not researched (🧠).
