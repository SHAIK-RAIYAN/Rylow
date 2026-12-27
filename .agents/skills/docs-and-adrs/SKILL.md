---
name: docs-and-adrs
description: Maintain Rylow's living documentation — IMPLEMENTATION_STATUS.md, DECISIONS.md, KNOWN_ISSUES.md, decision-log updates when a decision changes, user guides in `guide/` (install, commands, settings, themes, troubleshooting), and end-of-session reports. Use at the start and end of every session and whenever a decision or deviation occurs.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Docs and ADRs (Rylow)

## When to activate
- At the start and end of every session.
- Whenever you make a decision the code and docs do not already cover, change an earlier decision, or finish a spike.
- When behavior that users see changes.

## Read first
1. `IMPLEMENTATION_STATUS.md`, `KNOWN_ISSUES.md` and `DECISIONS.md` (the existing decision log, append only)
2. `guide/` (the user guides) and `README.md`
3. `AGENTS.md` (the rules this repo follows)

## Workflow
1. **Session start:** read `IMPLEMENTATION_STATUS.md` and `KNOWN_ISSUES.md`. Confirm the next task.
2. **During work:** append a `DECISIONS.md` entry for each non-trivial choice.
   ```markdown
   ## DEC-0106: 2026-12-03 — Use pi-tui adapter (spike S1)
   - **Context:** … **Decision:** … **Alternatives:** … **Evidence:** … **Consequences:** …
   ```
3. **Changing an earlier decision:** don't silently diverge. Add a new entry that says it supersedes the old one, update the affected guide in the **same commit**, and note it in `KNOWN_ISSUES.md` if it is temporary.
4. **History:** never rewrite `DECISIONS.md`. Append a superseding entry instead.
5. **User docs** (`guide/`) must stay true. The slash-command, CLI-command and settings tables are generated (`npm run gen:guide`); a test fails when they drift. Hand-written text must say whether a behavior was tested with fakes, verified on Windows only, or not verified.
6. **Session end:** update `IMPLEMENTATION_STATUS.md` (area statuses, last verified test run with date and summary) and produce the session report.

## Constraints
- Report facts only: exact commands, real outputs. Mark anything unverified as **UNVERIFIED**.
- Keep fast-changing facts dated: model ids, prices, quotas, auth policies, versions.
- Never copy text from other projects' docs or prompts. Write original prose and link to sources.

## Definition of done
- The status files reflect reality. The docs that changed are linked in the PR. The session report has been delivered.
