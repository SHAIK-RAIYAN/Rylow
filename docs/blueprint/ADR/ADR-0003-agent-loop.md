# ADR-0003: Agent loop design

- **Status:** Accepted (2026-11-15), pending validation by benchmarks in M2
- **Deciders:** Rylow owner (with blueprint author)
- **Related:** [agent/AGENT_LOOP.md](../agent/AGENT_LOOP.md), [agent/TOOLS.md](../agent/TOOLS.md), [agent/VERIFICATION_AND_RECOVERY.md](../agent/VERIFICATION_AND_RECOVERY.md), ADR-0005 (context), ADR-0006 (multi-agent)

## Context
Rylow competes on reliability and verified task completion, not model count. Research (checked 2026-11-15) shows:
- Agents fail by one-shotting and by premature "done". Explicit persisted state and incremental progress fix this (https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents).
- A single-threaded linear agent with a shared trace is the reliable default, and parallel writers fail (https://cognition.ai/blog/dont-build-multi-agents , https://cognition.com/blog/multi-agents-working).
- Small non-overlapping tools plus just-in-time retrieval beat preloading (https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).
- Pi ships no permission system and leaves isolation to containers (https://github.com/earendil-works/pi, verified 3-0). Codex separates sandbox modes from approval policy (learn.chatgpt.com docs, ⚡ fast-changing).

## Decision
1. **A single-writer, phase-structured loop.** The phases are Prepare → Plan gate → Build context → Stream → Validate/authorize → Execute → Record/guard → Verify → Finalize. Each phase is its own function with typed transitions. There is no monolithic loop body.
2. **Policy enforced in code.** Risk (R0–R3) is computed by tools and the classifier. Approval modes are user-controlled, and the model cannot change mode or settings.
3. **Parallel R0, sequential barriers.** Consecutive read-only calls run concurrently. Any write or exec call is a barrier, and results are returned in model order with exactly one result per call id.
4. **Verify-before-done.** When files changed, the configured checks must pass after the last edit, or the run ends `blocked_checks`. The final report's evidence block is generated from the ledger, not written by the model.
5. **A deterministic ledger** projected from events carries files, commands, checks and checkpoints across compactions and resumes.
6. **Doom-loop and budget guards** stop runaway repetition and spend.
7. **Headless parity.** The same loop powers the TUI, `rylow run --json` and ACP, with stable exit codes.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Minimal loop with permissions as extensions (Pi-style) | Doesn't meet the execution-safety requirement, and the safety posture would depend on which extensions are installed |
| Graph/state-machine framework (e.g. LangGraph-style) as a dependency | Adds a dependency and its abstractions for a loop of about 500 lines. Harder for the implementing model to reason about |
| Multi-agent by default (planner + coder + tester agents) | About 15× token cost (Anthropic). Cognition reports parallel writers fail. Coding has fewer parallelizable subtasks |
| Trusting the model's completion claim and making verification optional | Contradicts principle 1; the main failure mode in the research |
| Separate "agent mode" and "chat mode" loops | One loop with plan mode and approval modes covers both, so there is less code to keep consistent |

## Consequences
- **Positive:** predictable behaviour, auditable runs, reproducible offline tests via `mock/scripted`, and one code path for every surface.
- **Negative:**
  - Verification adds latency and cost per run. This is mitigated by scoped tests and running the cheapest checks first.
  - Repositories without checks get weaker guarantees, and the report says so.
- **Risks:**
  - Check auto-detection may propose wrong commands, so confirmation is required.
  - Doom-loop thresholds may need tuning for small local models.

## Validation
Acceptance tests AL-1…AL-11 (AGENT_LOOP §13), VR-1…VR-10, and benchmark suites B-verify and B-long (quality/BENCHMARKS.md) must pass before M2 exit.
