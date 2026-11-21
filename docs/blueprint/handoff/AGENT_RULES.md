# Always-on Agent Rules

**Purpose:** A short rules file that must be loaded into **every** implementation session.
**Where to put it:**
1. **`AGENTS.md` at the implementation repo root.** This is the cross-tool convention, and its contents are given verbatim in §B below.
2. **Antigravity's native rules location.** This is **UNVERIFIED** as of 2026-11-15. Check Antigravity's documentation for how it loads workspace rules, for example a rules directory or a settings entry. Then place a copy of §B there, or a one-line rule that says "Always follow AGENTS.md at the repo root". Record what you did in `DECISIONS.md`.

---

## A. Rationale (do not copy into AGENTS.md)
The rules must stay short so the agent obeys them reliably. Long-form guidance belongs in [GEMINI_IMPLEMENTATION_PROMPT.md](GEMINI_IMPLEMENTATION_PROMPT.md) and in the skills (see [REQUIRED_SKILLS.md](REQUIRED_SKILLS.md)).

## B. `AGENTS.md` (copy verbatim)

```markdown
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
```
