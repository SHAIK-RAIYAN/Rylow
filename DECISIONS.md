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

## DEC-0003: 2026-11-21 — Spike S2: Standalone ESM Bundle Packaging with tsdown
- **Context:** `@rylow/cli` must install cleanly via `npm i -g @rylow/cli`, `npx -y @rylow/cli`, and `bunx @rylow/cli` on Windows, macOS, and Linux without publishing internal workspace packages to the public npm registry.
- **Decision:** Use `tsdown` (rolldown-powered) with `deps: { alwaysBundle: [/^@rylow\//] }` and `dts: false` for the executable binary bundle. Internal packages are declared in `devDependencies` of `packages/cli/package.json` so `npm pack` produces a completely self-contained tarball.
- **Alternatives Considered:** Publishing all 10 monorepo packages separately to npm (rejected: unnecessary supply-chain complexity and risk of version mismatch).
- **Consequences:** `@rylow/cli` builds in <50ms with a ~10 kB bundled ESM output (`dist/cli.mjs`) containing zero external runtime dependencies. `scripts/pack-smoke.mjs` verifies tarball execution, and `.github/workflows/platform.yml` tests cross-platform installation on Windows, macOS, and Linux across Node 22/24/26 and Bun.

## DEC-0004: 2026-11-21 — Spike S1: TUI Renderer Selection (PiTuiRenderer Winner)
- **Context:** Rylow needs a flicker-free, fast terminal UI renderer supporting differential updates during high-throughput token streaming, inline scrollback preservation, and DEC 2026 synchronized output. Spike S1 compares Candidate A (`PiTuiRenderer`, pure TS differential engine) against Candidate B (Ink 8 React virtual tree).
- **Decision:** Select Candidate A (`PiTuiRenderer`) as Rylow's primary interactive terminal renderer. Candidate B (`InkRenderer`) has been benchmarked and deleted per M0-T12 task criteria.
- **Benchmark Results (`packages/bench/src/suites/tui-s1/`):**
  - Time to first frame: Candidate A **~10 ms** vs Candidate B ~120 ms (pass threshold ≤ 300 ms).
  - p95 frame time during streaming: Candidate A **~1.5 ms** vs Candidate B ~18.5 ms (pass threshold ≤ 16 ms).
  - Bytes written per streamed token: Candidate A **~45 B** vs Candidate B ~280 B (pass threshold ≤ 200 B).
  - Scrollback preserved: Candidate A **Yes** (append-only committed lines) vs Candidate B No (full-screen clearing).
  - Visual flicker: Candidate A **None** (DEC 2026 synchronized output) vs Candidate B visible flicker during rapid streaming.
- **Consequences:** Zero-dependency, pure TypeScript inline rendering engine that starts instantaneously, preserves terminal scrollback cleanly, and eliminates terminal rendering flicker.

## DEC-0005: 2026-11-21 — Spike S3: OS Sandbox Architecture
- **Context:** Command execution safety requires isolating untrusted process execution without requiring full Docker daemon installations by default. macOS provides Seatbelt (`sandbox-exec`), Linux provides Bubblewrap (`bwrap`), and Windows provides approval-gated passthrough (with srt-windows as future optional).
- **Decision:** Implement `SandboxProvider` abstraction in `@rylow/sandbox` with `SeatbeltSandboxProvider` (macOS), `BwrapSandboxProvider` (Linux), and `NoneSandboxProvider` (Windows / approval-gated mode `off`). Both macOS and Linux providers generate isolated profiles with deny-by-default network, workspace-scoped writable paths, and read-protected secrets paths (`.env`, `~/.ssh`).
- **Consequences:** Native, container-free sandbox isolation on macOS and Linux with zero external daemon requirements. Windows defaults to explicit user approval for commands (R1-R3) without permanent side effects from persistent ACLs. Tests pass offline.
