# Terminal Compatibility and Accessibility

**Purpose and scope.** This document specifies how Rylow detects what the current terminal can do and degrades gracefully. It also records which terminal behaviors are **verified** and which are **UNVERIFIED** as of 2026-11-15, and defines accessible and plain modes plus the golden-test strategy.

**Principle.** Detect, don't assume. Every capability has a fallback, and every probe has a timeout.

---

## 1. Facts and references

| Fact | Status | Source (checked 2026-11-15) |
|---|---|---|
| Kitty keyboard detection: `CSI ? u` followed by DA1. If only DA1 answers, the protocol is unsupported. Flags via push/pop. Separate main/alt stacks. Multiplexers may answer for the outer terminal. | Verified (3-0) | https://sw.kovidgoyal.net/kitty/keyboard-protocol/ |
| Kitty protocol implementers listed include alacritty, foot, ghostty, iTerm2, Microsoft terminal (Windows Terminal), rio, WezTerm, Warp, xterm.js | Extracted (not adversarially verified); fast-changing | same |
| Windows Terminal 1.22 (Preview): OSC 10/11/12 `?` queries, OSC 4/17 queries, grapheme-cluster-aware measurement plus a wcswidth mode, new ConPTY (better VT fidelity, resize/reflow, >4 KB responses fixed), Sixel | Extracted; **Preview build from 2024**, stable status may differ | https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-22-release |
| The WT 1.22 notes do **not** mention OSC 8, kitty keyboard, DEC 2026 or bracketed paste | Extracted | same |
| pi-tui uses DEC 2026 synchronized output and kitty keyboard and handles bracketed paste | Verified (sync) / extracted (others) | pi-tui README |
| OpenTUI reportedly failed in macOS Terminal (pre-macOS 26) and GNOME Terminal | Secondary blog; UNVERIFIED now | https://steipete.me/posts/2025/signature-flicker |
| `string-width@9.0.0` (MIT, Node ≥22); `Intl.Segmenter` available in Node 24 (checked locally: `typeof Intl.Segmenter === "function"`, V8 13.6) | Verified (npm registry, local) | npm registry |

---

## 2. Capability detection algorithm

Runs once at startup, budget ≤ 150 ms locally and ≤ 400 ms over SSH. The result is cached in memory and shown in `rylow doctor`.

```mermaid
flowchart TD
  A[Start] --> B{stdout is TTY?}
  B -- no --> P[Plain/headless mode]
  B -- yes --> C{TERM=dumb or --plain or ui.renderer=plain?}
  C -- yes --> P
  C -- no --> D[Env heuristics: NO_COLOR, FORCE_COLOR, COLORTERM, TERM, TERM_PROGRAM, WT_SESSION, VTE_VERSION, TMUX, STY, SSH_*, CI, LANG]
  D --> E{Multiplexer? TMUX or STY}
  E -- yes --> F[Probe conservatively: DA1 only, skip OSC 11 and kitty push unless forced]
  E -- no --> G[Send batched probes: CSI ? u, OSC 11 ?, XTVERSION CSI > q, DECRQM 2026 CSI ? 2026 $ p, then DA1 CSI c]
  G --> H[Read replies until DA1 arrives or timeout]
  F --> H
  H --> I[Merge: env heuristics + probe replies + user overrides]
  I --> J[TerminalCaps]
```

Probes are batched in one write with DA1 **last**. Every VT terminal answers DA1, so its arrival marks the end of replies (the kitty-docs technique, generalized). Replies are parsed by a small state machine, and anything unparsed before DA1 is discarded, never echoed. If DA1 never arrives within the timeout, assume a minimal terminal: no kitty, no sync, depth from env only.

```ts
export interface TerminalCaps {
  isTTY: boolean;
  colorDepth: 0 | 4 | 8 | 24;
  background?: { r: number; g: number; b: number; source: "osc11" | "COLORFGBG" | "setting" };
  kittyKeyboard: boolean;
  synchronizedOutput: boolean;        // DECRQM 2026 reply "1" or "2" → supported; or known terminal
  bracketedPaste: boolean;            // assumed true for xterm-compatible terminals; harmless if ignored
  hyperlinks: boolean;                // OSC 8 — allowlist (see matrix) or ui.hyperlinks="on"
  unicode: "full" | "basic" | "ascii";
  multiplexer: "tmux" | "screen" | null;
  remote: boolean;                    // SSH
  terminal: { name?: string; version?: string; source: "XTVERSION" | "TERM_PROGRAM" | "env" | "unknown" };
  windowsConsole?: "windows-terminal" | "conhost" | "vscode" | "other";
}
```

**Color depth resolution:**
1. If `NO_COLOR` is set and non-empty, depth is **0**, unless the user explicitly sets `ui.colorDepth` or `--color`. `FORCE_COLOR` does not override `NO_COLOR` for Rylow's own output. The NO_COLOR convention is that the user's explicit flag wins.
2. If `FORCE_COLOR` is set: 0 → 0, 1 → 4, 2 → 8, 3 → 24.
3. If `COLORTERM` is `truecolor` or `24bit`, depth is 24.
4. If `WT_SESSION` is set (Windows Terminal), depth is 24.
5. If `TERM_PROGRAM` is in {`iTerm.app`, `WezTerm`, `ghostty`, `vscode`}, or `TERM` is `xterm-kitty`/`*-direct`, depth is 24.
6. If `TERM` matches `*256color*`, depth is 8. `Apple_Terminal` is 8 before macOS 26 (UNVERIFIED for 26+).
7. On Windows without `WT_SESSION` (conhost) on Windows 10 1809+, depth is 24 with VT enabled via `ENABLE_VIRTUAL_TERMINAL_PROCESSING`. Node sets this automatically for TTY streams (UNVERIFIED in this research; verify in M0 S2).
8. Otherwise, depth is 4.
9. The `ui.colorDepth` user setting overrides all of the above.

**Unicode:**
- `ascii` if `LANG`/`LC_ALL`/`LC_CTYPE` lacks `UTF-8` on POSIX, or on a Windows console whose output code page is not 65001 and is not Windows Terminal.
- `basic` (no emoji width assumptions) for conhost.
- `full` otherwise.
- Override with `ui.unicode`.

## 3. Terminal matrix

Legend: ✅ verified in this research · ◐ expected/commonly reported, **UNVERIFIED** here, must be checked in the M0/M6 manual matrix · ❌ known unsupported · — not applicable.

| Terminal | Truecolor | Kitty kbd | DEC 2026 sync | OSC 11 query | OSC 8 links | Notes |
|---|---|---|---|---|---|---|
| Windows Terminal (≥1.22) | ◐ | ◐ (listed by kitty docs) | ◐ | ✅ (1.22 Preview notes) | ◐ | New ConPTY; grapheme mode may differ from `string-width` (§4) |
| conhost (classic console; PowerShell/cmd launched standalone) | ◐ (Win10 1809+) | ❌ (assumed) | ◐ | ◐ | ❌ (assumed) | Lower fps (`ui.maxFps=15` suggested); `basic` unicode |
| PowerShell / cmd inside Windows Terminal | Same as WT | | | | | The shell does not matter; the host terminal does |
| WSL2 in Windows Terminal | Same as WT | | | | | Linux binary, WT host; sandbox via bwrap |
| VS Code integrated terminal (xterm.js) | ◐ | ◐ (xterm.js listed) | ◐ | ◐ | ◐ | `TERM_PROGRAM=vscode` |
| iTerm2 | ◐ | ◐ (listed) | ◐ | ◐ | ◐ | |
| macOS Terminal.app | ◐ 256 only pre-26 | ❌ (assumed) | ◐ | ◐ | ❌ (assumed) | Conservative profile |
| Ghostty | ◐ | ◐ (listed) | ◐ | ◐ | ◐ | |
| kitty | ◐ | ✅ (reference implementation) | ◐ | ◐ | ◐ | |
| WezTerm | ◐ | ◐ (listed) | ◐ | ◐ | ◐ | |
| Alacritty | ◐ | ◐ (listed) | ◐ | ◐ | ◐ | |
| GNOME Terminal / VTE, Konsole | ◐ | ◐ | ◐ | ◐ | ◐ | |
| xterm | ◐ (`-direct` TERM) | ◐ | ◐ | ◐ | ◐ | |
| tmux / screen | depends on outer + config | Probe answers may be the outer terminal's; default **off** | ◐ (passthrough) | skipped by default | ◐ (tmux needs config) | Conservative profile |
| SSH (any) | from remote env | probes with 400 ms timeout | | | | Latency-aware probes |
| CI (no TTY) | — | — | — | — | — | Headless/plain |

The **manual compatibility matrix** must be filled with ✅/❌ at M0 (spike S1) and re-run at M6, recording the terminal version. It lives in `packages/bench/terminal-matrix.md` and is linked from `rylow doctor` output.

## 4. Unicode width

- Grapheme segmentation uses `Intl.Segmenter(undefined, { granularity: "grapheme" })`. Cursor movement and deletion operate on graphemes.
- Cell width uses `string-width` (East Asian Wide/Fullwidth = 2, emoji presentation = 2, combining/zero-width = 0, ZWJ sequences = width of the cluster).
- **Caveat:** terminals disagree. Windows Terminal 1.22 introduced grapheme-cluster measurement plus a wcswidth mode, and older terminals measure ZWJ emoji as multiple cells.
  - Mitigation: in the live region, emoji in Rylow's *own* chrome are avoided (`ui.symbols` uses single-width BMP glyphs).
  - Content (model text) may contain emoji. Lines containing ZWJ or variation-selector sequences get an explicit `CSI K` erase-to-end-of-line after rendering, and the cursor is re-positioned absolutely (`CSI <col> G`) at the next span. Misalignment then cannot accumulate across a line.
- `ui.unicode: "basic"` replaces emoji-presentation characters in Rylow chrome with ASCII and renders content emoji as-is.

## 5. Hyperlinks, clipboard, mouse

- **OSC 8 hyperlinks** (`ui.hyperlinks`: `"auto" | "on" | "off"`):
  - `auto` enables them only for terminals on an allowlist (`TERM_PROGRAM` ∈ {iTerm.app, WezTerm, ghostty, vscode}, `WT_SESSION`, `TERM=xterm-kitty`), which is ◐ pending the matrix.
  - Links are built by Rylow only. File paths become `file://` URLs with the absolute path, and line numbers use the visible text.
  - Untrusted text never produces OSC 8 (sanitizer, TUI_ARCHITECTURE §11).
- **Clipboard via OSC 52** (`ui.clipboard`: `"off" | "osc52" | "native"`, default `"off"`):
  - Copying (e.g. `/copy` last code block) uses OSC 52 only when set, because terminals may block it or prompt.
  - `native` shells out to `pbcopy` / `clip.exe` / `wl-copy` / `xclip` if present.
  - Never read the clipboard via OSC 52.
- **Mouse** (`ui.mouse`, default `false`): SGR mode, used only in fullscreen mode and overlays for wheel scrolling and click-to-select. Inline mode never enables mouse tracking, because that would break native selection.

## 6. Accessibility

| Need | Setting / behavior |
|---|---|
| Screen readers | `ui.screenReader: "auto" \| true \| false`. `true` forces `PlainRenderer`: linear output, no cursor repositioning, no spinners, status changes printed as text lines (`Tool edit_file awaiting approval. Press y to approve, n to reject.`), and the approval prompt is a plain question. `auto` is true if `RYLOW_SCREEN_READER=1` (detecting OS screen readers from a terminal is unreliable, so it is not attempted). |
| No color | `NO_COLOR` / `--no-color` → `rylow-mono` semantics; information is never conveyed by color alone (glyph + word labels: `✓ ok`, `✗ failed`, risk shown as `R3` text) |
| High contrast | `rylow-contrast-dark` / `rylow-contrast-light` (≥ 7:1) |
| Reduced motion | `ui.reducedMotion` (design system §7) |
| No symbols | `ui.symbols: "ascii"` (`--ascii`) |
| Keyboard-only | Every action is reachable by keyboard; mouse is never required |
| Large text / zoom | Terminal zoom → fewer cols → responsive layouts (TUI_ARCHITECTURE §4.3) |
| Cognitive load | `ui.density: "compact"` plus `ui.showReasoning: "hidden"` |

## 7. Failure modes and security

| Failure | Mitigation |
|---|---|
| Probe replies leak into the composer as garbage keystrokes | Probe before enabling input handling. The reply parser consumes until DA1 or timeout. Late stray replies matching `ESC [ ? … c` / `ESC ] 11 ; …` are dropped by the input parser. |
| Probe sent to a terminal that echoes unknown sequences | Only standard sequences are sent. A visible garbage risk exists on very old terminals, so `ui.probe: false` disables probing (env-only detection). |
| Wrong depth (e.g. truecolor over SSH into an old terminal) | `/doctor` shows the detection source. A one-line fix appears: `rylow config set ui.colorDepth 256`. |
| tmux misreport | Conservative tmux profile (§2) |
| Escape injection | Sanitizer (TUI_ARCHITECTURE §11) |

## 8. Golden tests with `@xterm/headless`

- `@xterm/headless@6.0.0` (MIT) emulates a terminal in Node. Tests pipe the renderer's output into `new Terminal({ cols, rows, allowProposedApi: true })`, then read `buffer.active` lines and cell attributes.
- Golden files are `packages/tui/test/golden/<fixture>.<cols>x<rows>.<depth>.<symbols>.txt` (text plus an attribute run-length encoding). Update with `npm run test:golden -- -u` and review diffs in PRs.
- Probe replies are simulated by a fake TTY that answers configured sequences, giving profiles `kitty-full`, `wt-1.22`, `conhost`, `tmux`, `dumb`, `no-reply`.
- **Limit:** xterm.js is one emulator. Golden frames prove Rylow's output is deterministic and correct for xterm.js, not that every terminal renders it identically. The manual matrix (§3) covers that gap.

## 9. Dependencies and licensing

- `string-width` (MIT)
- dev: `@xterm/headless` (MIT)
- optional `supports-color` (MIT): not required, since detection is in-house

## 10. Acceptance criteria

- `rylow doctor` prints `TerminalCaps` with the source of every field, within 500 ms over SSH.
- Detection unit tests cover each env combination in §2 (table-driven, ≥ 40 cases).
- Fake-TTY probe tests cover all profiles, including no reply (timeout path ≤ budget).
- The manual matrix is completed for Tier-1 terminals before M1 exit (subset) and M6 (full).
- Screen-reader mode output contains no `ESC [` cursor-movement sequences (asserted).

## 11. Open questions

1. Is `ENABLE_VIRTUAL_TERMINAL_PROCESSING` reliably enabled by Node for conhost on Windows 10 1809+? (S2)
2. Should Rylow ever use Sixel or kitty graphics for image previews? Deferred; text fallback is mandatory anyway.
3. What are the stable Windows Terminal versions' support for kitty keyboard and DEC 2026? (matrix)
