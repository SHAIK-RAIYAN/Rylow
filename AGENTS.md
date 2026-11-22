# AGENTS.md — Rylow implementation rules

Rylow is a TypeScript (Node >= 22.19) monorepo for the terminal AI coding agent `@rylow/cli` (command `rylow`).
The design blueprint lives in docs/blueprint/. docs/blueprint/CANONICAL_SPEC.md defines all names and is normative.

## Always
- Read docs/blueprint/CANONICAL_SPEC.md and the docs for the subsystem you touch before editing code.
- Inspect the repo before changing it; never restructure or delete files the task does not require.
- One task (from docs/blueprint/implementation/TASK_BREAKDOWN.md) per PR; max ~600 changed lines; keep `rylow` working.
- Tests first where practical; every change ships with tests; tests are offline (mock/scripted, fixtures, fake clock).
- Update IMPLEMENTATION_STATUS.md, DECISIONS.md, KNOWN_ISSUES.md as you work.
- Report exact commands run and real test output. Never claim unrun tests passed.
- Conventional Commits with task ID, e.g. `feat(core): ledger projections (M2-T01)`.

## Never
- Call paid model/search APIs without the owner's explicit credentials + written authorization in the current session.
- Add runtime dependencies not in TECH_STACK_DECISION.md without a DECISIONS.md entry (license, size, maintenance, why).
- Add telemetry, cloud services, or paid products.
- Weaken policy engine, path jail, command classifier, approvals, redaction, or untrusted-content wrapping.
- Put secrets in prompts, events, logs, fixtures, or commits.
- Implement provider subscription/OAuth login unless providers/AUTH_AND_CREDENTIALS.md marks it officially permitted
  (Claude.ai subscription login is forbidden).
- Copy code, prompts, or assets from other agent projects; write original code.
- Implement multiple milestones or many tasks in one change.

## When blocked
Stop. Write the blocker in KNOWN_ISSUES.md (what, evidence, options) and report. Do not invent API behavior.

## Commands
npm ci · npm run build · npm test · npm run lint · npm run typecheck · npm run test:golden · npm run bench -- ci

## Skills
Task-specific playbooks live in .agents/skills/<name>/SKILL.md (Agent Skills format). Load the relevant skill
before starting a task in its area.


# Rylow Engineering Rules — Mandatory

1. Do not implement multiple phases simultaneously.
2. Do not add new product features unless required by the approved UX specification.
3. Inspect existing code before creating new abstractions.
4. Do not rewrite working modules without evidence that they need replacement.
5. Do not introduce a new dependency without explaining why it is necessary.
6. Do not create fake implementations just to make tests pass.
7. Do not weaken or delete tests to hide defects.
8. Do not claim cross-platform support without testing the actual platforms.
9. Every bug fix must include a regression test where practical.
10. Keep terminal rendering and keyboard input behavior deterministic.
11. Never silently swallow exceptions or failed operations.
12. Keep user-facing output concise and actionable.
13. Use small, meaningful Git commits.
14. Update `IMPLEMENTATION_STATUS.md` and `KNOWN_ISSUES.md` as work progresses.
15. Preserve existing security controls, sandbox boundaries and credential protection.
16. Do not modify blueprint or context documentation unless the task explicitly requires it.
17. Do not proceed to the next phase until the current phase's acceptance criteria pass.
18. If a requirement conflicts with the current architecture, explain the conflict and propose a solution before implementing it.
19. Distinguish unit-test success from actual terminal behavior.
20. Never report something as completed unless it has been verified.