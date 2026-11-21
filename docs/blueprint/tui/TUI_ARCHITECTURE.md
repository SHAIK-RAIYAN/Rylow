# TUI Architecture

**Purpose and scope.** This document defines how `@rylow/tui` turns the `@rylow/protocol` event stream into a fast, flicker-free, inline terminal UI, and how the renderer sits behind an interface so spike **S1** (pi-tui vs Ink 8) can be decided without rewriting components. It covers:
- the renderer contract and component model
- layout regions and overlays
- the event → view-model reducer
- frame scheduling
- input handling
- resize and narrow layouts
- headless and plain modes

Themes are covered in [DESIGN_SYSTEM_AND_THEMES.md](DESIGN_SYSTEM_AND_THEMES.md). Capability detection and accessibility are in [TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md](TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md).

**Dependency rule (CANONICAL_SPEC §2):** `@rylow/tui` depends only on `@rylow/protocol`. It never imports `@rylow/core`. The CLI wires a `core` session's event stream into a `tui` `App`.

---

## 1. Facts and references

| Fact | Source (checked 2026-11-15) | Volatility |
|---|---|---|
| pi-tui does differential rendering: it rewrites only the first-to-last changed line range using relative cursor moves and per-line erase (CSI 2K), and falls back to a full redraw on width change or when a change lands above the viewport | https://cdn.jsdelivr.net/npm/@earendil-works/pi-tui@0.80.2/README.md, `dist/tui.js` (verified 3-0) | Medium |
| pi-tui wraps every update in DEC mode 2026 synchronized output (`CSI ?2026h` … `CSI ?2026l`) | same (verified 3-0) | Low |
| pi-tui renders inline in the main screen, keeps scrollback, supports kitty keyboard and bracketed paste (pastes over 10 lines become a placeholder marker), uses a `Component.render()` model, and needs no native deps | same README (extracted, not adversarially verified) | Medium |
| `@earendil-works/pi-tui@1.5.2`, MIT, `engines.node >=22.19.0`, deps: marked, marked-cjk-friendly, get-east-asian-width | npm registry, `npm view` 2026-11-15 | **Fast** |
| Ink 8.0.0, MIT, `engines.node >=22`, peer `react >=19.3.0` | npm registry 2026-11-15 | **Fast** |
| Ink v8 improves its opt-in `incrementalRendering`, which skips unchanged line prefixes. Ink v7 renders into the alternate screen, queries kitty support in auto mode, and adds `usePaste` (bracketed paste) | https://github.com/vadimdemedes/ink/releases (extracted, not adversarially verified) | **Fast** |
| Alternate-screen TUIs break native selection, scrolling and search. Gemini CLI rolled back its alt-mode TUI. Primary-buffer incremental rendering is recommended for coding agents | https://steipete.me/posts/2025/signature-flicker (secondary/blog) | Medium |
| Kitty keyboard protocol: detect with `CSI ? u` + DA1; push `CSI > 1 u`, pop `CSI < u`; separate stacks for main and alternate screens; pop on every exit path | https://sw.kovidgoyal.net/kitty/keyboard-protocol/ (verified 3-0) | Low |

---

## 2. Renderer contract (the S1 seam)

Components never write escape sequences directly. They produce **lines of styled cells**, and the renderer adapter diffs and writes them.

```ts
// @rylow/tui/src/renderer.ts
export interface StyledSpan { text: string; style?: StyleRef }      // StyleRef = semantic token name, e.g. "tool.running"
export type Line = StyledSpan[];

export interface Frame {
  /** Lines that become permanent scrollback (append-only, never redrawn). */
  committed: Line[];
  /** The "live" region at the bottom: streaming message, active tool cards, composer, statusline. */
  live: Line[];
  cursor?: { row: number; col: number } | null;   // row relative to live region
}

export interface RendererCaps {
  synchronizedOutput: boolean;   // DEC 2026
  kittyKeyboard: boolean;
  bracketedPaste: boolean;
  hyperlinks: boolean;           // OSC 8
  colorDepth: 0 | 4 | 8 | 24;    // none / 16 / 256 / truecolor
  unicode: "full" | "basic" | "ascii";
}

export interface Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  start(opts: { mode: "inline" | "fullscreen" }): Promise<void>;
  render(frame: Frame): void;         // idempotent, cheap if unchanged
  enterOverlay(id: string): void;     // fullscreen overlays may use alt screen (see §5)
  exitOverlay(id: string): void;
  onResize(cb: (size: { cols: number; rows: number }) => void): () => void;
  onInput(cb: (ev: InputEvent) => void): () => void;
  stop(reason: "exit" | "crash" | "suspend"): Promise<void>; // MUST restore terminal modes
}

export type InputEvent =
  | { type: "key"; key: KeyName; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; text?: string; kind: "press" | "repeat" | "release" }
  | { type: "paste"; text: string }
  | { type: "mouse"; x: number; y: number; button: number; action: "down" | "up" | "wheel" }
  | { type: "focus"; focused: boolean };
```

Two adapters are built in M0 for spike S1:

| Adapter | Implementation notes |
|---|---|
| `PiTuiRenderer` | Wraps pi-tui's `TUI`/differential engine. `committed` lines are printed once and become scrollback. `live` lines map to a pi-tui container. Rylow passes resolved ANSI styles computed by its theme engine. |
| `InkRenderer` | Wraps Ink 8 with `incrementalRendering: true`. `committed` uses Ink's `<Static>`, and `live` is a normal tree. **The adapter must force main-screen inline output.** If Ink 8 cannot render inline, the adapter fails criterion "scrollback preserved" in S1 (UNVERIFIED whether Ink 8 still supports a non-alt-screen mode; check in S1). |
| `PlainRenderer` | No cursor movement. Writes `committed` lines only and prints `live` content once it settles. Used for pipes, CI, dumb terminals and screen readers (§9). |

`createRenderer(caps, settings)` selects the adapter: `ui.renderer` = `"auto"` (S1 winner) | `"pi-tui"` | `"ink"` | `"plain"`.

**Commit discipline.** A block (user message, finished assistant message, finished tool card) moves from `live` to `committed` exactly once, at the moment it is final. This is how scrollback stays correct and why the live region stays small. Flicker cost scales with live-region height, not session length.

---

## 3. Component model

Components are plain objects with a pure `render(width, theme) → Line[]`, which is the pi-tui-style model. They hold no I/O, so they are testable without a terminal. For the Ink adapter, a thin wrapper turns each component into a React component that renders the same lines.

```ts
export interface Component<P> {
  id: string;
  render(props: P, ctx: RenderCtx): Line[];   // ctx = { width, theme, caps, density, reducedMotion, now }
  handleInput?(ev: InputEvent, props: P): Action | null; // only the focused component receives input
}
```

Core components:

| Component | Region | Notes |
|---|---|---|
| `UserMessage` | transcript | Renders Markdown-lite and attachments, plus a `@file` mention chip |
| `AssistantMessage` | transcript / live while streaming | Markdown via `marked`; code fences highlighted by `shiki` (lazy-loaded; plain monospace until ready) |
| `ReasoningBlock` | transcript | Collapsed by default (`ui.showReasoning`: `"collapsed" \| "expanded" \| "hidden"`) |
| `ToolCard` | transcript / live | One per tool call; states in §4.2 |
| `DiffView` | inside ToolCard and overlay | Unified diff, word-level highlight, line numbers, `+N −M` header |
| `PlanPanel` | live (collapsible) | Task ledger items from `plan.updated` / `task.updated` |
| `AgentStrip` | live | One line per active subagent: role, status, tokens, elapsed |
| `Composer` | live | Multiline editor (§7) |
| `StatusLine` | live (last row) | Configurable segments ([DESIGN_SYSTEM_AND_THEMES.md §7](DESIGN_SYSTEM_AND_THEMES.md)) |
| `Toast` | live (above composer) | Transient notices such as `budget.warning`, `provider.fallback` |
| Overlays | §5 | Pickers and managers |

---

## 4. Layout regions

### 4.1 Inline default layout (main screen, scrollback preserved)

```text
 (terminal scrollback — committed blocks, never redrawn)
 ┌ you ─────────────────────────────────────────────────────────────┐
 │ add input validation to POST /users and tests                    │
 └──────────────────────────────────────────────────────────────────┘
 ● rylow
   I'll look at the handler and existing tests first.
   ✓ read_many  src/routes/users.ts, test/users.test.ts         0.1s
   ✓ grep       "zod" in src/                         12 matches 0.2s
─────────────────────────── live region ───────────────────────────────
   ◐ edit_file  src/routes/users.ts                   awaiting approval
   ╭─ diff ───────────────────────────────────────────── +14 −2 ─╮
   │ 41   export async function createUser(req, res) {          │
   │ 42 − const body = req.body;                                │
   │ 42 + const body = CreateUserSchema.parse(req.body);        │
   ╰────────────────────────────────────────────────────────────╯
   [y] approve  [a] approve for session  [n] reject  [e] edit  [d] full diff
 ╭──────────────────────────────────────────────────────────────────╮
 │ › _                                                              │
 ╰──────────────────────────────────────────────────────────────────╯
  anthropic/claude-sonnet-5-5 · high │ auto-edit │ ctx 38% ▓▓▓░░░ │ $0.12 │ ⎇ main +2 │ agents 0
```

### 4.2 Tool card states

| State | Glyph (unicode / ascii) | Token | Shows |
|---|---|---|---|
| `queued` | `○` / `[ ]` | `tool.queued` | name + args summary |
| `running` | spinner `◐◓◑◒` / `[~]` (static `[~]` under reduced motion) | `tool.running` | elapsed time; last 3 output lines (`ui.toolOutputPreviewLines`, default 3) |
| `awaiting-approval` | `◆` / `[?]` | `tool.approval` | exact command / diff / paths, risk level `R0–R3`, approval keys |
| `succeeded` | `✓` / `[ok]` | `tool.success` | one-line result summary; expandable |
| `failed` | `✗` / `[x]` | `tool.error` | error code + first line; expandable |
| `cancelled` | `⊘` / `[-]` | `tool.cancelled` | partial output marker |

Cards map 1:1 from events:
- `tool.proposed` → queued
- `tool.approval.requested` → awaiting-approval
- `tool.started` → running
- `tool.completed` → succeeded
- `tool.failed` → failed
- `tool.cancelled` → cancelled

Approval keys: `y` approve once, `a` approve for session, `p` approve always-for-pattern (writes a `permissions.allow` rule, confirmed), `n` reject with an optional reason, `e` edit the command or patch before approving. Approval UI never auto-focuses away from a pending approval, and Enter alone does not approve.

### 4.3 Narrow terminal layout (< 60 cols)

```text
 ● rylow
   ✓ read_many 2 files
   ◆ edit_file users.ts
     +14 −2  [d] diff
   y/a/n/e ?
 › _
 sonnet-5-5│ctx38%│$0.12
```

Rules:
- Below 60 columns, borders collapse to a left gutter, args are truncated with `…` in the middle of paths, and statusline segments drop in priority order (§7 of the design system).
- Below 40 columns, the diff renders as a `+N −M` summary with `[d]` opening a fullscreen pager.
- Below 20 columns or 6 rows, switch to `PlainRenderer`.

### 4.4 Wide layout (≥ 160 cols, optional)

`ui.layout: "auto" | "single" | "split"`. In `split` mode a right sidebar (32–48 cols) shows the plan, agents, and context gauge, and the transcript stays left. Split is only available in fullscreen mode, because inline mode cannot own columns in scrollback.

---

## 5. Inline vs fullscreen

| | Inline (default, `ui.screen: "inline"`) | Fullscreen (`ui.screen: "fullscreen"`) |
|---|---|---|
| Buffer | Main screen | Alternate screen (`CSI ?1049h`) |
| Scrollback | Native terminal scrollback keeps the transcript | Rylow-managed scroll (PgUp/PgDn, mouse wheel if enabled) |
| Selection/search | Native | Native selection limited to the visible page |
| Overlays | Temporarily enter the alt screen while open, then return. Transcript is unaffected. | Drawn over the content |
| Risk | Low | Breaks selection/search expectations (see steipete blog). Opt-in only. |

**Overlays** (all keyboard-driven, Esc closes, `/` filters):

| Overlay | Trigger | Content |
|---|---|---|
| Model picker | `/model`, `Ctrl+M`* | Providers → models with context window, caps icons (tools/vision/reasoning), price, `free` badge with "data used for training" warning when applicable; role tabs (main/plan/subagent/review/summarize) |
| Platform/provider picker | `/platform` | Configured/unconfigured providers, auth status, `test` action |
| Effort picker | `/effort` | Only levels the model supports (CANONICAL_SPEC §11) |
| Command palette | `Ctrl+P` | Fuzzy list of slash commands, aliases, custom commands, skills |
| Settings | `/settings` | Tree of namespaces; shows the effective value + which layer set it; edits write to the chosen layer |
| Diff viewer / approval | `[d]`, `/diff` | File list + unified/side-by-side (side-by-side ≥ 140 cols), hunk navigation `[`/`]` |
| MCP manager | `/mcp` | Servers, status, tools (enabled/disabled), auth state, logs tail |
| Skills manager | `/skills` | Installed skills, trust state, source, version, activate |
| Agent monitor | `/agents` | Subagent tree, budget bars, last progress, cancel |
| Context inspector | `/context` | Latest `context.manifest`: sources, tokens, reason, compaction history; `[r]` recall |
| Theme picker | `/theme` | Live preview on a sample transcript |
| Sessions | `/sessions`, `/resume` | List with title, date, model, cost |

\*`Ctrl+M` equals Enter on legacy terminals. It is only bound when kitty keyboard is active. Otherwise use `/model` (see §7.3).

---

## 6. Event → view-model reducer

```mermaid
flowchart LR
  E["@rylow/protocol events"] --> R[reduce state, event]
  R --> VM[(ViewModel)]
  VM --> S[FrameScheduler]
  S --> C[Components render]
  C --> F[Frame: committed + live]
  F --> RD[Renderer.render]
  I[InputEvent] --> K[Keymap resolver]
  K --> A[Action]
  A -->|UI action| R
  A -->|session command| CORE[CLI to core session API]
```

```ts
export interface ViewModel {
  blocks: Block[];                 // ordered transcript; each has committed: boolean
  streaming: { messageId: string; text: string; reasoning: string } | null;
  tools: Map<string, ToolCardVM>;  // by tool call id
  approvals: string[];             // FIFO of tool ids awaiting approval (focus goes to first)
  agents: Map<string, AgentVM>;
  plan: PlanItemVM[];
  status: StatusVM;                // model, effort, mode, ctx %, cost, git, agents
  overlay: OverlayVM | null;
  composer: ComposerVM;
  toasts: ToastVM[];
}
export function reduce(vm: ViewModel, ev: RylowEvent | UiAction): ViewModel; // pure, unit-tested
```

- The reducer is **pure**, and immutable updates use structural sharing. Unit tests feed recorded `events.jsonl` fixtures and snapshot the resulting ViewModel.
- `assistant.delta` and `tool.output.delta` append to buffers. They are not persisted (CANONICAL_SPEC §8) and are coalesced by the scheduler.
- On `rylow resume`, the reducer folds persisted events. The streaming fields stay empty because deltas are not stored.

---

## 7. Input handling

### 7.1 Startup sequence

1. Put stdin in raw mode (`setRawMode(true)`). Register exit handlers for `exit`, `SIGINT` (handled as a key, §7.3), `SIGTERM`, `SIGHUP`, `uncaughtException` and `unhandledRejection`.
2. Probe capabilities ([TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md §2](TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md)): send `CSI ? u` + DA1 (`CSI c`) and wait for the DA1 reply with a timeout (`ui.probeTimeoutMs`, default 150 ms locally, 400 ms when `SSH_CONNECTION`/`SSH_TTY` is set). If a kitty flags reply precedes DA1, kitty keyboard is supported.
3. If supported and `keybindings.kittyProtocol` is not `"off"`: push `CSI > 1 u` (disambiguate only; flag 1). Flags 2/8 stay off by default to avoid release-event noise.
4. Enable bracketed paste (`CSI ?2004h`) unless `ui.bracketedPaste=false`.
5. Optional, only if `ui.mouse=true`: SGR mouse (`CSI ?1000h CSI ?1006h`).

### 7.2 Teardown (every path: normal exit, crash handler, suspend via Ctrl+Z)

- Pop kitty keyboard (`CSI < u`) **in the same screen where it was pushed**. If an overlay is on the alt screen, pop there before leaving it, because main and alternate screens keep separate stacks.
- Then: disable bracketed paste (`CSI ?2004l`), disable mouse, show the cursor (`CSI ?25h`), reset SGR (`CSI 0m`), restore OSC 11 if Rylow changed the background (`OSC 111`, see the design system §5), and leave the alt screen if it was entered.
- `setRawMode(false)`.
- Teardown is idempotent and runs synchronously with `fs.writeSync(1, …)` in crash paths.

### 7.3 Key handling and legacy fallback

| Concern | Kitty protocol active | Legacy |
|---|---|---|
| Esc vs escape-sequence prefix | Unambiguous | Esc is resolved after a 30 ms timeout (`keybindings.escTimeoutMs`) |
| Shift+Enter / Ctrl+Enter newline | Distinguishable | Not distinguishable. Newline uses `Alt+Enter`, `Ctrl+J`, or `\` + Enter |
| Ctrl+I vs Tab, Ctrl+M vs Enter | Distinguishable | Identical, so these chords are never bound by default |

Default bindings (configurable, see design system §8): Enter submits (when the composer is not in a multiline block). Newline is Shift+Enter (kitty) or Alt+Enter/Ctrl+J (legacy). `Esc` cancels the current turn, or closes an overlay if one is open. Pressing `Ctrl+C` once cancels the turn and twice within 1.5 s exits. Other defaults:
- `Ctrl+P`: command palette
- `Ctrl+R`: history search
- `Ctrl+O`: toggle expand on the last tool card
- `Ctrl+T`: toggle the plan panel
- `Ctrl+L`: redraw
- `Ctrl+Z`: suspend (POSIX only; Windows ignores it)
- `Tab`: autocomplete (`/command`, `@path`, `#skill`)
- `Up` (on the first line): previous history

### 7.4 Composer

- Multiline buffer with grapheme-aware cursor movement (`Intl.Segmenter`) and soft wrap at render width.
- History is stored per project in `~/.rylow/sessions/<project-id>/history.jsonl` (prompts only, secrets-redacted), up to 1,000 entries (`ui.historySize`).
- Paste uses bracketed paste. Pastes over `ui.pasteCollapseLines` (default 10) lines show as a chip `⟦pasted 240 lines⟧`, expandable, and the full text is sent. Pastes are never interpreted as keystrokes, so a pasted `\r` does not submit.
- Autocomplete covers `/commands`, `@file` paths (via the `glob` index), and `#skill` names.
- External editor: `Ctrl+X Ctrl+E` opens `$VISUAL`/`$EDITOR` on a temp file (suspends the renderer).

---

## 8. Frame scheduling and throttling

- **FrameScheduler.** It coalesces state changes and renders at most `ui.maxFps` (default 30). The live region renders on the next tick after any change, and idle sessions render nothing. Under `ui.reducedMotion=true`, spinners are static and the scheduler drops to on-change only.
- **Streaming.** Text deltas are appended to the buffer. Markdown is re-parsed for the trailing *unclosed* block only, and earlier blocks are cached. Code-fence highlighting runs when a fence closes. While streaming, a fence shows plain monospace text.
- **Synchronized output.** Each frame is wrapped in `CSI ?2026h … CSI ?2026l` when `caps.synchronizedOutput` is true. Unsupported terminals ignore the private mode, so it is safe to send. Send it only when the probe is positive or the terminal is known to support it, so as not to confuse very old terminals.
- **Write path.** Each frame is built as one string and written with a single `stdout.write`. Backpressure: if `write()` returns false, skip frames until `'drain'` (latest state wins).
- **Live region height.** Capped at `rows − 1`. If live content would exceed it (e.g. a big diff awaiting approval), the card shows a scrollable window with `[d]` for the full overlay. Content never pushes the cursor above the viewport, because that forces a full redraw.

Performance budgets (S1 thresholds; see TECH_STACK_DECISION §3): first frame ≤ 300 ms, p95 frame ≤ 16 ms, ≤ 200 B written per streamed token amortized.

---

## 9. Resize

- On `SIGWINCH` / `stdout 'resize'`, debounce 16 ms, recompute width, and invalidate cached line wraps for the live region only.
- On a width change, the live region is fully redrawn: clear from the live-region start down with `CSI J`, then render. Committed scrollback is **not** re-wrapped. The terminal's own reflow handles it, and Windows Terminal ≥ 1.22 reflows better under the new ConPTY (Windows Terminal Preview 1.22 notes, https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-22-release, checked 2026-11-15; Preview build, so stable status may differ).
- A resize storm (50/s) must not crash, and the final frame must be correct (S1 criterion).

---

## 10. Headless, plain and pipe modes

| Condition | Mode |
|---|---|
| `rylow run …` (or `-p`) | Headless: no TUI. Final answer goes to stdout. Progress goes to stderr only if stderr is a TTY. |
| `rylow run --json` | NDJSON of `@rylow/protocol` events to stdout. Nothing else is written to stdout. |
| stdout not a TTY (pipe/redirect) for interactive `rylow` | Refuse with a hint to use `rylow run` (exit 2), unless `--plain` |
| `TERM=dumb`, `--plain`, `ui.renderer: "plain"`, screen-reader mode, or CI env (`CI=true`) | `PlainRenderer`: no cursor movement, no spinners, no color unless forced, prefixes like `[tool ok] read_file src/a.ts` |
| stdin not a TTY | Read the prompt from stdin (`echo "fix" \| rylow run -`) |

Approvals in headless mode:
- Allowed only within the mode via `--yes`.
- Otherwise a pending approval exits with code 3 and prints the pending action (ARCHITECTURE §4).

---

## 11. Failure modes and security

| Failure | Mitigation |
|---|---|
| Terminal left in a broken mode (kitty flags, raw mode, alt screen) after a crash | Idempotent synchronous teardown on every exit path (§7.2). `rylow doctor --reset-terminal` prints the reset sequence. |
| Escape-sequence injection: model or tool output contains raw ESC sequences (e.g. OSC 52 clipboard write, title change, fake prompts) | **All untrusted text is sanitized before render.** C0/C1 controls are stripped except `\n` and `\t` (tabs expand). ESC sequences in model or tool output are rendered as visible `␛[…`. Only the renderer emits control sequences. |
| Hyperlink spoofing via OSC 8 | Rylow builds OSC 8 links itself from detected URLs and file paths. Link text always equals the URL or path shown. |
| Probe hangs over SSH/tmux | Timeouts (§7.1). Default to legacy when there is no answer. Under tmux, answers may reflect the outer terminal (kitty docs), so tmux disables kitty push unless `keybindings.kittyProtocol="on"`. |
| Huge outputs | Tool output preview is capped. Full output is kept in the event log (capped by `shell.maxOutputBytes`) and viewable via `Ctrl+O`/overlay with paging. |
| Flicker on slow terminals (conhost) | Sync output + smaller live region + fps cap. conhost can set `ui.maxFps=15`. |
| Approval click-through | No default-yes. Enter does not approve. A focused approval card blocks composer submission (typing goes into the rejection reason). |

---

## 12. Dependencies and licensing

`@earendil-works/pi-tui` (MIT) **or** `ink@8` + `react@19.3` (MIT), decided by S1. Other deps:
- `marked` (MIT)
- `shiki` (MIT, lazy)
- `string-width` (MIT)
- `diff` (BSD-3-Clause, NOTICE required)
- dev: `@xterm/headless` (MIT) for golden frames

No native dependencies.

## 13. Acceptance criteria and tests

- **Reducer unit tests:** 100% of event types in CANONICAL_SPEC §8 have reducer cases. Fixture sessions (`@rylow/testkit/fixtures/sessions/*.jsonl`) produce stable ViewModel snapshots.
- **Golden frames:** render fixture sessions through each adapter into `@xterm/headless` at 80×24, 120×40 and 240×70. The visible buffer snapshot matches the stored text plus attributes. Run with `colorDepth` 24/8/4/0 and `unicode` full/ascii.
- **Commit discipline test:** after a session, the headless terminal's scrollback contains each committed block exactly once.
- **Teardown test:** spawn the CLI in a pty (`node-pty` dev-only or `script(1)` on POSIX), send `kill -TERM`, and assert the byte stream ends with the kitty pop, bracketed-paste off and show-cursor sequences.
- **Sanitization test:** a tool output containing `\x1b]52;c;…\x07` and `\x1b[2J` renders as visible text and leaves the clipboard and screen unaffected.
- **Paste test:** bracketed paste of 500 lines containing `\r` does not submit and shows a collapsed chip.
- **S1 benchmark** thresholds from TECH_STACK_DECISION §3.
- **Narrow layouts:** golden frames at 59×20, 39×20 and 19×5 (the last switches to plain).

## 14. Open questions

1. Can Ink 8 render inline (main screen) with `incrementalRendering`, or does v7+ force the alternate screen? (S1; UNVERIFIED)
2. Does pi-tui's public API allow external control of the commit/live split, or does Rylow need a thin fork-in-spirit of the diff engine? (S1)
3. What is the shiki cold-load cost on first code fence under Node 22 on Windows? Fall back to a tiny built-in highlighter for the top 6 languages if it exceeds 80 ms.
4. Split layout in inline mode: not planned; confirm users accept fullscreen-only for split.
