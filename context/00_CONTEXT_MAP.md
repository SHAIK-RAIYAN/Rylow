# Context Map & Engineering Index — Rylow

This directory (`context/`) maintains persistent, structured context synthesized from the Rylow blueprint (`rylow-blueprint/`), canonical specifications, architecture decisions, and implementation rules. It serves as the primary context harness for all subsequent implementation tasks and subagents.

---

## 1. Directory Contents

| File | Purpose | Key Blueprint References |
|---|---|---|
| [01_CANONICAL_SPEC_SUMMARY.md](file:///f:/VS%20CODE/Codes/Projects/Rylow/context/01_CANONICAL_SPEC_SUMMARY.md) | Single source of truth for names, packages, paths, tools, events, settings, commands, and exit codes. | `CANONICAL_SPEC.md`, `product/COMMANDS.md`, `product/SETTINGS.md` |
| [02_ARCHITECTURE_AND_SUBSYSTEMS.md](file:///f:/VS%20CODE/Codes/Projects/Rylow/context/02_ARCHITECTURE_AND_SUBSYSTEMS.md) | Architectural subsystems: process model, agent loop, provider codecs, context engine, subagents, TUI. | `ARCHITECTURE.md`, `ADR/`, `agent/*`, `tui/*`, `providers/*` |
| [03_SECURITY_AND_POLICY.md](file:///f:/VS%20CODE/Codes/Projects/Rylow/context/03_SECURITY_AND_POLICY.md) | Policy engine, risk levels (R0–R3), shell classifier, path jail, redaction, and threat mitigations. | `security/THREAT_MODEL.md`, `security/PERMISSIONS_AND_APPROVALS.md`, `security/SANDBOXING.md` |
| [04_ROADMAP_AND_MILESTONES.md](file:///f:/VS%20CODE/Codes/Projects/Rylow/context/04_ROADMAP_AND_MILESTONES.md) | Milestone sequence (M0–M6), task breakdown, dependencies, and vertical slice definitions. | `implementation/ROADMAP.md`, `implementation/TASK_BREAKDOWN.md` |
| [05_DEV_WORKFLOW_AND_TESTING.md](file:///f:/VS%20CODE/Codes/Projects/Rylow/context/05_DEV_WORKFLOW_AND_TESTING.md) | Test pyramid, `mock/scripted` scenario format, golden-frame tests, offline testing, CI matrix, Windows rules. | `quality/TEST_STRATEGY.md`, `implementation/DEV_WORKFLOW.md`, `AGENT_RULES.md` |

---

## 2. Core Invariants & Standing Rules

1. **Normative Names:** `CANONICAL_SPEC.md` wins over any other document or code. No alternative naming.
2. **Deterministic Ledger Beside Model:** Code maintains touched files, checks, and commands from events. Compaction never discards them.
3. **Policy is Code:** Risk levels R0–R3 are computed by code. Deny-wins evaluation. Untrusted workspaces forced to `plan` mode.
4. **Offline & Zero-Cost Testing:** All unit/integration tests run offline against `mock/scripted` with fake clock and fixtures. No paid API calls without explicit, session-specific written authorization.
5. **Vertical Slices:** One task per PR. Small PRs (≤300 lines for hard tasks, ≤600 for standard). `rylow` remains buildable and working after every task.
6. **Windows First-Class:** Full support for Windows 11 (PowerShell/cmd), paths with spaces, UNC, junctions, and case-insensitivity. Never spawn with `shell: true`.
