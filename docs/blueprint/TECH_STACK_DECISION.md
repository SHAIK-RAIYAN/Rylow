# Technology Stack Decision

**Purpose.** Pick Rylow's stack using evidence and a decision matrix rather than preference. Record what was rejected and why, and set the M0 proof-of-concept gates that must pass before the stack is locked.
**Research date:** 2026-11-15. Package versions came from the npm registry on that date (`npm view <pkg> version license engines.node`). Versions change fast, so re-check at M0.

---

## 1. Decision summary

| Concern | Decision | Confidence |
|---|---|---|
| Language | **TypeScript** (strict, ESM only) | High |
| Runtime | **Node.js ≥ 22.19.0** is the supported baseline, with CI on Node 22, 24 and 26. Bun ≥ 1.3 is best-effort (`bunx`). | High |
| Compiler / typecheck | `typescript@7.x` (Apache-2.0). If TS 7 tooling is immature at M0, fall back to the TS 5.9 line. | Medium |
| Bundler | `tsdown@0.23` (MIT). It produces one ESM bundle for the CLI. | Medium |
| TUI | **Rylow-owned renderer interface (`@rylow/tui`)**, first implemented on top of **`@earendil-works/pi-tui` (MIT, pure TS, Node ≥ 22.19)**. **M0 spike gate** compares it against **Ink 8** (MIT, Node ≥ 22, React ≥ 19.3). OpenTUI is rejected for now. | Medium, gated by spike S1 |
| Schema / validation | **zod 4** (MIT). JSON Schema for tools comes from `z.toJSONSchema`. | High |
| Provider HTTP | **Own adapters over built-in `fetch`** with a hand-written SSE parser, organized into 5 protocol families. Official vendor SDKs are **not** runtime dependencies; they are used only in contract tests to cross-check wire formats. | High |
| Persistence | **Append-only JSONL event log** per session is the source of truth. A **SQLite index** (`node:sqlite`, or `bun:sqlite` under Bun) with **FTS5** is derived and rebuildable. | High |
| Config | JSON settings files with a published JSON Schema, a JSONC parser, and a zod-validated merge with migrations | High |
| Search | System **ripgrep** if present, otherwise a pure-JS walker (`ignore` + `picomatch`). Zero-cost baseline is grep + BM25 (FTS5) + a symbol map. | High |
| Repo map / AST | **`web-tree-sitter` (WASM, MIT)** with lazily fetched grammar `.wasm` files. Falls back to regex symbol extraction. | Medium |
| Semantic search | **Optional** layer. Embeddings come from Ollama (free, local) or the user's provider. Vectors are stored in SQLite with a brute-force cosine search under 200k chunks. Off by default. | Medium |
| MCP | **`@modelcontextprotocol/client@2.4` (Apache-2.0, Node ≥ 20)**. It supports spec revisions 2025-11-25 and 2026-07-28. | High |
| ACP | **`@agentclientprotocol/sdk@2.7.0` (Apache-2.0)**, stable v1 entry point only, version pinned | Medium (fast-moving API) |
| LSP | `vscode-jsonrpc@10` + `vscode-languageserver-protocol@3.18` (MIT), driving language servers the user already has installed | Medium |
| Process exec | `node:child_process` behind `@rylow/sandbox`'s `ProcessRunner`. `cross-spawn` semantics on Windows. No shell string interpolation of model input. | High |
| OS sandbox | macOS Seatbelt and Linux bubblewrap through **`@anthropic-ai/sandbox-runtime` (Apache-2.0, 0.0.x beta)** behind a `SandboxProvider` interface. Rylow's own Seatbelt/bwrap profile generator is the fallback plan. **Windows: no OS sandbox by default** (approval-gated). The srt Windows alpha is opt-in. A Docker/Podman backend is optional. | Medium |
| Secrets | **`@napi-rs/keyring` (MIT)** as an *optionalDependency*. Fallback is a permission-restricted credentials file. keytar is rejected. | Medium |
| Markdown / highlighting | `marked` (MIT) for Markdown parsing. **`shiki` (MIT)** for syntax highlighting, lazily loaded with theme-token mapping. | Medium (watch startup cost) |
| Diff | `diff` (BSD-3-Clause) | High |
| Tests | **vitest 5** (MIT). TUI golden frames use `@xterm/headless@6` (MIT). | High |
| Lint/format | **Biome 2** (MIT/Apache-2.0) | High |
| Monorepo | **npm workspaces** (no extra tool to install) | High |
| CI / release | GitHub Actions (free for public repos) and **npm trusted publishing (OIDC) with automatic provenance** | High |

---

## 2. Decision matrix — overall stack direction

Scores run 1 (poor) to 5 (excellent) and are weighted by Rylow's priorities: reliability, context, safety, then a TUI that works everywhere, with zero budget.

| Criterion (weight) | A: TS + Node + own/pi-tui renderer | B: TS + Node + Ink 8 | C: TS + Bun + OpenTUI | D: Rust + Ratatui | E: Hybrid (Rust core + TS) |
|---|---|---|---|---|---|
| `npx -y` / `bunx` reliability, no native install (×3) | **5**: pure JS; the only native dep is optional | **5** | 2: 8 native optionalDependencies, `engines.node >= 26.4.0` (verified) | 3: platform binaries via optionalDeps (Codex and Cline do this) | 2 |
| Rendering quality and flicker (×3) | **4**: differential lines + DEC 2026 sync (verified in pi-tui); scrollback kept | 3: v8 opt-in `incrementalRendering` improved; v7 renders into the alternate screen; history of flicker | **5**: native diffing, layout | **5** | 5 |
| Terminal compatibility (×3) | 4: inline mode is the most forgiving | 4 | 2: reported failures in macOS Terminal (pre-26) and GNOME Terminal (secondary source; re-check) | 4 | 4 |
| Provider / MCP / ACP SDK ecosystem (×2) | **5**: official MCP and ACP TS SDKs | **5** | 5 | 3: MCP Rust SDK exists; fewer provider SDKs | 4 |
| Contributor onboarding and AI-assisted implementation (Gemini Flash) (×3) | **5** | **5** | 3: Zig core plus a new API | 2 | 1 |
| Cold start (×2) | 4: single bundle; target < 300 ms to first frame | 3: React reconciler adds cost | 4 | **5** | 4 |
| Testability with mocks (×2) | **5** | 5 | 4 | 4 | 3 |
| Long-term maintenance risk (×2) | 4: owns its renderer surface; pi-tui is MIT and active (v1.5.2, 2026-11-10) | 4 | 3: pre-1.0 (0.9.0), fast churn | 4 | 2 |
| **Weighted total** | **~89** | ~84 | ~65 | ~74 | ~57 |

**Result: direction A.** Direction B is the fallback if spike S1 fails. If the spike is a tie, choose A for its scrollback-preserving inline model.

### Why not OpenTUI now
Verified facts: `@opentui/core@0.9.0` declares `engines.node: ">=26.4.0"` and ships 8 platform-specific native optionalDependencies. OpenCode uses it at scale, so it is credible. For Rylow, though, `npx -y @rylow/cli` would fail or warn on Node 22/24, which are still LTS. Revisit when OpenTUI reaches 1.0 and supports the Node LTS lines.

### Why not Rust / Ratatui
Codex CLI shows Rust works very well. But (a) the implementer is Gemini Flash in Antigravity, and TS iteration is faster and more reliable for it; (b) the TS ecosystem has the official MCP and ACP SDKs; (c) cross-compiling 6–8 targets with zero-budget CI is feasible but adds release complexity. Rust stays a future option for a hot path such as a native indexer, not for the core.

---

## 3. TUI spike S1 (M0 decision gate)

**Candidates:** (A) `@rylow/tui` adapter over `@earendil-works/pi-tui`; (B) `@rylow/tui` adapter over Ink 8 with `incrementalRendering`.
Both sit behind the same `Renderer` interface (see [tui/TUI_ARCHITECTURE.md](tui/TUI_ARCHITECTURE.md)), so components and themes are written once.

**Benchmark script** (`packages/bench/tui-s1`): replay a recorded 2,000-event session, with 400 assistant streaming deltas per second, 30 tool cards, and a 300-line diff, at 80×24, 120×40 and 240×70.

| Metric | Pass threshold |
|---|---|
| Time to first frame (cold, Node 24, Windows Terminal) | ≤ 300 ms (A or B) |
| p95 frame time during streaming | ≤ 16 ms |
| Bytes written per streamed token (amortized) | ≤ 200 B |
| Flicker (visual check in Windows Terminal, conhost, iTerm2, macOS Terminal, GNOME Terminal, tmux) | none visible |
| Scrollback preserved after exit | yes |
| Resize storm (50 resizes/s for 2 s) | no crash, correct final frame |
| Grapheme test (emoji ZWJ, CJK, combining marks) | cursor stays aligned |
| Kitty keyboard detect + fallback; bracketed paste | works / falls back |

Pick the candidate that passes everything. If both pass, pick A. If neither passes, build our own renderer, following the documented principles (differential lines + synchronized output) from scratch.

## 4. Other spikes before locking (M0)

| Spike | Question | Pass |
|---|---|---|
| S2 packaging | Does `npx -y @rylow/cli`, `bunx @rylow/cli` and `npm i -g` work on Win (PowerShell, cmd), macOS and Linux with Node 22/24/26? Do the .cmd/.ps1 shims work? Does it degrade gracefully when the optional `@napi-rs/keyring` fails to install? | All green on the GitHub Actions matrix |
| S3 sandbox | Do srt-based Seatbelt and bwrap wrappers run `npm test` in a fixture repo with network off, writes outside the root blocked, and allowed domains working? | Pass on macOS and Ubuntu runners |
| S4 sqlite | Does `node:sqlite` FTS5 work on Node 22.19+ without flags on all OSes, and `bun:sqlite` under Bun? | FTS query works (verified locally on Node 24.22, Windows) |
| S5 tree-sitter | Can WASM grammars for TS/JS/Python/Go/Rust/Java load lazily within startup budget? | Repo map of a 5k-file repo in < 10 s, no startup cost |

## 5. Dependency and license register (key runtime deps)

| Package | Version (2026-11-15) | License | Node engines | Role | Notes |
|---|---|---|---|---|---|
| zod | 4.6.7 | MIT | – | schemas | Also a peer dep of the ACP SDK |
| @earendil-works/pi-tui | 1.5.2 | MIT | ≥22.19.0 | renderer (candidate A) | Deps: marked, get-east-asian-width |
| ink | 8.0.0 | MIT | ≥22 | renderer (candidate B) | peer react ≥19.3 |
| @modelcontextprotocol/client | 2.4.0 | Apache-2.0 | ≥20 | MCP client | v1 line (`@modelcontextprotocol/sdk@1.32.2`, MIT) still maintained |
| @agentclientprotocol/sdk | 2.7.0 | Apache-2.0 | (none declared) | ACP | Pin exactly; stable v1 entry point only |
| vscode-jsonrpc | 10.0.0 | MIT | ≥14.17 | LSP transport | |
| vscode-languageserver-protocol | 3.18.5 | MIT | – | LSP types | |
| web-tree-sitter | 0.27.2 | MIT | – | AST/repo map | WASM; grammars have their own licenses (mostly MIT) |
| @anthropic-ai/sandbox-runtime | 0.0.83 | Apache-2.0 | ≥22.12.0 | OS sandbox | **Beta**; pin; Linux needs bubblewrap, socat, ripgrep |
| @napi-rs/keyring | 2.1.2 | MIT | ≥10 | OS keychain | optionalDependency |
| marked | 18.2.0 | MIT | ≥20 | markdown | |
| shiki | 4.6.0 | MIT | ≥20 | syntax highlight | lazy-load |
| diff | 9.0.0 | BSD-3-Clause | – | diffs | Attribution required in NOTICE |
| ignore | 7.0.14 | MIT | – | .gitignore semantics | |
| picomatch | 4.0.7 | MIT | ≥12 | glob matching | |
| yaml | 2.9.1 | ISC | – | SKILL.md frontmatter | |
| string-width | 9.0.0 | MIT | ≥22 | cell width | |

**Dev only:** typescript 7.0.2 (Apache-2.0), tsdown 0.23.7 (MIT), vitest 5.1.0 (MIT), @biomejs/biome 2.6.7 (MIT OR Apache-2.0), @xterm/headless 6.0.0 (MIT).
**Contract-test only (devDependencies):** openai 7.57.0, @anthropic-ai/sdk 1.8.0, @google/genai 3.3.0 (all Apache-2.0).

**Rejected deps:**
- `keytar` (7.9.0): no recent release, native build issues. Use `@napi-rs/keyring`.
- `@vscode/ripgrep`: its postinstall download fails under `npm --ignore-scripts` or offline. Use the system `rg` or the JS fallback.
- `better-sqlite3`: native. `node:sqlite` covers our needs.
- `execa`: not needed over `child_process`; avoids a dependency.
- `simple-git`: shell out to the `git` binary directly with argument arrays.

All licenses are permissive and compatible with Apache-2.0 or MIT distribution. Bundle a `THIRD_PARTY_NOTICES.md` generated at build time.

## 6. Minimum versions and platform matrix

| Platform | Arch | Support |
|---|---|---|
| Windows 10 1809+ / 11 (Windows Terminal, PowerShell 5.1/7, cmd/conhost) | x64, arm64 | Tier 1 (no OS sandbox by default) |
| macOS 13+ (Terminal.app, iTerm2, Ghostty, WezTerm, kitty) | arm64, x64 | Tier 1 |
| Linux glibc and musl (GNOME Terminal, Konsole, Alacritty, kitty, foot, xterm) | x64, arm64 | Tier 1 |
| WSL2 | x64, arm64 | Tier 1 (Linux path; bwrap sandbox) |
| WSL1 | x64 | Tier 3 (no sandbox) |
| SSH / tmux / screen | – | Tier 1 for inline mode; capability probes use timeouts |
| CI / pipes (no TTY) | – | Headless `rylow run` only; auto plain output |

Node LTS status on 2026-11-15 (nodejs.org, extracted): v26 Active LTS, v24 and v22 Maintenance/LTS, v20 EOL. Node 27 is in Alpha under the new one-major-per-year schedule. When Node 22 reaches EOL (around April 2027), raise the floor to 24.

## 7. Open questions
1. Spike S1 outcome (pi-tui adapter vs Ink 8).
2. Whether TS 7 (`tsgo`) is stable enough for the whole toolchain (tsdown and vitest type plugins).
3. Whether srt's Linux helper requirements (bubblewrap, socat, ripgrep) are acceptable, or whether Rylow should generate its own bwrap args.
4. Whether `bunx @rylow/cli` runs under Node (shebang) or Bun by default on each OS. Verify in S2 and document both.
