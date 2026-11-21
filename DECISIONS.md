# Decisions Log — Rylow

ADR-lite log of architectural and technical decisions made during implementation.

---

## DEC-0001: 2026-11-21 — Use `vitest.config.ts` with `test.projects` instead of `vitest.workspace.ts`
- **Context:** `REPOSITORY_STRUCTURE.md` mentions `vitest.workspace.ts`, but R14 in `RYLOW_PROMPT_V2.md` specifies `vitest.config.ts` with `test.projects`.
- **Decision:** Use `vitest.config.ts` at the root referencing package projects.
- **Alternatives Considered:** `vitest.workspace.ts` (deprecated in modern Vitest).
- **Consequences:** Clean multi-project support in Vitest 5.1+.

## DEC-0002: 2026-11-21 — Monorepo Workspaces & Package Stubs Setup
- **Context:** M0-T01 requires bootstrapping the 10 packages defined in `CANONICAL_SPEC.md §2`.
- **Decision:** Set up npm workspaces (`packages/*`) with TypeScript composite project references, Biome 2.6 for formatting and linting, and strict ESM.
- **Alternatives Considered:** pnpm / Turborepo (rejected to avoid external package manager requirements; standard npm workspaces used).
- **Consequences:** Zero-overhead installation with native Node.js 22/24 npm.
