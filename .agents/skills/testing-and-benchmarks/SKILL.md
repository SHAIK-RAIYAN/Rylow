---
name: testing-and-benchmarks
description: Write Rylow tests and benchmarks — vitest unit/integration/security tests, provider contract fixtures, mock/scripted scenario YAML, mock/summarizer, fixture repos, TUI golden frames with @xterm/headless, offline `rylow bench` suites (longctx, edit, recovery, multiagent, security, perf), baselines and flaky-test policy. Use whenever adding tests or changing behavior that needs verification.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Testing and benchmarks (Rylow)

## When to activate
- Every task. Each change ships with tests. Use this skill especially when writing scenarios, fixtures, goldens or benchmark code.

## Read first
1. `vitest.config.ts`, `vitest.setup.ts` and `packages/testkit/` (scripted model clients, fake clock, fixtures)
2. `packages/bench/src/` (offline benchmark suites; run with `npm run bench -- list`)
3. `DECISIONS.md` and `KNOWN_ISSUES.md`

## Workflow
1. Pick the lowest layer that proves the behavior: unit, then contract, then integration, then golden, then e2e.
2. Logic: write the failing test first and use table-driven cases (`it.each`) in `*.cases.ts`.
3. Agent behavior: write a `mock/scripted` scenario YAML in `packages/testkit/scenarios/`, with `expect` blocks on the requests Rylow sends and `assertFinal` on files, ledger and events. Use `faults` for error paths.
4. Providers: write contract fixtures (handwritten from docs, with a `meta.docs` URL) for every required case.
5. TUI: golden frames at 80×24, 120×40 and 40×20 in 4 color modes plus ASCII. Update them with `-u` only on purpose, and say so in the PR.
6. Security: add `SEC-<area>-<n>` cases and map them to the matching entry in `packages/sandbox/src/threat-matrix.ts`.
7. Benchmarks: run the affected suite on `main` and on your branch with the same seed. Attach `--compare`. Never cherry-pick runs.
8. Run `npm run lint && npm run typecheck && npm test` and paste the summary lines.

## Constraints
- Offline and deterministic: fake clock, seeded ids/RNG, no real network (the global guard throws), no reliance on `$TERM` or locale unless the test sets them.
- Paid model runs only with `--allow-paid` **and** owner authorization. Never in CI.
- Quarantine a flaky test within 24 h (`*.quarantine.test.ts` + a `KNOWN_ISSUES.md` entry). Fix or delete it within 14 days.
- Never report a test as passing unless you ran it in this session.

## Definition of done
- New behavior is covered and coverage targets for the package hold. CI is green on all 9 matrix cells plus Bun.
