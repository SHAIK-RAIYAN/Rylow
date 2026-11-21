# ADR-0002: Terminal UI rendering approach

- **Status:** Accepted, with a decision gate (spike S1 in M0)
- **Date:** 2026-11-15
- **Deciders:** Rylow architecture (blueprint)
- **Related:** [TECH_STACK_DECISION.md](../TECH_STACK_DECISION.md) §2–3, [tui/TUI_ARCHITECTURE.md](../tui/TUI_ARCHITECTURE.md), [tui/DESIGN_SYSTEM_AND_THEMES.md](../tui/DESIGN_SYSTEM_AND_THEMES.md), [tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md](../tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md)

## Context

Rylow must look polished and stay fast during long streaming sessions. It must run via `npx -y @rylow/cli` on Node 22/24/26 across Windows Terminal, conhost, macOS and Linux terminals, tmux and SSH, with extensive theming. Evidence (checked 2026-11-15):

- pi-tui (MIT, pure TS, Node ≥22.19): differential line rendering and DEC 2026 synchronized output (verified). Inline rendering keeps scrollback.
- Ink 8 (MIT, Node ≥22, React ≥19.3): improved opt-in incremental rendering (extracted). Ink 7 moved to the alternate screen (extracted).
- OpenTUI 0.9.0 (MIT): Zig native core, 8 native optionalDependencies, `engines.node >=26.4.0` (verified via npm). Proven at scale in OpenCode. Reported terminal-compatibility gaps (secondary source).
- Alternate-screen agent TUIs break native selection, scroll and search. A major CLI rolled one back (secondary source).

## Decision

1. Rylow defines its **own `Renderer` interface and component model** in `@rylow/tui`. Components are pure `render(width, theme) → Line[]` functions using **semantic theme tokens**. Only the renderer emits escape sequences.
2. The default implementation is an **adapter over `@earendil-works/pi-tui`**. **Ink 8** is the alternate adapter. **Spike S1** (M0) picks the winner using fixed thresholds: first frame ≤ 300 ms, p95 frame ≤ 16 ms, ≤ 200 B per streamed token, no visible flicker in the Tier-1 terminal matrix, scrollback preserved, survives resize storms, grapheme alignment holds. If both pass, pi-tui wins. If neither passes, Rylow builds its own differential renderer using the same principles.
3. **Inline main-screen rendering** with a committed/live split is the default. Fullscreen (alternate screen) is opt-in (`ui.screen`), and overlays may use the alternate screen temporarily.
4. **Capability detection, never assumption:** batched probes terminated by DA1 with timeouts, plus env heuristics. Kitty keyboard is pushed/popped per screen. Bracketed paste is on.
5. Theme customization paints **Rylow's own cells**. Changing the terminal's actual background (OSC 11 set) is **opt-in, probe-gated, and restored with OSC 111** on every exit path.
6. A **PlainRenderer** serves pipes, CI, dumb terminals and screen readers.

## Consequences

- **Positive:** no native dependencies in the install path; scrollback-friendly UX; the renderer is swappable later (e.g. OpenTUI once it supports Node LTS); components and themes are testable with `@xterm/headless` golden frames.
- **Negative:** Rylow owns more UI code than an all-in framework would require. Without React, complex overlays need careful state management (mitigated by the pure reducer). pi-tui's API may constrain the committed/live split (S1 checks this).
- **Risks:** Unicode width disagreements across terminals (mitigated with absolute column repositioning after complex graphemes), and terminal-mode leakage on crashes (mitigated with idempotent synchronous teardown).

## Alternatives rejected

- **OpenTUI now:** Node ≥26.4.0 floor plus native binaries make `npx` fragile on Node 22/24 LTS. Revisit at OpenTUI 1.0.
- **Rust/Ratatui:** excellent rendering, but it conflicts with the TS-only stack and the official TS MCP/ACP SDKs, and is harder for the designated implementer (see TECH_STACK_DECISION §2).
- **Fullscreen by default:** breaks native selection/search; user backlash precedent.

## Validation

S1 results recorded in `packages/bench/tui-s1/RESULTS.md` and the terminal matrix (`packages/bench/terminal-matrix.md`) at M0 exit. Re-run at M6.
