# ADR-0005: Context and memory architecture

- **Status:** Accepted (pending M2 benchmark confirmation of defaults)
- **Date:** 2026-11-15
- **Deciders:** Rylow owner, blueprint author
- **Related:** [agent/CONTEXT_ENGINEERING.md](../agent/CONTEXT_ENGINEERING.md), [agent/LONG_SESSIONS_AND_COMPACTION.md](../agent/LONG_SESSIONS_AND_COMPACTION.md), [agent/PROJECT_MEMORY_AND_SESSIONS.md](../agent/PROJECT_MEMORY_AND_SESSIONS.md)

## Context

Rylow must keep long tasks coherent across many requests, several compactions and model switches, while using few tokens. The owner's benchmark ambition is 3–4 iterations' worth of ~1M tokens of work ending in a correct answer. Evidence checked 2026-11-15:

- Recall degrades as context grows ("context rot"). Just-in-time retrieval beats pre-loading, and tool-result clearing is the lightest safe compaction. (https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Compaction alone is insufficient. Long-running agents need explicit persisted state such as a JSON feature list and a progress file. (https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Provider-native compaction (OpenAI Responses) is opaque, encrypted and single-provider. (https://developers.openai.com/api/docs/guides/compaction, fast-changing)
- History compression is hard to get right (Cognition, blog).

## Decision

1. **Event log as the source of truth.** Use append-only `events.jsonl` per session. The ledger, index and session list are projections.
2. **A deterministic Task Ledger** is rendered into every request. Files changed, commands, check results, checkpoints and subagent status are computed by code from events. Plan, decisions, constraints and open questions are model-maintained only via `todo_write` and `memory_write`.
3. **Tiered compaction** triggers on tokens (`context.compactAt` × effective budget, default 0.75), never on turn count:
   - T0 clears tool outputs.
   - T1 writes a structured `CompactionSummary` with mandatory event/path references. Code validates it against the ledger and checks for contradictions, and falls back to a deterministic summary.
   - T2 re-attaches the working set fresh.
4. **Raw events are never deleted by compaction.** The `recall` tool (FTS5) retrieves exact details.
5. **Cache-friendly packet ordering:** stable prefix → semi-stable → volatile. Codecs place provider cache markers.
6. **Repo map** combines a file tree, manifests, tree-sitter WASM symbols (regex fallback) and an import graph with personalized PageRank. It is stored in `index.sqlite`. Semantic embeddings are optional and off by default.
7. **Project memory** is kept in the repository (`.rylow/memory/facts.jsonl`, `decisions.md`). Each fact has content-hash anchors so staleness can be detected. User-level preferences require explicit consent.
8. **Provider-native compaction** is an optional transport optimization only. It never replaces Rylow's own summaries.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Sliding window (drop oldest turns) | Silently loses decisions and constraints. Fails the planted-fact benchmark by design. |
| Pure LLM summarization (no ledger) | Summary drift compounds over cycles, and file and test facts become hallucination-prone. |
| Full transcript in every request (rely on 1M windows) | Context rot, cost, and most models lack 1M windows. |
| Vector-DB-centric memory (embeddings for everything) | Needs a paid or local embedding model, retrieves similar text rather than state, and adds a dependency. Kept as an optional layer only. |
| Provider-native compaction as primary | Opaque, unverifiable, provider-locked. |

## Consequences

- **Positive.** Deterministic facts survive any number of compactions. Every summary claim can be traced to raw events. Works offline with mock and local models. Testable with property tests.
- **Negative.** Implementation complexity: projections, validators and FTS index. The summarizer is an extra model call that costs tokens (target ≤ 15% overhead). Heuristic contradiction detection will miss some conflicts.
- **Measured, not promised.** Retention of model-maintained knowledge is reported by `rylow bench long-context` (≥ 4 compaction cycles). Targets: ≥ 90% planted-fact recall with `recall`, 100% deterministic-field accuracy.

## Validation

- M2 exit requires LS-1…LS-8 and CE-1…CE-9 to pass, plus the long-context benchmark targets with the mock scripted summarizer and at least one local model via Ollama.
- Defaults to revisit with data: `context.compactAt` and `context.maxSummaries`, and whether `context.verifySummaries` should default to `heuristic` or `llm`.
