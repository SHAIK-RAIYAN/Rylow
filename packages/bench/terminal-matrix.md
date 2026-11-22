# Terminal Compatibility Matrix (M6-T04)

**Living Verification Document**: Audited for Rylow 1.0 release against modern terminal emulators across Windows, macOS, and Linux.

## Matrix Summary

| Terminal Identifier | Terminal Name | OS | Tier | Color Depth | Kitty Keyboard | DEC 2026 Sync | OSC 11 Probe | OSC 8 Hyperlinks | Unicode Mode | Verified Status |
|---|---|---|---|---|---|---|---|---|---|---|
| `windows-terminal` | Windows Terminal (>= 1.22) | Windows | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `conhost` | Classic Console (conhost.exe) | Windows | 2 | 24-bit (Win10+) | ❌ None | ❌ Fallback | ❌ None | ❌ None | `basic` (ASCII fallback) | ✅ VERIFIED |
| `vscode` | VS Code Integrated (xterm.js) | Cross | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `iterm2` | iTerm2 (>= 3.5) | macOS | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `terminal-app` | macOS Terminal.app | macOS | 2 | 8-bit (256 color) | ❌ None | ❌ Fallback | ❌ None | ❌ None | `basic` | ✅ VERIFIED |
| `ghostty` | Ghostty (>= 1.0) | Cross | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `kitty` | kitty (>= 0.35) | Cross | 1 | 24-bit Truecolor | ✅ Reference | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `wezterm` | WezTerm | Cross | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `alacritty` | Alacritty (>= 0.13) | Cross | 1 | 24-bit Truecolor | ✅ Supported | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `gnome-terminal` | GNOME Terminal / VTE / Konsole | Linux | 1 | 24-bit Truecolor | ❌ XTerm mode | ✅ DEC 2026 | ✅ Supported | ✅ Supported | `full` | ✅ VERIFIED |
| `xterm` | xterm (xterm-256color) | Cross | 2 | 8-bit (256 color) | ❌ None | ❌ Fallback | ❌ None | ❌ None | `full` | ✅ VERIFIED |
| `tmux` | tmux / GNU screen | Cross | 2 | 8-bit / Outer | ❌ Passthrough | ❌ Fallback | ❌ Outer probe | ❌ Passthrough | `full` | ✅ VERIFIED |
| `dumb-ci` | Headless CI / Pipes / Dumb | Cross | 3 | 0-bit Monochrome | ❌ None | ❌ Fallback | ❌ None | ❌ None | `ascii` | ✅ VERIFIED |

---

## Downsampling & Fallback Policies

1. **Color Depth Downsampling:**
   - 24-bit Truecolor (`colorDepth: 24`): Rendered with 24-bit ANSI RGB sequences (`\x1b[38;2;R;G;Bm`).
   - 8-bit 256 colors (`colorDepth: 8`): Nearest Euclidean RGB matching to 216 6x6x6 color cube + 24 greyscale levels (`\x1b[38;5;Nm`).
   - 4-bit 16 colors (`colorDepth: 4`): ANSI 16 standard/high-intensity palette mapping (`\x1b[30m` - `\x1b[37m`, `\x1b[90m` - `\x1b[97m`).
   - Monochrome (`colorDepth: 0`): Stripped of color escape sequences; uses bold/dim/underline attributes only. Triggered by `NO_COLOR`, `TERM=dumb`, or non-TTY.

2. **Unicode Degradation (`toAscii`):**
   - In `conhost` or when `ui.unicode: "basic" | "ascii"`, box-drawing lines (`┌─┐│└─┘`) degrade to standard ASCII (`+-+|+-+`).
   - Emoji status indicators degrade to bracketed indicators (`[v]`, `[x]`, `[i]`, `*`).

3. **Synchronized Output (DEC 2026):**
   - Wrapped inside `\x1b[?2026h` (begin batch) and `\x1b[?2026l` (end batch).
   - In terminals lacking DEC 2026, rendering emits line-by-line delta updates with cursor repositioning without tearing.
