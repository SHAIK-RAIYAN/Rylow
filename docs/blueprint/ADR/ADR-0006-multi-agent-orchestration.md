# ADR-0006: Multi-agent orchestration model

- **Status:** Accepted
- **Date:** 2026-11-15
- **Related:** [agent/MULTI_AGENT.md](../agent/MULTI_AGENT.md), [ARCHITECTURE.md §7](../ARCHITECTURE.md)

## Context

The owner wants subagents that run independent tasks and report results back to the main agent. Published evidence (checked 2026-11-15) supports this, with two caveats: subagents are expensive, and they are risky for coding.

- **Cost:** multi-agent systems use about 15× the tokens of chat. They help most in breadth-first research, and coding is less parallelizable. Lead + worker subagents return summaries of roughly 1–2k tokens. (https://www.anthropic.com/engineering/multi-agent-research-system)
- **Conflicts:** parallel agents given only the original task make conflicting decisions. Systems work best when one agent writes, read-only subagents behave like tool calls, and fresh-context reviewers are effective. (https://cognition.ai/blog/dont-build-multi-agents, https://cognition.com/blog/multi-agents-working, both blogs)

## Decision

1. **Orchestrator-worker, subagents as a tool.** The main agent calls `delegate` with `SubagentSpec`s, which may form a DAG via `dependsOn`. It receives schema-validated `SubagentResult`s. Subagents run in-process as separate `AgentRunner`s with isolated context.
2. **Single writer by default.** Built-in personas `explore`, `review`, `test` and `security` are read-only. `implement` and `docs` may write **only in a git worktree** created from a shadow-checkpoint snapshot of the main tree, within declared `scope.files` globs enforced by the path jail. The main agent reviews and merges via `git apply --3way` after a checkpoint.
3. **Hard limits:** `agents.maxConcurrent=3`, `agents.maxDepth=1` (no recursion), `agents.maxPerTask=6`, `agents.maxPerSession=30`, per-subagent token/cost reservations (default 20% of remaining budget), timeouts, and a cost-approval card above `agents.confirmAboveUsd`.
4. **Results are claims.** The orchestrator computes `filesChanged`, `checks` and `usage` from events. The main agent re-runs checks after merging, and subagent "done" never closes a ledger item.
5. **Fresh-context review.** `/review` can fan out to multiple models and aggregates findings deterministically (clustering + corroboration).
6. **Personas.** Users can define their own in `.rylow/agents/*.md`. Persona tool lists can only narrow the allowed tools, never widen them.
7. **Background agents** are opt-in (`agents.background`). They pause on approvals instead of blocking or auto-approving.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Peer-to-peer agent swarms / chat-between-agents | Unreliable per published experience; uncontrolled cost |
| Parallel writers on the same tree with locking | High conflict risk; implicit-decision divergence |
| Subagents as separate OS processes by default | More isolation but slower and harder to cancel and budget. Reserved for background runs. |
| No subagents (Pi's minimalism) | Loses context isolation for exploration and fresh-context review, which have clear value |

## Consequences

- **Positive.** Bounded cost, no write conflicts by construction, auditable per-agent transcripts, and reviews independent of the author's context.
- **Negative.** Writer parallelism is limited (merges are serialized through the main agent). Worktrees need git and disk space. Latency rises for small tasks if the model over-delegates. The spawn heuristics and system-prompt guidance mitigate this.

## Validation

M4 exit requires MA-1…MA-12, plus a benchmark comparing single-agent vs multi-agent on 10 seeded tasks. It reports completion, conflict rate, merge correctness and token overhead. Defaults are reconsidered if multi-agent shows no completion gain at more than 3× token cost.
