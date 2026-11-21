# Implementation Status — Rylow

**Current Milestone:** M0 — Foundations & Spikes  
**Active Task:** M0-T15 — M0 exit review  
**Last Verified Test Run:** 2026-11-21 (`npm run lint; npm run check:deps; npm run typecheck; npm test` — 158/158 passed across 27 test files, 0 lint errors, 0 type errors)  
**Next Task:** M0-T15 — M0 exit review (`IMPLEMENTATION_STATUS.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`)  

---

## Task Table — Milestone M0

| Task ID | Title | Size | Status | Dependents | Notes |
|---|---|---|---|---|---|
| M0-T01 | Monorepo skeleton | M | done | None | Workspaces, tsconfig references, Biome, Vitest, 10 packages & network guard verified |
| M0-T02 | CI workflow | S | done | M0-T01 | GitHub Actions 9-cell matrix (Ubuntu, macOS, Windows x Node 22, 24, 26) + Bun |
| M0-T03 | Dependency-direction check | S | done | M0-T01 | Layering check script (scripts/check-deps.mjs) & tests |
| M0-T04 | Protocol: IDs, errors, content blocks | M | done | M0-T01 | @rylow/protocol base types (ids, errors, messages) with 100% test coverage |
| M0-T05 | Protocol: Event envelope + event types | M | done | M0-T04 | All CANONICAL_SPEC §8 event schemas, union, and JSON schema export for NDJSON |
| M0-T06 | Protocol: Tool contract + risk levels | S | done | M0-T04 | ToolContract<I, O>, risk R0-R3, approval modes, canonical tools list |
| M0-T07 | Protocol: Settings schema skeleton | M | done | M0-T04 | Settings zod schema, defaults, v0->v1 migrations, scripts/gen-schema.mjs |
| M0-T08 | Testkit: Clock, IDs, fixture builder | M | done | M0-T04 | Synthetic test harness & ts-small fixture repo |
| M0-T09 | AI: ModelClient & mock/scripted | M | done | M0-T05, M0-T08 | Scenario playback mock & fault injection |
| M0-T10 | CLI stub + --version + doctor | M | done | M0-T01 | Terminal caps probe & diagnostics |
| M0-T11 | Spike S2: Pack & install smoke | M | done | M0-T10 | tsdown standalone bundle & tarball smoke test |
| M0-T12 | Spike S1: TUI renderer comparison | L | done | M0-T10 | PiTuiRenderer selected (<15ms first frame, DEC 2026 sync output); Ink deleted |
| M0-T13 | Spike S3: Sandbox runtime | M | done | M0-T01 | Seatbelt (macOS), Bwrap (Linux), None (Windows passthrough) |
| M0-T14 | Spikes S4 + S5: SQLite FTS5 & tree-sitter | M | done | M0-T01 | node:sqlite FTS5 verified, tree-sitter WASM init ~7.3ms & repo-map PageRank |
| M0-T14b | Reference & fact re-check | S | done | None | Fast-changing facts and primary sources re-verified in docs/REFERENCE_CHECK.md |
| M0-T15 | M0 exit review | S | in_progress | All M0 | Milestone verification |

---

## Milestone Checklist — M0

- [x] M0-T01: Monorepo skeleton
- [x] M0-T02: CI workflow
- [x] M0-T03: Dependency-direction check
- [x] M0-T04: Protocol: IDs, errors, content blocks
- [x] M0-T05: Protocol: Event envelope + all event types
- [x] M0-T06: Protocol: Tool contract + risk levels
- [x] M0-T07: Protocol: Settings schema skeleton
- [x] M0-T08: Testkit: Clock, IDs, fixture builder
- [x] M0-T09: AI: ModelClient + mock/scripted
- [x] M0-T10: CLI stub + --version + doctor
- [x] M0-T11: Spike S2: Pack + install smoke
- [x] M0-T12: Spike S1: TUI renderer comparison
- [x] M0-T13: Spike S3: Sandbox runtime
- [x] M0-T14: Spikes S4 + S5: SQLite FTS5, tree-sitter
- [x] M0-T14b: Reference & fact re-check
- [ ] M0-T15: M0 exit review
