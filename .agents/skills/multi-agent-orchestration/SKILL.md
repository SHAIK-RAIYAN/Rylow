---
name: multi-agent-orchestration
description: Implement Rylow's subagent orchestration — delegate/agent_wait/agent_cancel tools, isolated per-agent context, output contracts, budgets, concurrency and depth limits, read-only roles, git-worktree writers with declared file scopes, conflict detection, and main-agent verification/merge. Use for packages/core/src/orchestrator and the multiagent benchmark.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Multi-agent orchestration (Rylow)

## When to activate
- `packages/core/src/orchestrator/**`, the `delegate`, `agent_wait`, `agent_cancel` and `git_worktree` tools, and the `/agents` UI wiring.

## Read first
1. `packages/core/src/orchestrator/` (`orchestrator.ts`, `loop-runner.ts`, `tools.ts`, `scope-lock.ts`, `merge.ts`, `verifier.ts`)
2. `packages/core/src/review/` (the `/review` engine) and `packages/ai/src/routing/`
3. `packages/bench/src/` (the `multiagent` suite) and `DECISIONS.md`

## Evidence that shapes the design (checked 2026-11-15)
- Multi-agent runs cost far more tokens: Anthropic reports about 15× the tokens of chat for its research system (https://www.anthropic.com/engineering/multi-agent-research-system). Coding has fewer truly parallel subtasks than research.
- Cognition advises single-threaded writers and shared context. Parallel writers make conflicting implicit decisions. Read-only subagents behave like tool calls and work well (https://cognition.ai/blog/dont-build-multi-agents).

## Workflow
1. Subagents are `AgentRunner` instances in-process, each with its **own** context built from: the task brief, declared inputs, relevant files and the repo-map slice. They do not get the main transcript.
2. Default roles: `explore` (read-only), `review` (read-only, fresh context, no prior main-agent reasoning), `test` (R0 + `run_check`), and `implement` (R1 only inside its own worktree with a declared `files` glob scope).
3. Enforce the limits in code: `agents.maxConcurrent` (3), `agents.maxDepth` (1: subagents cannot delegate), `agents.maxPerTask` (6), a per-agent token, cost and time budget, and a cancel when a budget is exceeded.
4. Validate the output contract with zod: `{status, summary (≤ ~1.5k tokens), findings[{claim, evidence:[path:line|event id]}], filesChanged, diffRef, checks, risks, openQuestions}`. Reject and retry once if the result is invalid.
5. Merge (main agent only):
   1. Apply the worktree diff to the main tree via `apply_patch` (checkpointed).
   2. Detect overlapping hunks across writers, which means a conflict that must be resolved sequentially.
   3. Re-run checks.
   4. Review the diff.
   Never accept `status: "done"` without this verification.
6. Emit `agent.*` events and show them in `/agents`. Write the subagent transcript to its own `events.jsonl` under the session directory.

## Constraints
- No recursive delegation by default. No unlimited spawning. A subagent inherits the approval mode but never a broader one.
- Subagents get the same policy engine and path jail. A worktree writer's jail root is its worktree, plus read-only access to the main root.
- Don't spawn for trivial tasks. The router should prefer a single agent unless the benchmarks show a gain for that task class.

## Definition of done
- Integration scenario 11 passes. The `multiagent` (mock) suite has unverified-done = 0, conflict detection works, and budgets are enforced.
