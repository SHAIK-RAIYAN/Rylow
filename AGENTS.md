# AGENTS.md — Rylow engineering rules

Rylow is a TypeScript (Node >= 22.19) monorepo for the terminal AI coding agent. Published package: `@rylow-ai/cli` (command `rylow`). Internal packages `@rylow/*` are private and bundled into the CLI by tsdown.

The design blueprint is private (it is not in this repository), so do not look for `docs/blueprint/`. The sources of truth are, in this order: the code and its tests, `DECISIONS.md`, `KNOWN_ISSUES.md`, `IMPLEMENTATION_STATUS.md`, and the user guides in `guide/`.

## Always
- Read the current repair plan (`fix-plan/00_START_HERE.md`, kept outside the repo by the owner), `DECISIONS.md`, and the code plus tests of the subsystem you touch before editing.
- Inspect the repo before changing it. Do not restructure or delete files the task does not require, and do not rewrite working modules without evidence they need replacing.
- One task per commit, one phase at a time; keep `rylow` working after every commit. Do not start the next phase before the current phase's acceptance criteria pass.
- Tests first where practical. Every bug fix ships a regression test. Tests are offline (scripted/mock model clients, fixtures, fake clock, temp dirs).
- Update `IMPLEMENTATION_STATUS.md`, `DECISIONS.md` (append only) and `KNOWN_ISSUES.md` as you work.
- Report the exact commands you ran and their real output. Never claim a test passed that you did not run. Distinguish unit-test success from real terminal behavior, and never claim a platform works unless you ran it there.
- Never swallow an exception or a failed operation silently; surface it with a clear, actionable message. Keep terminal rendering and keyboard input deterministic.
- Conventional Commits that include the task ID, for example `fix(tui): stop markdown parser infinite loop (P00-T01)`.
- No new runtime dependency without a `DECISIONS.md` entry (name, version, license, size, why). Keep `npm run check:deps` green.
- If a requirement conflicts with the current architecture, explain the conflict and propose a solution before implementing it.

## Never
- Call paid model/search APIs without the owner's explicit credentials and written authorization in the current session.
- Add telemetry, cloud services, or paid products.
- Weaken the policy engine, path jail, command classifier, approvals, redaction, or untrusted-content wrapping.
- Delete or weaken a failing test to make it pass; fix the code.
- Write a fake implementation to make a test pass. If something cannot be built, fail loudly and record it in `KNOWN_ISSUES.md`.
- Put secrets in prompts, events, logs, fixtures, or commits.
- Implement provider subscription/OAuth login unless it is officially permitted (Claude.ai subscription login is forbidden).
- Copy code, prompts, or assets from other agent projects; write original code.
- Push, tag or publish a release without the owner's explicit go-ahead in the current session.

## When blocked
Stop. Write the blocker in `KNOWN_ISSUES.md` (what, evidence, options) and report. Do not invent API behavior.

## Commands
`npm ci` · `npm run build` · `npm test` · `npm run lint` · `npm run typecheck` · `npm run check:deps` · `npm run test:golden` · `npm run bench -- ci`

## Skills
Task-specific playbooks live in `.agents/skills/<name>/SKILL.md` (Agent Skills format). Load the relevant skill before starting a task in its area.
