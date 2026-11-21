---
name: docs-and-adrs
description: Maintain Rylow's living documentation — IMPLEMENTATION_STATUS.md, DECISIONS.md, KNOWN_ISSUES.md, ADR updates in docs/blueprint/ADR when a decision changes, user docs (install, commands, settings, themes, troubleshooting), and end-of-session reports. Use at the start and end of every session and whenever a decision or deviation occurs.
license: Apache-2.0
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Docs and ADRs (Rylow)

## When to activate
- At the start and end of every session.
- Whenever you make a decision the blueprint doesn't cover, deviate from the blueprint, or finish a spike.
- When behavior that users see changes.

## Read first
1. `docs/blueprint/README.md` (document map)
2. `docs/blueprint/ADR/` (existing decisions)
3. `docs/blueprint/handoff/GEMINI_IMPLEMENTATION_PROMPT.md` §B3 and §B11

## Workflow
1. **Session start:** read `IMPLEMENTATION_STATUS.md` and `KNOWN_ISSUES.md`. Confirm the next task.
2. **During work:** append a `DECISIONS.md` entry for each non-trivial choice.
   ```markdown
   ## 2026-12-03 — Use pi-tui adapter (spike S1)
   Context: … Decision: … Alternatives: … Evidence: bench-results/… Consequences: … Blueprint impact: ADR-0002 updated
   ```
3. **Deviation from the blueprint:** don't silently diverge. Add the entry, then update the affected blueprint doc or ADR in the **same PR** (mark the change with the date), and note it in `KNOWN_ISSUES.md` if it is temporary.
4. **ADR changes:** never rewrite history. Set the old ADR's status to `Superseded by ADR-00xx` and add a new ADR.
5. **User docs** (`docs/user/`) must stay true. Every command and setting in CANONICAL_SPEC that is implemented has a user doc entry, and examples are runnable.
6. **Session end:** update `IMPLEMENTATION_STATUS.md` (task statuses, last verified test run with date and summary, next task) and produce the session report in the required format.

## Constraints
- Report facts only: exact commands, real outputs. Mark anything unverified as **UNVERIFIED**.
- Keep fast-changing facts dated: model ids, prices, quotas, auth policies, versions.
- Never copy text from other projects' docs or prompts. Write original prose and link to sources.

## Definition of done
- The status files reflect reality. The docs that changed are linked in the PR. The session report has been delivered.
