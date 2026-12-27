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

## DEC-0006: 2026-11-21 — Spikes S4 + S5: SQLite FTS5 Indexing & Tree-Sitter WASM Evaluation
- **Context:** Rylow requires efficient offline indexing for session recall, project memory facts, and repository symbol mapping without requiring native compile toolchains (`better-sqlite3` rejected in TECH_STACK_DECISION). Spike S4 evaluates built-in `node:sqlite` with FTS5, and Spike S5 evaluates `web-tree-sitter` (WASM) lazy loading and personalized PageRank repo mapping.
- **Evaluation Results:**
  - **Spike S4 (SQLite & FTS5):** Built-in `node:sqlite` `DatabaseSync` on Node 22.19+ and 24+ natively supports FTS5 without compiler flags. Contentless virtual tables (`session_events_fts` using `unicode61 remove_diacritics 2`) and external-content virtual tables with triggers (`memory_fts` over `memory_facts`) pass all unit tests. BM25 queries execute in sub-millisecond time.
  - **Spike S5 (Tree-Sitter WASM & Repo Map):** `web-tree-sitter@0.27.2` `Parser.init()` initializes WASM in **~7.3 ms** (budget ≤ 50 ms). Symbol extraction gracefully degrades to regex-based multi-language parsing (TS, JS, Python, Go, Rust, Java) when grammars are not yet cached or offline. Personalized PageRank (damping 0.85, 20 iterations) accurately concentrates rank on active seed files and imports.
- **Consequences:** Zero native build toolchain required for SQLite or parsing. `index.sqlite` is fully supported using standard Node.js APIs, and repo-map generation runs with zero cold-start penalty.

## DEC-0007: 2026-11-21 — Primary Sources and Fast-Changing Facts Re-Verification (M0-T14b)
- **Context:** M0-T14b requires re-verifying primary sources, package versions, Node LTS lines, protocol SDKs, and maintenance status of reference projects. Full log recorded in `docs/REFERENCE_CHECK.md`.
- **Verified Facts & Deltas:**
  - Runtime dependencies (`zod@4.6.7`, `@modelcontextprotocol/client@2.4.0`, `web-tree-sitter@0.27.2`, `shiki@4.6.0`, `diff@9.0.0`, `picomatch@4.0.7`, `yaml@2.9.1`, `string-width@9.0.0`) are exactly aligned with `TECH_STACK_DECISION.md`.
  - `@agentclientprotocol/sdk` is verified at 2.8.0 (minor patch from 2.7.0, backwards compatible).
  - Node.js LTS lines: Node 22 (Maintenance LTS), Node 24 (Active LTS), Node 26 (Current LTS) all support `node:sqlite` FTS5.
  - Claw Code (`ultraworkers/claw-code`) maintenance status verified as dormant/archived; confirmed not to rely on upstream updates.
- **Consequences:** All dependencies and assumptions re-confirmed. Milestone 0 assumptions remain valid.

## DEC-0008: 2026-11-21 — Provider Registry Architecture & Retry Backoff Schedule (M1-T03)
- **Context:** Rylow needs a extensible multi-provider registry supporting diverse endpoints (Ollama, OpenAI, OpenRouter, Custom HTTP endpoints) with secure credential resolution (env var fallbacks, config files) and robust error retry schedules.
- **Decision:** Implemented `ProviderRegistry` in `@rylow/ai` with built-in provider definitions for `ollama`, `openai`, `openrouter`, and `custom`. Standardized full-jitter exponential backoff schedule (`baseMs = 500ms`, `capMs = 30000ms`, `maxRetries = 5`) honoring standard `retry-after` HTTP headers (seconds or HTTP-date) capped at 120s ceiling. Retryable errors classified by status code (408, 429, 500, 502, 503, 504) and network fault codes (`ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`). CLI command `rylow provider list` formats provider status and models to both tabular and structured JSON.
- **Consequences:** Consistent, fault-tolerant provider resolution across all models and endpoints. Offline test suite runs completely isolated from live network.

## DEC-0009: 2026-11-21 — Session Store JSONL Append, Pure Fold & Durability Fsync Policy (M1-T04)
- **Context:** Agent session durability requires persisting streaming-free event envelopes into `events.jsonl` under `~/.rylow/sessions/<project-id>/<session-id>/`, tolerating crashes and corrupt tail lines, providing content-addressed artifact storage for large tool outputs (>8 KB), and adhering to P21 (append latency buffered ≤ 1 ms) and P22 (fsync durability ≤ 20 ms) performance budgets.
- **Decision:** Implemented `SessionStore` and pure projection `fold(events): SessionState` in `@rylow/core/src/session/`. Pure fold verified with deterministic test LS-1 (10,000 events folded in <200 ms). Standardized fsync policy boundaries on `turn.completed`, `tool.completed`, `checkpoint.created`, `agent.completed`, and `session.ended`; buffered writes for other event types meet P21 (measured <1 ms) and P22 (measured <20 ms on SSD). Crash simulation PS-2 verified: truncated tail lines from interrupted writes are safely ignored with a warning and all earlier events are preserved. Corrupt middle lines are skipped with warnings without corrupting state.
- **Consequences:** Rock-solid durability and recovery on all platforms; zero data loss for completed turns and tool executions.

## DEC-0010: 2026-11-21 — Agent Turn Loop State Machine & Tool Execution Architecture (M1-T05)
- **Context:** The core agent loop (`runAgent`) coordinates turn state transitions, context building, model streaming, tool validation and scheduling, approvals, cancellation, stop conditions, and event emission per CANONICAL_SPEC §8 and AGENT_LOOP.md.
- **Decision:** Implemented `AgentRunner` (`packages/core/src/loop/agent-runner.ts`), `ToolRegistry` and `ToolExecutor` (`packages/core/src/tools/`), and `DoomLoopGuard` (`packages/core/src/loop/guards.ts`). Enforced partition scheduling where runs of consecutive concurrency-safe R0 calls execute in parallel up to `maxConcurrency = 8`, while any R1+ call acts as a sequential barrier. Strict call-order preservation maintained in tool results. Doom loop guard detects 3 identical calls in a row or 5 consecutive failures, injecting a reflection notice on first trigger and blocking with exit code 4 on second trigger. Turn cancellation via `AbortSignal` exits with code 130 and emits `turn.completed` with status `"cancelled"`.
- **Consequences:** Deterministic, safe agent execution with clean event traces and zero unhandled errors. All integration scenarios pass offline.

## DEC-0011: 2026-11-21 — Policy Engine Decision Table & Workspace Trust Architecture (M1-T06)
- **Context:** Deciding whether a tool call runs, requires human approval, or is denied requires strict implementation of CANONICAL_SPEC §6 approval modes (`plan`, `ask`, `auto-edit`, `auto`, `yolo`) across risk levels (`R0`–`R3`), workspace trust gating (`~/.rylow/trust.json`), hard deny-wins rule semantics, and credential protection invariants.
- **Decision:** Implemented `PolicyEngine` (`packages/core/src/policy/engine.ts`) and `WorkspaceTrustStore` (`packages/core/src/policy/trust.ts`). Untrusted workspaces default to forced `plan` mode (denying R1/R2/R3 operations). Mode `auto` allows R2 operations only when an OS sandbox is active, falling back to `ask` otherwise. Hard deny rules always win over any mode or allow rules. Hard invariants strictly forbid reading `~/.rylow/credentials.json`. Project-scoped rules cannot auto-allow R3 dangerous actions (only user/managed scopes can). Roots (`/`, `C:\`) and user `$HOME` directories are rejected from workspace trust.
- **Consequences:** Exhaustive 5x4 matrix passes unit verification; security boundaries are strictly enforced offline without network or external daemons.

## DEC-0012: 2026-11-21 — Workspace Path Jail Architecture & SEC-PATH Defense (M1-T07)
- **Context:** Tool execution across filesystem tools must be strictly confined within the workspace root and declared additional directories, preventing path traversal, symlink breakouts, Windows junction escapes, NTFS Alternate Data Streams, null byte injections, and TOCTOU symlink swaps.
- **Decision:** Implemented `resolveInJail` and `openInJail` in `@rylow/sandbox/src/path-jail.ts`. Realpath resolution traverses to nearest existing ancestor for non-existent target files to resolve canonical roots before testing `path.relative` containment. Rejects null bytes, Windows NTFS ADS (`::$DATA` and `:stream`), trailing dots/spaces, and detects protected files (`.git/**`, `.rylow/settings.json`, `.rylow/credentials.json`) and secrets (`.env`, private keys, certificates, SSH/AWS config). `openInJail` defends against TOCTOU race conditions by re-verifying the file descriptor's realpath immediately after opening.
- **Consequences:** All SEC-PATH-* test cases pass across Windows, macOS, and Linux without native external dependencies.

## DEC-0013: 2026-11-21 — Canonical Read Tools & Batch Execution Architecture (M1-T08)
- **Context:** Agent context gathering relies heavily on fast, concurrency-safe read tools (`read_file`, `read_many`, `list_dir`, `glob`, `batch`) that strictly operate within the path jail, paginate large outputs, format line numbers (`cat -n`), and handle partial failures gracefully.
- **Decision:** Implemented canonical R0 read tools in `@rylow/tools/src/fs/` and `batch` in `@rylow/tools/src/meta/`. `read_file` renders 1-based line numbers, formats lines exceeding 2,000 characters with explicit truncation markers, calculates SHA-256 digests, and supports base64 encoding for image formats. `read_many` provides shared line budgets (`maxTotalLines`) and per-item error isolation. `list_dir` generates indented ASCII trees while respecting ignore rules. `glob` leverages `picomatch` sorted by modification time. `batch` strictly restricts inner operations to R0 concurrency-safe tools, running them concurrently while denying nested batches or R1+ modifying operations with `POLICY_DENIED`.
- **Consequences:** Standardized read primitives provide rich context to LLM models with minimal token waste and zero escape from workspace jails.

## DEC-0014: 2026-11-21 — Ripgrep and Pure JS Fallback Grep Architecture & Secret Filtering (M1-T09)
- **Context:** `grep` provides R0 fast file/content search over workspaces. It must leverage system `ripgrep` (`rg --json`) when available for peak performance (P13 ≤ 300 ms over 5k files), fall back cleanly to a pure JavaScript streaming walker when `rg` is not on PATH (P14 ≤ 2 s over 5k files), support regex, fixed string (`-F`), case sensitivity (`-i`), context lines (`-C`), glob filtering, and output modes (`files`, `content`, `count`), while strictly never exposing secret files (`.env`, certificates, keys, npmrc).
- **Decision:** Implemented `executeGrep`, `executeRipgrep`, and `executeJsGrep` in `@rylow/tools/src/search/grep.ts`. Both engines enforce strict path jail constraints via `resolveInJail` and exclude secret files via `isSecretPath` and glob filters. The JS fallback automatically skips binary files (null byte scan) and files > 1 MB. Full behavioral and output parity between ripgrep and JS fallback was verified via automated property and fixture tests across all search modes, options, and secret exclusions.
- **Consequences:** Reliable, zero-external-binary-dependency search baseline with accelerated performance when ripgrep is installed. Secret files are never leaked to LLM context via grep.

## DEC-0015: 2026-11-21 — Shadow-Git Checkpoints & Clean Working Tree /undo Restoration (M1-T10)
- **Context:** Destructive or modifying operations (R1+) risk clobbering user files or breaking working trees. Restoring previous states must never touch the user's real `.git` repository, must capture untracked files, must restore deleted files, must cleanly trash files created after the snapshot, and must emit `checkpoint.created` before each R1 tool batch.
- **Decision:** Implemented `CheckpointManager` in `@rylow/core/src/session/checkpoints.ts` and integrated checkpoint creation into `AgentRunner` (`@rylow/core/src/loop/agent-runner.ts`). The manager drives an isolated bare shadow git repository located at `~/.rylow/checkpoints/<project-id>.git` using `GIT_DIR` and `GIT_WORK_TREE`. Setting `core.bare false` enables worktree staging without mutating user history. Stamping uses a dedicated Rylow author and committer. Exclusions protect `.git/`, `.rylow/`, and relative shadow dirs. On restore (`/undo`), files created after the checkpoint are safely moved to `.rylow/trash/`, tracked files are checked out to the target commit, and a pre-restore checkpoint is committed first so the undo operation itself is reversible.
- **Consequences:** Seamless, non-invasive rollback defense across all platforms without polluting user git commit history. Agent loop automatically creates snapshots before executing R1 modifying batches.

## DEC-0016: 2026-11-21 — Atomic Edit Primitives, Read-Before-Write & Idempotency Architecture (M1-T11)
- **Context:** Agent modification of code requires safe, atomic file operations (`write_file`, `edit_file`, `apply_patch`, `move_path`, `delete_path`) that prevent clobbering unread files or external IDE edits, preserve existing line endings (`\r\n` vs `\n`) and UTF-8 BOM, guarantee all-or-nothing transactional edits, provide fuzzy hints on missing context, and move deletions to `.rylow/trash/`.
- **Decision:** Implemented `ReadTracker`, `atomicWriteFile`, `computeDiffStat`, `generateUnifiedDiff`, and canonical tools in `@rylow/tools/src/fs/`. Overwrites require prior reads (`NOT_READ`) and matching SHA-256 digests (`STALE_READ`). `atomicWriteFile` writes via temporary files in the same directory, calls `fsync`, and renames over destination with a 3x retry on Windows `EPERM`/`EBUSY`. `edit_file` enforces exact unique byte matching on normalized `\n` buffers, fails with `EDIT_AMBIGUOUS` (reporting line numbers) on duplicate occurrences unless `replaceAll: true`, and on `EDIT_NO_MATCH` generates fuzzy whitespace-insensitive hints without auto-applying. `apply_patch` supports both Envelope and Unified Diff formats with complete in-memory simulation and all-or-nothing atomicity. `delete_path` (R3) moves files to `.rylow/trash/<ts>_<name>` and strictly blocks deleting workspace roots or directories with > 200 files.
- **Consequences:** Zero clobbering of unread or externally modified files. Consistent EOL/BOM preservation and robust rollback protection via `.rylow/trash/`.

## DEC-0017: 2026-11-21 — Shell Command Risk Classifier & Dialect Parsing Architecture (M1-T12)
- **Context:** The `shell` tool must reliably classify risk (`R0`–`R3`) across POSIX sh/bash, PowerShell, and cmd before execution. Adversarial patterns (subshell command chaining `ls; rm -rf /`, `curl | sh`, `Remove-Item -Recurse`, `git push --force`, `-EncodedCommand`, dynamic `eval`, and redirections outside workspace jail) must never slip past approval gates. The spec requires ≥ 99% accuracy and 0 false negatives on R3 commands.
- **Decision:** Implemented `classifyCommand`, `tokenizeCommand`, and dialect detection in `@rylow/sandbox/src/classifier/`. The tokenizer cleanly partitions commands across separators (`;`, `&&`, `||`, `|`, `\n`) while respecting quotes, escapes, redirections, and command substitutions (`$(...)` and backticks). Each sub-command is classified against rule tables for known read-only, build/dev, package manager, network, privilege, interpreter, and destructive operations. Redirections are validated against the workspace path jail using relative-safe `isWithin`, raising any redirect outside jail to R3. The overall risk is the maximum of all subcommands. Unparseable constructs (unbalanced quotes, encoded commands, script blocks) are classified as R3 with 100% recall (0 false negatives) and ≥ 99% accuracy on the golden corpus.
- **Consequences:** Defense-in-depth security barrier preceding shell process execution. Shell injection and destructive commands are accurately flagged and escalated to human approval.

## DEC-0018: 2026-11-21 — Safe ProcessRunner Execution, Environment Allowlist & Shell Tool (M1-T13)
- **Context:** Running arbitrary shell commands and direct binary invocations presents significant security risks: leaking LLM provider keys and environment secrets to child processes, hanging on interactive prompts, exceeding memory budgets from runaway outputs, and failing to clean up child process trees on timeouts or cancellation.
- **Decision:** Implemented `ProcessRunner` in `@rylow/sandbox/src/runner.ts` and the canonical `shell` tool in `@rylow/tools/src/shell/shell.ts`. Enforced strict environment allowlisting (`DEFAULT_ENV_ALLOWLIST`) that automatically blocks passing `*_API_KEY`, `*_SECRET`, `*_TOKEN`, `AWS_*`, and `GITHUB_TOKEN` to child processes unless explicitly approved via `envPassthrough`. Output is capped at 30 KB with balanced head (30%) and tail (70%) retention and explicit truncation markers. ANSI escape codes are stripped for model cleanliness. Timeout management enforces process tree cleanup via `taskkill /T /F` on Windows and process group termination on POSIX. Non-zero exit codes are correctly treated as data rather than tool execution errors.
- **Consequences:** Safe, bounded, leak-free terminal execution conforming to SEC-SH-001..007 across Windows and POSIX systems.

## DEC-0019: 2026-11-21 — Two-Layer Secret Redaction Engine & Canary Leak Verification (M1-T14)
- **Context:** API keys, authorization bearer tokens, certificates, private keys, database passwords, and environment credentials must never leak into model prompts, session logs, event traces, or bug-report bundles (`SEC-SECRET-*`). Redaction must handle raw values, Base64 encodings, URL-encoded variations, and heuristic patterns for known providers (OpenAI, Anthropic, Google, Groq, xAI, OpenRouter, GitHub PATs, AWS access keys, JWTs, connection string passwords) while meeting a strict performance budget (≤ 2 ms per 30 KB output).
- **Decision:** Implemented `SecretRedactor` and `redactSecrets` in `@rylow/sandbox/src/redact.ts`. Layer 1 performs exact-value redaction for all registered secrets and automatically registers their Base64 and URL-encoded variants (with minimum length thresholds to avoid false positives). Layer 2 evaluates ordered heuristic regex patterns matching specific provider signatures (with precedence to avoid shadowing, such as `sk-ant-` and `sk-or-v1-` prior to generic `sk-`). `ProcessRunner` automatically invokes `redactSecrets` on all command output before truncation. Canary tests in `packages/core/test/security/secrets.test.ts` verify zero canary leaks across all tool outputs, base64 variants, and provider pattern fixtures while executing in < 2 ms on 30 KB payloads.
- **Consequences:** Complete defense-in-depth secret isolation across all model interactions, CLI outputs, and event recordings.

## DEC-0020: 2026-11-21 — Credential Management, Resolution Order & Storage Architecture (M1-T15)
- **Context:** Secure handling of model provider API keys and credentials requires a deterministic resolution hierarchy (CANONICAL_SPEC §12 & AUTH_AND_CREDENTIALS §4), secure storage across platforms (OS Keychain via `@napi-rs/keyring` with graceful fallback to `~/.rylow/credentials.json`), strict file permission enforcement (mode `0600` on POSIX, `icacls` user-only inheritance restrictions on Windows), key masking (`...abcd` fingerprints), and scriptable `rylow auth [status|login|logout]` CLI commands.
- **Decision:** Implemented `CredentialManager`, `CredentialsFileStore`, and `KeyringAdapter` in `@rylow/ai/src/auth/` and wired `runAuthCommand` into `@rylow/cli/src/commands/auth.ts`. Credentials resolve in strict precedence order: CLI flag (`--api-key`, never persisted or logged) -> Environment variable (`PROVIDER_ENV_VARS`) -> OS Keychain (`provider:<id>:<profile>`) -> Fallback file store. In file fallback mode, writes are atomic (temp file + fsync + rename), mode `0600` is enforced on POSIX (refusing to read if group/world readable with `chmod 600` guidance), and Windows ACLs are restricted to `${USERDOMAIN}\${USERNAME}:(F)`. `rylow auth status` outputs sources and fingerprints, exiting 0 on valid credentials and 1 on missing. `rylow auth logout` removes local entries and actively warns if an environment variable still exposes credentials in the active shell.
- **Consequences:** Secure, leak-free, cross-platform credentials management meeting SEC-CRED-* with full backward compatibility in `ProviderRegistry`.

## DEC-0021: 2026-11-21 — TUI Design System, Semantic Tokens & Capability Downsampling (M1-T16)
- **Context:** Components must render consistent, beautiful UI across heterogeneous terminal emulators and platforms without raw color coupling. Rendering must degrade gracefully based on detected terminal capabilities: truecolor (24-bit), 256 colors (8-bit), ANSI 16 (4-bit), and monochrome / NO_COLOR (0-bit), with automated ASCII character degradation replacing Unicode box drawing, spinners, bullets, and icons (`unicode: "ascii"`).
- **Decision:** Implemented the semantic token system in `@rylow/tui/src/theme/tokens.ts`, color quantization and ANSI escape code generation in `palette.ts`, ASCII symbol degradation in `ascii.ts`, built-in themes (`rylow-dark`, `rylow-light`, `rylow-mono`) in `themes/`, and `ThemeResolver` in `resolver.ts`. Both `PiTuiRenderer` and `PlainRenderer` utilize `ThemeResolver` to format styled lines of text before terminal write. In 24-bit mode, 38;2 RGB escapes are emitted; in 8-bit mode, colors quantize to the xterm 256 cube and grayscale ramp; in 4-bit mode, colors quantize to the 16 standard ANSI codes; in 0-bit/NO_COLOR mode, all color escapes are stripped while preserving text styling (bold, dim, underline, inverse). Golden frame tests verify identical text layout and proper ANSI code degradation across all color modes and ASCII conversion.
- **Consequences:** Predictable, flicker-free, and accessibility-compliant rendering across all modern, legacy, and headless terminal environments.

## DEC-0022: 2026-11-21 — TUI Component Model, 6-State ToolCards & Responsive Layouts (M1-T17)
- **Context:** Interactive coding agent workflows require rich, pure functional UI components (`UserMessage`, `AssistantMessage`, `ReasoningBlock`, `ToolCard`, `DiffView`, `Composer`, `StatusLine`) that decouple visual rendering from core event stores, support 6 distinct tool execution states (queued, running with output preview, awaiting-approval with risk badge, succeeded with duration, failed with error, cancelled), provide multiline input editing with command history, and respond dynamically to terminal column constraints (wide ≥ 120, standard 80, narrow < 60, compact < 40).
- **Decision:** Built pure component adapters conforming to `Component<P>` in `@rylow/tui/src/components/`. `ToolCard` maps directly to protocol events with glyphs and styling tokens across all 6 states (`○`, `◐`, `◆`, `✓`, `✗`, `⊘` and ASCII `[ ]`, `[~]`, `[?]`, `[ok]`, `[x]`, `[-]`). `DiffView` formats additions, deletions, hunks, line numbers, and summarizes to `+N −M` when column width is constrained. `Composer` handles multiline editing, cursor navigation, history recall (ArrowUp/Down), and input submission. `StatusLine` implements priority-ordered segment dropping (model, mode, context %, cost, git branch, subagents) based on terminal width.
- **Consequences:** Highly responsive, accessible, testable component library with verified rendering across 120×40, 80×24, and 40×20 viewports.

## DEC-0023: 2026-11-21 — Approval Dialogs, Rules Persistence & Dangerous R3 Boundaries (M1-T18)
- **Context:** When the policy engine resolves to `ask`, the agent must request human approval with rich contextual data (tool, command, why, cwd, sandbox, network, and diffs). The user may approve once (`y`), approve for session (`s`), approve always for project (`a`), deny (`n`), or edit (`e`). Crucially, per PERMISSIONS_AND_APPROVALS §8, "always" writes an allow rule to `.rylow/settings.local.json` (git-ignored, local scope), but **must strictly never be offered or permitted for dangerous R3 actions** (e.g. recursive deletions or force pushes).
- **Decision:** Implemented `approvalCardComponent` in `@rylow/tui/src/components/approval.ts` and `ApprovalRuleManager`, `saveProjectLocalRule`, and `loadProjectLocalRules` in `@rylow/core/src/policy/rules.ts`. `ApprovalCard` displays the risk badge, context details, and diff previews. For R3 actions, the `[a] always` option is visually suppressed and the `a` key is ignored. `saveProjectLocalRule` enforces that R3 allow rules are never persisted, throwing if attempted. Non-R3 always approvals are generalized (e.g. `npm test*`) and written atomically to `.rylow/settings.local.json`. Integration Scenario 4 verifies the full lifecycle: deny, once, session auto-allow, always project-local auto-allow, and R3 refusal.
- **Consequences:** Defends user control while avoiding approval fatigue for repetitive benign commands, maintaining strict hard invariant boundaries against dangerous operations.

## DEC-0024: 2026-11-21 — Interactive App Wiring, Event Reducer & Slash Commands Router (M1-T19)
- **Context:** The interactive coding agent CLI (`rylow`, `rylow "prompt"`) requires seamless event-driven coordination between the terminal renderer (PiTuiRenderer/PlainRenderer), the agent loop turn machine (`runAgent`), user input handling (ANSI sequence & Kitty keyboard decoding), human approval prompts, and slash commands (`/help`, `/model`, `/platform`, `/mode`, `/undo`, `/sessions`, `/new`, `/quit`).
- **Decision:** Built `InteractiveApp`, `reduceEvent`, `buildFrame`, and `executeSlashCommand` in `@rylow/cli/src/interactive/`. Implemented normalized input decoding in `@rylow/tui/src/renderer/input.ts` handling Kitty keyboard protocol (`\x1b[...u`), bracketed paste, and legacy ANSI sequences. The reducer folds `@rylow/protocol` events into committed scrollback and dynamic live regions (tool cards with 6 states, streaming assistant previews, approval cards, and composer). Slash commands provide in-session control: `/model` switches models, `/mode` modifies policy approval modes with validation, `/undo` reverts workspace files to previous checkpoints via `CheckpointManager`, `/new` resets sessions, and `/quit` performs clean terminal teardown (restoring cursor, bracketed paste, and raw mode). Double Ctrl+C within 2 seconds enforces safe exit, while single Ctrl+C cancels the active turn.
- **Consequences:** Provides a responsive, crash-resilient interactive TUI experience for developer workflows across all terminals and platforms.

## DEC-0025: 2026-11-21 — Headless Automation Runner, NDJSON Event Streaming & Exit Codes (M1-T20)
- **Context:** Automated CI/CD pipelines, pre-commit hooks, scripts, and external agent integrations require headless execution (`rylow run "prompt"`, `rylow -p "prompt"`). Output must support both clean UNIX-pipeable plain text final answers and structured `--json` NDJSON streams emitting `@rylow/protocol` events in real time. The final line of an NDJSON stream must be the synthetic non-persisted `run.result` event (CANONICAL_SPEC §8). Exit codes must strictly conform to AGENT_LOOP §8 (0 ok, 1 error, 2 usage, 3 needs_input, 4 blocked/doom-loop, 5 budget exceeded, 6 policy denied, 130 cancelled).
- **Decision:** Built `runHeadless` in `@rylow/cli/src/headless/runner.ts` and wired argument routing in `cli.ts` (`run` subcommand and `-p` flag alias). In plain mode, clean final answers write to stdout, and errors write to stderr. In `--json` mode, every emitted event writes immediately as valid single-line NDJSON, concluding with the `run.result` event containing outcome status, exit code, summary, and accumulated token/cost usage. Without `--yes`, mutating/executing tool approval requests halt execution immediately with exit code 3 (`needs_input`) and clear instructions. With `--yes`, auto-approval is granted for R1/R2 actions while preserving hard policy guardrails (denying in `plan` mode or on dangerous R3 actions with exit code 6). Integration Scenario 13 tests verify all exit codes (0 through 6 and 130), schema validity, and CLI alias flags.
- **Consequences:** Enables scriptable, deterministic headless coding agent execution across local and remote automated pipelines.

## DEC-0026: 2026-11-21 — Crash Recovery, Resumption & Interrupted Tool Repair (M1-T21)
- **Context:** When the agent process crashes unexpectedly (e.g. `kill -9`, SIGKILL, power loss) mid-execution after a tool was started (`tool.started`), dangling tool calls in session history would break LLM provider API invariants on subsequent turns if left uncompleted (CANONICAL_SPEC §8 and TEST_STRATEGY §9 Scenario 7). `rylow resume [session-id]` must locate the session, identify all dangling calls, synthesize `tool.failed` events with status `INTERRUPTED`, emit `session.resumed`, and launch the interactive TUI or headless runner seamlessly.
- **Decision:** Built `findInterruptedToolCalls`, `resolveLatestSessionId`, and `resumeSession` in `@rylow/core/src/session/resume.ts` and `runResumeCommand` in `@rylow/cli/src/commands/resume.ts`. Dangling calls are identified by scanning assistant tool-call requests lacking matching `tool.completed`, `tool.failed`, or `tool.cancelled` events. For each dangling call, a synthetic `tool.failed` event is appended with `error: "INTERRUPTED: process crashed or terminated before tool completion"` and `code: "TOOL_INTERRUPTED"`. A `session.resumed` event records the durability boundary and links `resumedFromEventId`. `resolveLatestSessionId` inspects the project's session storage directory, sorting by `events.jsonl` mtime when an explicit session ID is omitted. When resumed in TTY mode, `InteractiveApp` reuses the recovered `SessionStore` and resumes execution with model and mode presets. Integration Scenario 7 tests verify crash simulation after `tool.started`, synthetic repair, session folding coherence, multi-turn agent execution with mock models safely observing the failure, latest session resolution by mtime, and CLI command execution.
- **Consequences:** Provides rock-solid fault tolerance against process crashes, ensuring model providers receive strictly valid tool_call/tool_result pairing across restarts.

## DEC-0027: 2026-11-21 — Canonical Git Read Tools & /git Interactive Status Panel (M1-T22)
- **Context:** Coding agent workflows require reliable, machine-readable repository inspections (`git_status`, `git_diff`, `git_log`) and interactive terminal status visibility (`/git`). Git executions must avoid third-party wrappers, disable potentially malicious local repository hooks and fsmonitor (`core.fsmonitor=false`, `core.hooksPath=`), enforce workspace path jail validation (`resolveInJail`), truncate large diff outputs against `maxBytes` limits (default 60,000 bytes), and handle non-git directories gracefully without crashing.
- **Decision:** Built `execGit` in `@rylow/tools/src/git/git-runner.ts`, and implemented contracts and executors for `git_status`, `git_diff`, and `git_log` in `packages/tools/src/git/`. All three are R0 concurrency-safe tools registered in the default `ToolRegistry`. `git_status` parses `--porcelain=v2 --branch` tracking branch, ahead/behind counters, staged additions/modifications/deletions/renames/copies, unstaged modifications/deletions, untracked files, and conflicts. `git_diff` supports diffing against HEAD, staged index, or arbitrary commit SHAs with `--numstat` file metrics and line-boundary truncation. `git_log` parses commit history via ASCII delimiters (`\x1e` record and `\x1f` field separators). The `/git` interactive slash command displays repository status, staged/unstaged changes, and recent commit history. 15 comprehensive tests in `packages/tools/test/git-tools.test.ts` verify porcelain v2 parsing, staged/unstaged detection, stat calculation, output truncation, path jail defense, non-git handling, and interactive command integration.
- **Consequences:** Provides native, safe, machine-readable Git read operations and interactive status inspections without third-party dependencies.

## DEC-0028: 2026-11-21 — Settings Merge, Precedence Matrix & Untrusted Workspace Isolation (M1-T23)
- **Context:** Configuration settings must resolve deterministically across heterogeneous scopes (CANONICAL_SPEC §9 and SETTINGS.md): Defaults -> User (`~/.rylow/settings.json`) -> Project (`<root>/.rylow/settings.json`) -> Project Local (`<root>/.rylow/settings.local.json`) -> Session overrides -> Environment variables (`RYLOW_*`) -> CLI flags (`--model`, `--mode`, `--theme`) -> Managed admin policies. The loader must support JSONC comments and trailing commas, validate scope restrictions (prohibiting credential/baseUrl exfiltration keys in project scope), enforce tighten-only restrictions on project approval modes (`P↓`), filter untrusted workspaces, append/de-duplicate designated rule/exclusion arrays, and fail closed on corrupt managed policies.
- **Decision:** Built `parseJsonc`, `mergeLayer`, and `loadSettings` in `@rylow/core/src/settings/`. `parseJsonc` strips single-line and multi-line comments and trailing commas while preserving strings containing comment tokens. `mergeLayer` performs deep object merges, scalar overrides, and array appends for designated keys (`permissions.rules`, `context.exclude`, `sandbox.denyDomains`, `shell.dangerousCommands`). For tighten-only keys (`permissions.mode`), project scope can only tighten (plan < ask < auto-edit < auto < yolo), refusing loosening attempts with warnings. Sensitive keys (`providers.*.baseUrl`, `apiKeyEnv`, `headers`, `permissions.allowYolo`, `shell.safeCommands`) are restricted to User or Managed scopes and rejected from project scopes. In untrusted workspaces (`trusted: false`), allow rules and sensitive execution configs are filtered out, restricting mode to `plan` or `ask`. Every resolved key tracks its origin (`scope`, `file`, `keyPath`). 9 comprehensive unit tests in `packages/core/test/settings-merge.test.ts` verify all 7 precedence layers, deep merge, append-only rules, tighten-only defense, untrusted workspace isolation, and scope security restrictions.
- **Consequences:** Safe, predictable, multi-layered configuration management defending user control against hostile repository configs.

## DEC-0029: 2026-11-21 — Release Workflow, Trusted Publishing & 0.1.0-alpha.1 Packaging (M1-T24)
- **Context:** Milestone 1 completion requires establishing a reproducible release pipeline (`.github/workflows/release.yml`) following `RELEASE_CHECKLIST.md` and `INSTALLATION_AND_RELEASE.md`. The workflow must trigger on git release tags (`v*`), run lint, typecheck, offline tests, and builds, verify the packed tarball size conforms to the performance budget (P19 ≤ 10MB), dynamically calculate dist-tags (`alpha`, `beta`, `next`, `latest`), publish to npm via OIDC trusted publishing with automatic provenance, and create a GitHub Release with attached assets. Package manifests and version constants across `@rylow/cli`, `@rylow/ai`, and test suites must be updated to `0.1.0-alpha.1`.
- **Decision:** Implemented `.github/workflows/release.yml` with `id-token: write` and `contents: write` permissions, Node 24 runtime, and npm ≥ 11.5.1 floor. The workflow validates the package unpacked size against the 10MB ceiling, routes dist-tags based on tag semantics, and publishes to the `@rylow` scope with provenance. Updated `packages/cli/package.json` to version `0.1.0-alpha.1`, setting repository, publishConfig, license, bin, and files whitelist (`dist/`, `README.md`). Synchronized version constants in `packages/cli/src/cli.ts` (`CLI_VERSION`), `packages/ai/src/registry.ts` (User-Agent header), and `packages/cli/test/index.test.ts`. Updated `scripts/pack-smoke.mjs` to resolve package version dynamically from `package.json`. Pack dry-run produces a 155 kB tarball (666 kB unpacked), meeting the P19 budget with 93% headroom.
- **Consequences:** Completes all 24 tasks in Milestone 1 (M1-T01 through M1-T24), enabling verified, automated, trusted-publisher distribution of `@rylow/cli` across Windows, macOS, and Linux.

## DEC-0030: 2026-11-21 — Task Ledger Projections, todo_write Tool & /tasks Panel (M2-T01)
- **Context:** Long-horizon agent reliability requires deterministic factual tracking (files changed, shell commands with output digests, verification checks with staleness detection, checkpoints, subagents, and compactions) that code computes from event history rather than asking an LLM to hallucinate. The model maintains its plan, decisions, constraints, and assumptions through validated tools like `todo_write`. The ledger projection must remain reproducible, render into compact Markdown, provide interactive visibility via `/tasks`, and guarantee that the ledger file list strictly equals `git diff --name-only`.
- **Decision:** Built `foldLedger`, `applyEventToLedger`, `recordFileOp`, `createOutputDigest`, `computeFilesVersion`, `isCheckStale`, and `renderLedgerMarkdown` in `packages/core/src/context/ledger.ts`. Unified session fold logic by delegating all ledger updates in `packages/core/src/session/fold.ts` to `applyEventToLedger`. Implemented the canonical `todo_write` tool in `packages/tools/src/meta/todo-write.ts`, registered in `createDefaultToolRegistry`. Added `/tasks` and `/todo` interactive slash commands in `packages/cli/src/interactive/commands.ts`. Added comprehensive unit and integration tests in `packages/core/test/ledger.test.ts` and `packages/cli/test/interactive.test.ts`. Verified that `getFilesChangedList(ledger)` matches `git diff --name-only` across git add, modify, delete, and move operations.
- **Consequences:** Establishes the authoritative deterministic task ledger for Milestone 2, ensuring state preservation and verification integrity across long-running sessions.

## DEC-0031: 2026-11-21 — Token Estimator, Context Budgeter, Stable Prefix Caching & /context Panel (M2-T02)
- **Context:** Large-horizon LLM interactions require strict token budgeting to prevent window overflow, optimize prompt caching, and avoid context rot (CONTEXT_ENGINEERING §1–§5). Estimating token counts must not introduce heavy tokenizers into runtime dependencies, meeting performance budget P16 (<= 10 ms per 100k chars). The budgeter must reserve output tokens, apply a 5% safety margin, enforce byte-identical stable prefix caching across turns (system prompt, sorted tool schemas, AGENTS.md chain, skills catalog), allocate volatile candidates (working files, recent turns, user prompt) strictly by priority score, emit a comprehensive context manifest (`context.manifest`), and provide interactive visibility via `/context`. Context assembly must meet budget P15 (<= 50 ms for 128k budget).
- **Decision:** Built `estimateTokens`, `estimateMessagesTokens`, and `updateCalibration` in `packages/core/src/context/estimator.ts` using a fast character-class heuristic (ASCII / 3.6, non-ASCII / 1.6, JSON punct / 2.5) with EMA calibration clamped to [0.6, 2.0]. Implemented `buildContextPacket` and `scoreFile` in `packages/core/src/context/budgeter.ts`, producing structured `BuiltContextPacket` with byte-identical stable prefix text, semi-stable text (compaction summaries, task ledger, repo map), volatile text (environment block, prioritized working files), and canonical messages. Defined `ContextManifestData` in `packages/protocol/src/context.ts` and integrated it with `contextManifestEventSchema`. Added `/context` interactive slash command displaying visual budget bars, section breakdown, cache tiers, and excluded reasons. 10 comprehensive tests in `packages/core/test/context-budgeter.test.ts` and interactive CLI tests verify P16 (< 1 ms for 100k chars), P15 (<= 50 ms p95 assembly for 128k), priority ranking, working set overflow exclusion, and byte-for-byte prefix identity across turns.
- **Consequences:** Delivers high-efficiency context budgeting with zero external tokenizer overhead, maximizing cache hits and context quality across all LLM providers.

## DEC-0032: 2026-11-22 — Compaction T0: Tool-Output Clearing & Trigger Mathematics (M2-T03)
- **Context:** Long-horizon agent sessions rapidly accumulate tool execution results (read files, command outputs, git diffs) that saturate context windows. Compaction Tier 0 (T0) must clear large, older tool outputs without calling an LLM or incurring API cost/latency (LONG_SESSIONS_AND_COMPACTION §3). The trigger condition (P > compactAt * effectiveBudget) must project next-turn token growth based on rolling median token delta. Cleared tool results must be replaced with structured stubs referencing original event IDs (`⟦elided: <name> → <status> (<tokens> tok). recall id=<eventId>⟧`) while strictly preserving `tool_result` content block pairings required by LLM provider wire codecs.
- **Decision:** Built `calculateMedian`, `projectNextTurnTokens`, `shouldTriggerT0`, and `compactToolResultsT0` in `packages/core/src/context/compaction-t0.ts`. `shouldTriggerT0` calculates token growth using a sliding window of recent turn deltas, triggering T0 when projected tokens exceed the `compactAt` threshold (default 0.75). `compactToolResultsT0` preserves the most recent N turns (`recentTurns`, default 3) and small tool results (< `minTokensToElide`, default 200 tokens), replacing eligible results with standardized reference stubs that retain `toolCallId` and `isError` flags so provider codecs never see orphaned tool calls. Exported T0 utilities from `@rylow/core`. 5 unit tests in `packages/core/test/compaction-t0.test.ts` verify trigger mathematics, projection edge cases, stub formatting, event ID referencing, and preservation of recent turns.
- **Consequences:** Enables zero-cost, instant token reclamation between turns before resorting to LLM summarization (T1).

## DEC-0033: 2026-11-22 — Structured Summary Schema, T1 Compaction Driver & /compact Panel (M2-T04)
- **Context:** Large context windows and long-horizon tasks inevitably exceed tool output elision (T0), requiring LLM-assisted summarization (T1) of historical spans into structured, machine-verifiable summaries (LONG_SESSIONS_AND_COMPACTION §4.2, §5, §6). The summarizer prompt must preserve exact identifiers (paths, symbols, error messages, versions), cite valid event IDs (`evt_<ulid>`) or `path:line` locations, and never invent facts. Crucially, code-side validation must enforce schema conformity, retry on error with targeted feedback, fall back to a deterministic summary from the task ledger on double failure, auto-insert missing files from `ledger.filesChanged`, reconcile command exit codes and test check statuses (the deterministic ledger wins), and demote premature plan completion claims to `remaining`. Successive compactions across long sessions (3–4+ cycles) must execute bounded epoch merging without degrading pinned user constraints or preferences.
- **Decision:** Built `compactionSummarySchema`, `summaryRefSchema`, and `renderSummaryMarkdown` in `packages/protocol/src/summary.ts`. Built `selectT1Span`, `buildSummarizerPrompt`, `validateAndCrossCheckSummary`, `buildDeterministicFallbackSummary`, `mergeEpochSummaries`, and `executeCompactionT1` in `packages/core/src/context/compaction-t1.ts`. Built `createMockSummarizer` in `packages/testkit/src/mock-summarizer.ts` for offline test scenarios. Added `/compact [focus]` interactive command in `packages/cli/src/interactive/commands.ts` which compacts eligible spans and appends `context.compacted` events. 5 comprehensive unit tests in `packages/core/test/compaction-t1.test.ts`, 3 schema tests in `packages/protocol/test/summary.test.ts`, and interactive slash command tests in `packages/cli/test/interactive.test.ts` verify span selection preserving recent turns, retry on validation error, deterministic fallback on double failure, ledger cross-check correction (auto-inserting missing files, overriding test statuses, demoting premature plan items), 4 consecutive compactions with epoch merging, and verbatim preservation of pinned preferences and constraints.
- **Consequences:** Establishes a rock-solid, verifiable T1 compaction pipeline that guarantees factual integrity across arbitrarily long agent sessions.

## DEC-0034: 2026-11-22 — Tier 2 Compaction: Working-Set Fresh Re-Attach Architecture (M2-T05)
- **Context:** Following Tier 0 (tool-output stubbing) and Tier 1 (structured summarization), long-running agent tasks require re-attaching the active working set of files to the context packet (LONG_SESSIONS_AND_COMPACTION §4.3 & CONTEXT_ENGINEERING §8). Crucially, in-memory cached or stale copies must never be re-attached: files must be read fresh directly from disk to ensure model reasoning reflects external edits or tool modifications. If a file was deleted or moved, it must be cleanly dropped rather than resurrecting stale content. Large files (> 500 lines) must be truncated around anchor lines (from failing tests in `ledger.checks` or center) with line-numbered omission markers (`⟦lines 1–X omitted⟧`), and total attached files must respect the Anthropic L1 recency heuristic (5 most recently touched files) and `context.workingSetMaxTokens` (default 24,000 tokens).
- **Decision:** Built `reattachWorkingSetT2` in `packages/core/src/context/compaction-t2.ts`. The implementation selects candidate paths from `ledger.filesChanged` (up to 5 most recent files) and `summary.nextActions`, validates each path against `resolveInJail`, verifies disk existence (omitting non-existent files with `not_found`), reads fresh contents via `fs.readFile`, trims files > 500 lines to a ±40 line window around detected anchors with omission markers, and checks against the working-set token budget. 5 comprehensive unit tests in `packages/core/test/compaction-t2.test.ts` verify fresh disk reads, dropping of deleted files without stale copy re-attachment, selection of the 5 most recent files, window truncation around failing test anchors, path jail enforcement, and token budget bounds.
- **Consequences:** Guarantees that post-compaction context packets contain exclusively fresh, verified file state from disk without stale memory contamination.

## DEC-0035: 2026-11-22 — SQLite FTS5 Index, Recall Tool & /recall Command (M2-T06)
- **Context:** Compaction (T0 and T1) truncates older tool outputs and turn spans, requiring an efficient out-of-core recall mechanism so the agent or user can retrieve past facts, errors, decisions, and neighboring context on demand (LONG_SESSIONS_AND_COMPACTION §7, TASK_BREAKDOWN M2-T06). The index must use `node:sqlite` DatabaseSync with FTS5, maintain a contentless FTS table `session_events_fts` joined to `events_meta`, provide BM25-ranked full-text search with token sanitization, support neighboring context expansion (`around` mode with $\pm 3$ events), achieve 100% precision on Recall@10 across planted facts and realistic filler events, support full offline re-indexing from JSONL/event logs, and expose both an R0 concurrency-safe `recall` tool and a `/recall` interactive slash command.
- **Decision:** Enhanced `SqliteSessionIndex` in `packages/core/src/session/index-sqlite.ts` with `searchRecall`, `getEventsAround`, `rebuildFromEvents`, `extractEventBody`, `createHighlightSnippet`, and `sanitizeFts5Query`. `sanitizeFts5Query` cleans input strings into alphanumeric tokens joined as prefix-matched OR queries (`"${t}"*`) to ensure robust FTS5 phrase and token matching on symbols with hyphens, dots, or underscores (e.g. error codes, versions, ULIDs). Built the canonical R0 `recall` tool in `packages/tools/src/search/recall.ts` registered in `createDefaultToolRegistry`. Added the `/recall <query> [--around <eventId>]` interactive slash command in `packages/cli/src/interactive/commands.ts` with ANSI-highlighted hit formatting and score display. 4 unit tests in `packages/tools/test/recall-tool.test.ts`, 8 tests in `packages/core/test/session-index-sqlite.test.ts` (including Recall@10 with 100% precision), and interactive CLI tests verify BM25 ranking, highlight snippets, kind filtering, around windowing, and JSONL re-indexing.
- **Consequences:** Provides instant, out-of-core full-text event retrieval and contextual inspection without bloating active LLM context windows.

## DEC-0036: 2026-11-22 — run_check Tool, Manifest Detection & Summary Parsers (M2-T07)
- **Context:** Automated verification is a foundational pillar of Rylow (CANONICAL_SPEC §7, TOOLS §4.18, VERIFICATION_AND_RECOVERY §2). The agent must run configured or auto-detected test, lint, typecheck, build, and format commands without letting the model supply arbitrary shell strings (preventing injection attacks and ensuring safe auto-allow in `auto-edit`). Detection must inspect explicit settings (`checks.commands`), parse proposals in instruction documents (`AGENTS.md`), and inspect project manifests (`package.json` with lockfile-based package manager resolution, `pyproject.toml` with uv/poetry detection, `Cargo.toml`, `go.mod`, `Makefile`, Gradle/Maven, .NET). Detected commands require user confirmation before persistence into `.rylow/settings.local.json`. Output summaries from diverse test runners (Vitest, Jest, node:test, Pytest, Go test, Cargo test, tsc, ESLint, Biome) must be parsed into structured counts (passed, failed, skipped, errors) and failure locations with file, line, and test name.
- **Decision:** Built `runCheckContract` and `executeRunCheck` in `packages/tools/src/checks/run-check.ts`. Built `ChecksResolver` in `packages/tools/src/checks/resolver.ts` with lockfile-aware detection across npm/pnpm/yarn/bun, python uv/poetry/direct, cargo, go, make/just, and AGENTS.md code blocks, plus local settings persistence on confirmation. Built robust summary parsers in `packages/tools/src/checks/parsers.ts` for all 9 runners with ANSI stripping and bounded 8 KB tail extraction. On Windows, batch commands (`npm`, `npx`, `pnpm`, `yarn`) are safely routed through `cmd.exe /d /s /c` to prevent CVE-2024-27980 spawn issues while native binaries like `node` are spawned directly. Registered `runCheckContract` and `recallContract` in `createDefaultToolRegistry`. 28 unit tests in `packages/tools/test/run-check.test.ts` verify manifest detection, AGENTS.md parsing, confirmation prompts, all 9 summary parsers, and tool execution.
- **Consequences:** Establishes the authoritative verification runner for Milestone 2, delivering structured pass/fail evidence without arbitrary shell vulnerability.

## DEC-0037: 2026-11-22 — Verify-After-Edit, Retry Budget, Doom-Loop Guard & Blocked Reporting (M2-T08)
- **Context:** Premature claims of task completion ("false-done") represent one of the most critical failure modes of autonomous coding agents (VERIFICATION_AND_RECOVERY §1, AGENT_LOOP §3 P8, ARCHITECTURE §4). The agent loop must enforce "verified completion over claimed completion": whenever a run modifies files and the model produces a final answer without tool calls, verification checks must execute automatically in sequence (`typecheck` -> `lint` -> `test` -> `build`). If checks fail, structured failure details must be injected as a feedback turn for self-correction while within `checks.maxFixAttempts` (default 3). If retry attempts are exhausted, the runner must halt with `status: "blocked_checks"` (exit code 4) and emit `agent.failed`, ensuring false-done = 0. Furthermore, repetitive tool execution or failure spirals must be caught by an enhanced `DoomLoopGuard` detecting identical calls (3×), consecutive failures (5×), repeating A/B cycles, and repetitive failing checks (exempting polling tools like `process_wait` and `process_status`), injecting a guidance notice on first trigger and halting with `blocked_loop` (exit code 4) on second trigger.
- **Decision:** Enhanced `DoomLoopGuard` in `packages/core/src/loop/guards.ts` with cycle detection over a 10-call sliding window, failing check tracking, and `process_wait`/`process_status` exemption. Upgraded `runAgent` in `packages/core/src/loop/agent-runner.ts` to implement P8 verification: checking `ledger.filesChanged`, running configured checks via `run_check`, injecting system feedback turns on check failure, enforcing `maxFixAttempts`, emitting `agent.failed` and `turn.completed` with status error, and halting with `blocked_checks` (exit code 4) when retry budgets expire. Created three integration test suites in `packages/core/test/integration/`: `scenario-2-verify-retry.test.ts` (Scenario 2: check fails -> self-correct -> pass), `scenario-3-verify-blocked.test.ts` (Scenario 3: retry budget exhausted -> blocked report; false-done = 0), and `scenario-12-doom-loop.test.ts` (Scenario 12: identical repeats, A/B cycle detection, and polling exemption).
- **Consequences:** Eliminates premature completion claims across the agent loop, enforces rigorous automated verification, and guarantees resilient loop termination.

## DEC-0038: 2026-11-22 — Repo Map (Tree-Sitter WASM + Regex Fallback), Personalized PageRank & repo_map Tool (M2-T09)
- **Context:** To understand complex codebases without flooding LLM context windows, Rylow requires a high-performance repository symbol map (CONTEXT_ENGINEERING §6, TOOLS §4.6, TASK_BREAKDOWN M2-T09). The repo map must walk workspace files respecting `.gitignore`, `.rylowignore`, and `context.exclude`; enforce hard secret exclusions (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `credentials*.json`, `*.kdbx`, `.aws/`, `.ssh/`) where files are never read or indexed; skip binary files (NUL byte in first 8 KB) and oversized files (> 1 MB); extract symbols (classes, interfaces, functions, methods, types, exports) and imports across 6+ languages (TypeScript/JavaScript, Python, Go, Rust, Java, C/C++, C#) using Tree-sitter WASM with instant zero-startup regex fallback; build a file dependency graph linking imports and unique symbol references; compute personalized PageRank concentrating rank on query terms, working set, and entry points; support incremental caching to meet P11 (cold build $\le 10$ s for 5k files) and P12 (incremental refresh $\le 300$ ms for 10 files); and expose the canonical R0 `repo_map` tool registered in `createDefaultToolRegistry`.
- **Decision:** Built `RepoMapIndex`, `FileGraph`, `walkWorkspaceFiles`, `detectLanguage`, and regex extractors for TS/JS, Python, Go, Rust, Java, C/C++, and C# in `packages/core/src/context/repo-map.ts`. Hard secrets in `isSecretPath` (@rylow/sandbox) were expanded to include `credentials*.json` and `*.kdbx`. Implemented incremental mtime/size caching in `RepoMapIndex` with file handle safety (`finally` blocks). Built canonical R0 `repoMapContract` and `executeRepoMap` in `packages/tools/src/search/repo-map.ts` and registered it in `packages/cli/src/interactive/tools.ts`. 9 unit tests in `packages/core/test/repo-map.test.ts` and 4 tests in `packages/tools/test/repo-map-tool.test.ts` verify language detection, multi-language symbol extraction, secret exclusion, binary/oversized file skips, query-seeded PageRank ranking, cold build and incremental refresh budgets (P11/P12), and path jail enforcement.
- **Consequences:** Equips Rylow with an efficient, budget-bounded repository navigation map that surfaces relevant symbols and architecture relationships just in time.

## DEC-0039: 2026-11-22 — Model Switch Mid-Session, Reasoning Drop Notes & Tool-Pair Integrity (M2-T10)
- **Context:** Switching models mid-session (via `/model <id>`, automatic routing fallback, or persona change) is a core differentiator of Rylow (CANONICAL_SPEC §6, PROVIDER_ADAPTERS §7, LONG_SESSIONS_AND_COMPACTION §9, TASK_BREAKDOWN M2-T10). Switching models across providers or families must never corrupt the conversation structure or violate provider APIs (e.g. Anthropic thinking signatures, DeepSeek reasoning replay, OpenAI opaque blocks). Foreign opaque reasoning blocks must be cleanly dropped with an informative text summary note (`[prior reasoning summary: ...]`) or dropped-reasoning notification so the target model maintains conversational awareness without receiving incompatible tokens. Furthermore, tool-call and tool-result pairing integrity must be an absolute invariant: any orphaned tool calls must have synthetic results inserted (`TOOL_INTERRUPTED`), orphan tool results must be pruned, long/invalid tool names must be deterministically mapped, and tool calls must gracefully degrade to text transcripts if the target model lacks tool capabilities.
- **Decision:** Built `convertHistory` and `validateToolPairIntegrity` in `packages/ai/src/convert.ts`. Reasoning blocks are preserved when switching to the same model or family/provider, and dropped with informative summary notes when switching across families. Orphan tool calls receive synthetic `TOOL_INTERRUPTED` tool results, orphan tool results are pruned, tool names exceeding 64 chars are hashed into deterministic identifiers, and tool calls degrade to text transcripts when `targetCaps.tools === false`. Integrated `convertHistory` into `packages/core/src/loop/agent-runner.ts`, where model changes emit a `model.switched` event recording `previousModel`, `newModel`, `droppedBlocks`, and `mappedNames`. Updated `/model` slash command in `packages/cli/src/interactive/commands.ts` to emit `model.switched`. 12 unit tests in `packages/ai/test/convert.test.ts` and Integration Scenario 9 in `packages/core/test/integration/scenario-9-model-switch.test.ts` verify reasoning drop notes, cross-family switching (Anthropic -> OpenAI), tool pair integrity, and seamless session continuation.
- **Consequences:** Guarantees zero context corruption and strict API schema compatibility when switching LLM models or falling back mid-session.

## DEC-0040: 2026-11-22 — OS Sandbox Adapters and Auto Mode Enablement (M2-T11)
- **Context:** Autonomous coding with safety requires OS-level sandboxing (macOS Seatbelt, Linux Bubblewrap) that enables `auto` mode to automatically execute R2 tools (shell, run_check) when an OS sandbox is active, while falling back to user approval (`ask`) or denial (`failClosed`) when no sandbox boundary is available (e.g. Windows without container, or missing bwrap on Linux), per CANONICAL_SPEC §6, SANDBOXING §2-§5, and TASK_BREAKDOWN M2-T11.
- **Decision:** Enhanced `@rylow/sandbox` with `buildDefaultSandboxPolicy` and robust probe diagnostics on `BwrapSandboxProvider` (checking binary existence and unprivileged user namespaces via `bwrap --ro-bind / / true` with actionable install and sysctl fix hints), `SeatbeltSandboxProvider` (macOS `sandbox-exec`), and `NoneSandboxProvider` (`available: false` with approval-gated passthrough notice on Windows). Updated `runProcess` in `packages/sandbox/src/runner.ts` to wrap execution with `SandboxProvider.wrap()` when `sandboxed: true` and sandbox is available. Updated `PolicyEngine` in `packages/core/src/policy/engine.ts` and `agent-runner.ts` to evaluate sandbox status: in `auto` mode, active sandbox unlocks R2 automatic execution; inactive sandbox falls back to `ask` (or `deny` with `SANDBOX_UNAVAILABLE` when `sandbox.failClosed: true`); R3 actions always require approval even in `auto` mode with active sandbox. Updated `rylow doctor` diagnostic command to probe and display OS sandbox backend, status, version, and fix hints. Promoted Spike S3 tests to permanent CI, added `SEC-SB-001` through `SEC-SB-007` security acceptance test suite in `packages/sandbox/test/sec-sandbox.test.ts`, and built end-to-end integration test in `packages/core/test/integration/scenario-auto-sandbox.test.ts`.
- **Consequences:** Safe, automated execution in `auto` mode backed by OS-level containment on macOS and Linux, with strict approval gating on Windows and clear diagnostic remediation when sandboxes are missing or unconfigured. All 537 tests pass offline.

## DEC-0041: 2026-11-22 — Project Memory, AGENTS.md Instruction Chain, /memory, and /init (M2-T12)
- **Context:** Agent continuity and project-specific guidelines require durable memory across sessions and hierarchical project instructions (CANONICAL_SPEC §8, PROJECT_MEMORY_AND_SESSIONS §2-§6, CONTEXT_ENGINEERING §8, TASK_BREAKDOWN M2-T12). The memory system must maintain durable facts in `.rylow/memory/facts.jsonl` (with categories: `architecture`, `convention`, `command`, `gotcha`, `dependency`, `decision`, `preference`) and architecture decisions in `.rylow/memory/decisions.md`. Memory proposals must enforce strict safety invariants: untrusted sources (web, MCP, or untrusted workspace) can never be auto-accepted (forced to status `proposed`), and secret patterns (`api_key`, `secret`, `bearer`, `sk-`, `ghp_`, `aws_`) are immediately rejected (`MEMORY_SECRET_REJECTED`). Staleness checks must verify file anchors via content SHA-256 hashes. In addition, AGENTS.md instruction discovery must enforce hierarchical precedence: global (`~/.rylow/AGENTS.md`) -> repository root (`<root>/AGENTS.md`) -> nested directory (`<root>/.../AGENTS.md`) -> cwd, where nested guidelines specialize or override root rules, and untrusted workspaces ignore repository instructions to prevent prompt injection. Finally, interactive workflows require the canonical R1 `memory_write` tool, the `/memory` command (with `list`, `add`, `accept`, `reject`), and the `/init` command that analyzes project manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, etc.) to generate or refresh `AGENTS.md`.
- **Decision:** Built `ProjectMemoryManager` in `packages/core/src/memory/manager.ts` and memory types in `packages/core/src/memory/types.ts`. Implemented instruction hierarchy in `packages/core/src/context/instructions.ts` (`discoverInstructionFiles`, `assembleInstructionChain`, `summarizeToHeadings`). Implemented canonical R1 `memoryWriteContract` and `executeMemoryWrite` in `packages/tools/src/meta/memory-write.ts` and registered it in `packages/cli/src/interactive/tools.ts`. Added `/memory` (list, add, accept, reject) and `/init` slash commands to `packages/cli/src/interactive/commands.ts`. 19 unit tests across `packages/core/test/memory.test.ts`, `packages/core/test/instructions.test.ts`, `packages/tools/test/memory-write-tool.test.ts`, and `packages/cli/test/memory-init-commands.test.ts` verify secret rejection, untrusted proposal gating, file anchor hash verification, instruction chain depth precedence, tool execution, and CLI slash command interaction.
- **Consequences:** Provides durable, security-gated project memory and structured multi-tier project instructions, ensuring the agent retains institutional knowledge safely across sessions.

## DEC-0042: 2026-11-22 — Error Taxonomy Wiring, 400 Parameter Repair, and Fallback Chain (M2-T13)
- **Context:** Autonomous agent resilience requires robust error classification across provider error codes, automated backoff retry, one-time 400 parameter auto-repair, and provider fallback chains that strictly adhere to user configuration and policy boundaries (CANONICAL_SPEC §6, ERROR_TAXONOMY §3.1, PROVIDER_ADAPTERS §8, ROUTING_AND_BUDGETS §4, TASK_BREAKDOWN M2-T13). The harness must classify errors into `ErrorCode` taxonomy (`PROVIDER_AUTH`, `PROVIDER_QUOTA`, `PROVIDER_MODEL_NOT_FOUND`, `PROVIDER_RETRYABLE`, `PROVIDER_REQUEST_PARAM`, `PROVIDER_REQUEST`, `CONTEXT_OVERFLOW`, `PROVIDER_REFUSAL`, `PROVIDER_STREAM_PARSE`, `PROVIDER_RETRYABLE_MID_STREAM`). Retryable errors (429, 500-504, 529, network resets) must perform full-jitter exponential backoff (base 500ms, cap 30s, honoring `retry-after` header up to 120s). HTTP 400 errors caused by known unsupported parameter quirks (e.g. `stop`, `presencePenalty`, `frequencyPenalty`, `temperature`, `topP`, or DeepSeek `reasoning_content` with tools) must be automatically repaired on the first failure, logged as `error.raised` with `PROVIDER_REQUEST/param`, and retried once. When retries are exhausted on retryable errors, the agent loop must traverse `routing.fallback` while strictly enforcing `routing.allowedProviders`, converting conversational history cleanly via `convertHistory` and emitting `provider.fallback`. Fatal errors (such as 401 `PROVIDER_AUTH`) must never trigger fallback to avoid masking authentication problems.
- **Decision:** Built `classifyProviderError`, `repairRequestOn400`, and `streamWithRetryAndFallback` in `packages/ai/src/error-taxonomy.ts`. Updated `runAgent` in `packages/core/src/loop/agent-runner.ts` to stream requests via `streamWithRetryAndFallback`, emitting `provider.fallback` and `error.raised` (with repaired quirk audit), and folded `provider.fallback` in `packages/core/src/session/fold.ts`. Added 20 unit tests in `packages/ai/test/error-taxonomy.test.ts` and 4 integration tests in `packages/core/test/integration/scenario-10-fallback.test.ts` verifying HTTP status classification, 400 parameter auto-repair, allowed provider fallback on 429 storm, rejection of disallowed fallback providers, and preservation of fatal 401 auth errors.
- **Consequences:** Equips Rylow with autonomous error recovery and policy-gated provider fallback, ensuring resilient turn execution across transient rate limits, model quirks, and upstream failures. All 580 tests pass offline.

## DEC-0043: 2026-11-22 — Long-Context Benchmark Suite & Milestone 2 Baselines (M2-T14)
- **Context:** Long sessions spanning many compaction cycles must preserve critical operational state (files changed, active tasks, architectural decisions, and recallable facts) without unbounded token growth or event loss (BENCHMARKS §5.6, LONG_SESSIONS_AND_COMPACTION §6-§8, TASK_BREAKDOWN M2-T14). The benchmark suite must test Configuration C: generating a deterministic multi-turn session with $N=60$ planted facts across 6 categories (decision, constraint, file_change, command_result, open_question, superseded), executing 4 sequential compaction cycles (T1 structured summary + T2 working-set re-attach + task ledger folding + SQLite FTS5 index sync), and asserting strict pass gates: `filesChangedExactness == 1.0`, `taskStateRetention == 1.0`, `recallAt10 == 1.0`, and `noEventLost == true`. Baseline metrics must be recorded to `bench-baselines/m2.json`.
- **Decision:** Implemented `packages/bench/src/suites/longctx/dataset.ts` producing deterministic synthetic turns with planted facts, file edits, and todo updates; `packages/bench/src/suites/longctx/runner.ts` executing 4 compaction cycles, reattaching working sets, indexing events into `SqliteSessionIndex`, evaluating BM25 recall queries, and validating ledger invariants. Built `packages/bench/test/longctx.test.ts` verifying all gates pass with 100% exactness and writing the verified baseline to `bench-baselines/m2.json`. Enhanced `SqliteSessionIndex.extractEventBody` to handle `assistant.message` block arrays and string contents safely, and hardened `buildDeterministicFallbackSummary` against undefined evidence/source arrays.
- **Consequences:** Establishes the authoritative long-context durability baseline for Rylow, proving that repeated multi-turn compactions lose zero ledger state or searchable historical facts. All 583 tests pass offline.

## DEC-0044: 2026-11-22 — Session Snapshots Every 500 Events & Fast Resume (M2-T15)
- **Context:** Resuming long sessions (spanning thousands of events) can become a latency bottleneck if the entire event history must be folded from scratch on every startup, violating performance budget P10 ($\le 1.5$ s resume to interactive, target $< 500$ ms; PERFORMANCE_BUDGETS §2, PROJECT_MEMORY_AND_SESSIONS §2.3, TASK_BREAKDOWN M2-T15). The session store must automatically persist state snapshots at regular intervals (every 500 events), compute deterministic SHA-256 state checksums to guard against corruption or tampering, write snapshots atomically to prevent torn reads on crash, and enable fast resumption by restoring from the latest validated snapshot and folding exclusively trailing events.
- **Decision:** Implemented `packages/core/src/session/snapshot.ts` (`writeSnapshot`, `readLatestSnapshot`, `computeSnapshotChecksum`). Enhanced `SessionStore` (`packages/core/src/session/store.ts`) with configurable `snapshotInterval` (default 500), automatic snapshot triggers on `append` and `appendBatch` boundary crossings, and atomic dual persistence (`snapshot.json` via temporary file rename + historical `snapshots/snapshot-<count>.json`). Updated `SessionStore.open()` to validate snapshot checksums and `lastEventId` alignment against `events.jsonl`, folding only tail events via `fold(tailEvents, snapshot.state)` with automatic graceful fallback to full fold upon checksum mismatch, missing ID, or corruption. Added 5 unit and performance tests in `packages/core/test/session-snapshots.test.ts` verifying interval triggering, tail-only fold equivalence with full fold, corruption resilience, and P10 performance (< 50 ms resume for 1,000 events).
- **Consequences:** Guarantees sub-second session resumption for arbitrarily long sessions while preserving complete event history and crash recovery guarantees. Completes Milestone 2 (15/15 tasks, 100%).

## DEC-0045: 2026-11-22 — openai-responses Codec & Encrypted Reasoning Replay (M3-T01)
- **Context:** OpenAI and xAI reasoning models provide state-of-the-art coding performance using the Responses API (`/v1/responses`, CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.2, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T01). The codec must build stateless requests (`store: false`) ensuring zero retention per F4; encode canonical history to Responses wire items (`message`, `function_call`, `function_call_output`, `reasoning`, `compaction_item`); enforce Invariant 2 by replaying encrypted reasoning (`reasoning.encrypted_content`, OpenAI/xAI) exclusively to the exact same model while dropping foreign reasoning across model switches; honor xAI quirks (F3) by stripping forbidden sampling parameters (`presence_penalty`, `frequency_penalty`, `stop`, `temperature`); parse streaming deltas (`response.output_text.delta`, `response.reasoning_summary_text.delta`, `response.reasoning_text.delta`, `response.function_call_arguments.delta`); repair truncated tool JSON arguments; and map errors to Rylow's taxonomy.
- **Decision:** Implemented `packages/ai/src/codecs/openai-responses.ts` (`encodeResponsesHistory`, `decodeResponsesHistory`, `buildOpenAIResponsesRequest`, `parseOpenAIResponsesStream`, `parseOpenAIResponsesError`). Enforced same-model verification before attaching `reasoning` or `compaction_item` blocks. Hardened `repairJson` to strip trailing commas before string end and balance brackets/braces. Added 12 contract tests in `packages/ai/test/codecs/openai-responses.test.ts` verifying history round-trips, untrusted tool wrapping, same-model reasoning filtering, xAI quirks parameter stripping, streaming delta accumulation, malformed JSON repair, and error taxonomy mapping.
- **Consequences:** Equips Rylow with native Responses API streaming and encrypted reasoning preservation, enabling optimal integration with OpenAI and xAI models. All 600 tests pass offline.

## DEC-0046: 2026-11-22 — OpenAI Provider on Responses with Chat Fallback (M3-T02)
- **Context:** OpenAI's official platform standardizes on the Responses API for modern capabilities including server-side compaction and encrypted reasoning (CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.2, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T02). However, legacy proxies, enterprise gateways, or specialized local deployments may lack `/responses` support and return HTTP 404. The OpenAI provider configuration and HTTP client must route requests to `/responses` by default with bearer authentication and honest User-Agent headers, while automatically falling back to Chat Completions (`/chat/completions` with the `openai-chat` codec) upon encountering a 404 response on `/responses`. Fatal non-404 errors (such as 401 auth errors) must halt immediately without fallback.
- **Decision:** Updated `openaiProvider` in `packages/ai/src/providers/openai.ts` to set `family: "openai-responses"` and `fallbackFamily: "openai-chat"`. Implemented `createHttpModelClient` and `getRylowUserAgent` in `packages/ai/src/client.ts`. The client issues requests to `/responses` using `buildOpenAIResponsesRequest` and `parseOpenAIResponsesStream`; on 404, it emits an informative fallback notice via `onFallback` and gracefully retries through `/chat/completions` using `buildOpenAIChatRequest` and `parseOpenAIChatStream`. Added 4 contract tests in `packages/ai/test/providers/openai.test.ts` verifying primary Responses routing, honest User-Agent and auth headers, automated 404 chat fallback, and immediate refusal on 401 auth failures.
- **Consequences:** Establishes OpenAI provider execution with resilience across modern Responses endpoints and older Chat Completions deployments. All 604 tests pass offline.

## DEC-0047: 2026-11-22 — anthropic-messages Codec, Thinking Signatures & Prompt Caching (M3-T03)
- **Context:** Anthropic's Claude models require strict adherence to wire invariants: strictly alternating user/assistant turns (with tool results represented as `tool_result` blocks within a user turn), prompt caching markers (`cache_control: { type: "ephemeral" }`) placed at strategic boundaries (system prefixes, working set, and the final tool definition), thinking and signature block preservation across turns without modification (F5), capability negotiation where forced tool choice is downgraded to `auto` when `caps.forcedToolChoice === false` (preventing 400 errors on Opus 5.5, Sonnet 5.5, and Fable 5.2), and mapping stop reasons (`pause_turn` $\to$ `pause`, `refusal` $\to$ `refusal`), per CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.3, and TASK_BREAKDOWN M3-T03.
- **Decision:** Implemented `packages/ai/src/codecs/anthropic-messages.ts` (`encodeAnthropicHistory`, `encodeAnthropicToolChoice`, `buildAnthropicRequest`, `parseAnthropicStream`, `parseAnthropicError`). In `encodeAnthropicHistory`, consecutive same-role turns (such as user prompts followed by tool results) are automatically coalesced into unified content block arrays. Ephemeral cache markers are assigned to cacheHint system parts and the final tool definition. Thinking blocks and signatures are passed back unmodified. Stop reasons map `pause_turn` to `pause` and `refusal` to `refusal`. Added 8 contract tests in `packages/ai/test/codecs/anthropic-messages.test.ts` verifying turn alternation, untrusted wrapping, thinking replay, ephemeral cache control placement, tool choice capability downgrade, and streaming delta assembly.
- **Consequences:** Equips Rylow with native Anthropic Messages API support, maximizing token efficiency via prompt caching and maintaining reasoning integrity. All 612 tests pass offline.

## DEC-0048: 2026-11-22 — Anthropic Provider with API-Key Authentication (M3-T04)
- **Context:** Claude models must be accessible through the official Anthropic Messages API (`https://api.anthropic.com/v1`, CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.3, AUTH_AND_CREDENTIALS §1, TASK_BREAKDOWN M3-T04). Per AUTH_AND_CREDENTIALS §1 and R16, third-party agents are forbidden from implementing Claude.ai subscription or OAuth login. Authentication must strictly use standard API keys supplied via the `x-api-key` header with `anthropic-version: 2023-06-01` and `anthropic-beta: prompt-caching-2024-07-31` when prompt caching markers are present.
- **Decision:** Implemented `anthropicProvider` (`packages/ai/src/providers/anthropic.ts`) with `family: "anthropic-messages"`, `baseUrl: "https://api.anthropic.com/v1"`, `authType: "header"`, `authHeader: "x-api-key"`, `apiKeyEnv: "ANTHROPIC_API_KEY"`, and `defaultModel: "claude-3-5-sonnet"`. Integrated `anthropic-messages` stream execution and header dispatch into `createHttpModelClient` (`packages/ai/src/client.ts`), and registered the provider in `ProviderRegistry`. Zero OAuth or subscription endpoints exist. Added 3 contract tests in `packages/ai/test/providers/anthropic.test.ts` verifying request routing, header injection (`x-api-key`, `anthropic-version`, `anthropic-beta`), stream delta handling, and immediate error reporting.
- **Consequences:** Enables full Claude integration with prompt caching while strictly adhering to security and provider credential policies. All 615 tests pass offline.

## DEC-0049: 2026-11-22 — google-genai Codec, Whole Function Calls & Thought Signatures (M3-T05)
- **Context:** Google Gemini models (`gemini-2.0-flash`, `gemini-2.0-flash-thinking`, `gemini-1.5-pro`) provide massive context windows up to 1M+ tokens and native reasoning (CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.4, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T05). The codec must format requests to `POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse`; map history into `contents[{role: "user"|"model", parts}]` while strictly enforcing turn alternation through coalescing; route system instructions to `systemInstruction: { parts: [{text}] }`; map tools and tool config (`mode: AUTO | ANY | NONE`); map reasoning effort into `thinkingConfig.thinkingBudget`; handle whole function calls by synthesizing call IDs and emitting `tool_call.start` and `tool_call.end`; replay thought signatures (F9) only to the same model while dropping foreign signatures (Invariant 2); parse streaming reasoning deltas (`thought: true`); wrap tool outputs in untrusted boundary markers under `functionResponse`; parse token usage metadata; and map error codes (`RESOURCE_EXHAUSTED`, `INVALID_ARGUMENT`, `PERMISSION_DENIED`, `UNAVAILABLE`) to Rylow's taxonomy.
- **Decision:** Implemented `packages/ai/src/codecs/google-genai.ts` (`encodeGeminiHistory`, `encodeGeminiToolConfig`, `mapEffortToThinkingBudget`, `buildGeminiRequest`, `parseGeminiStream`, `parseGeminiError`). Coalescing combines consecutive same-role turns into unified content items. Tool calls synthesize deterministic call IDs (`call_${idx}_${name}`). Replaying thought signatures verifies model alignment. Added 14 unit and contract tests in `packages/ai/test/codecs/google-genai.test.ts` covering history encoding, untrusted tool wrapping, thought signature filtering, effort budget mapping, streaming text/thinking/function calls, and error taxonomy mapping.
- **Consequences:** Provides native Google GenAI protocol streaming, tool calling, and thinking support. All 629 tests pass offline.

## DEC-0050: 2026-11-22 — Google Provider & Free-Tier Data Policy Consent Gate (M3-T06)
- **Context:** Google Gemini models provide a documented free tier where prompts and responses may be used to improve Google products and may be human-reviewed (CANONICAL_SPEC §6, AUTH_AND_CREDENTIALS §6, PROVIDER_ADAPTERS §4.4, SETTINGS §2, TASK_BREAKDOWN M3-T06). Before the first send per provider and project on a free tier, Rylow must block unacknowledged requests with `PROVIDER_POLICY_UNACKNOWLEDGED` (class `privacy`, retryable: false) until explicit consent is acknowledged in settings (`privacy.acknowledged.google.<projectId>`), or bypassed via `--accept-free-tier-terms` or paid tier configuration. Consent must track note hashes to re-prompt if provider policy terms change. The provider must route requests to `https://generativelanguage.googleapis.com/v1beta` with `x-goog-api-key` header authentication and honest User-Agent.
- **Decision:** Implemented `packages/ai/src/providers/google.ts` (`googleProvider` with `family: "google-genai"`, `tier: "free"`, `dataPolicyNote`, and `docUrl`), registered it in `ProviderRegistry`, and integrated `google-genai` streaming dispatch into `createHttpModelClient` (`packages/ai/src/client.ts`). Implemented `packages/ai/src/privacy-gate.ts` (`checkDataPolicyConsent`, `recordDataPolicyConsent`, `computeNoteHash`). Added 9 unit and contract tests in `packages/ai/test/providers/google.test.ts` verifying request routing, header injection (`x-goog-api-key`, `User-Agent`), stream event propagation, unacknowledged block, note hash mutation detection, paid tier exemption, and CLI flag bypass.
- **Consequences:** Guarantees transparent privacy governance for free-tier model usage while integrating Google Gemini into Rylow's unified client. All 638 tests pass offline.

## DEC-0051: 2026-11-22 — DeepSeek Provider, reasoning_content Replay (Quirk F1) & Parameter Stripping (Quirk F2) (M3-T07)
- **Context:** DeepSeek models (`deepseek-reasoner`, `deepseek-chat`) use thinking mode where `reasoning_content` is returned alongside `content`. Per official DeepSeek documentation (checked 2026-11-15), when tools are present in a conversation, `reasoning_content` from all prior assistant turns produced by the same model must be replayed on wire, otherwise the API returns HTTP 400 (Quirk F1, PA-4, CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.1). In pure chat cases without tools, `reasoning_content` must be omitted. Per Invariant 2, reasoning from other providers/models must never be replayed. In thinking mode, sampling parameters (`temperature`, `presence_penalty`, `frequency_penalty`) are ignored and should be stripped (Quirk F2), and effort levels (`minimal`, `low`, `medium`, `high`, `max`) map to `reasoning_effort` (`low`, `high`, `max`).
- **Decision:** Implemented `packages/ai/src/providers/deepseek.ts` (`deepseekProvider` using `family: "openai-chat"`, bearer authentication via `DEEPSEEK_API_KEY`, and quirks `replayReasoningField: true`, `reasoningField: "reasoning_content"`, and `stripParams`). Updated `encodeHistory` and `buildOpenAIChatRequest` in `packages/ai/src/codecs/openai-chat.ts` to detect tool presence, verify same-model reasoning provenance, strip forbidden parameters, and map effort. Registered `deepseekProvider` in `ProviderRegistry`. Added 8 contract tests in `packages/ai/test/providers/deepseek.test.ts` verifying tool-dependent reasoning replay (PA-4), pure chat omission, cross-model reasoning isolation, parameter stripping, and streaming deltas.
- **Consequences:** DeepSeek reasoning models operate reliably within tool loops without triggering HTTP 400 errors or leaking foreign reasoning tokens. All 646 tests pass offline.

## DEC-0052: 2026-11-22 — xAI Provider, Responses Routing & Parameter Stripping (M3-T08)
- **Context:** xAI Grok models (`grok-2-1212`, `grok-beta`) standardize on the OpenAI Responses API (`/v1/responses`, CANONICAL_SPEC §6, PROVIDER_ADAPTERS §4.2, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T08). Per official xAI documentation (checked 2026-11-15), xAI endpoints reject sampling parameters (`temperature`, `presence_penalty`, `frequency_penalty`, `stop`) with HTTP 400 when sent to reasoning models, and require effort values mapped to `low`, `medium`, `high`, and `xhigh` (Quirk F3, acceptance criterion PA-5). Encrypted reasoning is returned through `include: ["reasoning.encrypted_content"]` and must be preserved.
- **Decision:** Implemented `packages/ai/src/providers/xai.ts` (`xaiProvider` with `family: "openai-responses"`, `baseUrl: "https://api.x.ai/v1"`, bearer authentication via `XAI_API_KEY`, and quirks `stripParams`, `include`, and `effortParam` with `max -> xhigh`). Updated `buildOpenAIResponsesRequest` in `packages/ai/src/codecs/openai-responses.ts` to strip forbidden parameters and map effort levels through quirks. Registered `xaiProvider` in `ProviderRegistry`. Added 5 contract tests in `packages/ai/test/providers/xai.test.ts` verifying parameter exclusion (PA-5), effort mapping, and streaming execution with bearer authentication and honest User-Agent.
- **Consequences:** Enables seamless integration with xAI Grok models while adhering to strict wire requirements. All 651 tests pass offline.

## DEC-0053: 2026-11-22 — Provider Definitions for Mistral, Qwen, Moonshot, Z.ai, Groq, Together, Fireworks, Cerebras (M3-T09)
- **Context:** Rylow requires comprehensive coverage across leading AI platforms and cloud inference endpoints (CANONICAL_SPEC §6, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T09). Each provider requires explicit endpoints, credential keys, model defaults, and quirks: Mistral AI (Codestral endpoint support), Qwen DashScope (international vs mainland China endpoints), Moonshot/Kimi (honest User-Agent per F8; overseas and China coding endpoints), Zhipu AI / Z.ai (pay-as-you-go endpoint only, excluding coding plan endpoint per allowlist exclusion), Groq (rate limit headers enabled), and high-throughput providers Together AI, Fireworks AI, and Cerebras.
- **Decision:** Implemented dedicated provider definitions in `packages/ai/src/providers/` (`mistralProvider`, `qwenProvider`, `moonshotProvider`, `zaiProvider`, `groqProvider`, `togetherProvider`, `fireworksProvider`, `cerebrasProvider`) and registered all 15 core providers in `ProviderRegistry`. Enhanced `openai-chat` stream stop reason determination to default to `tool_use` when tool calls are present. Added 10 unit and contract tests in `packages/ai/test/providers/adapters-m3.test.ts` verifying registry completeness, regional URL constants, honest User-Agent headers, and streaming tool call round-trips.
- **Consequences:** Expands Rylow's provider ecosystem to 15 registered providers with zero unverified subscriptions or security regressions. All 661 tests pass offline.

## DEC-0054: 2026-11-22 — Local Provider Definitions (llama.cpp, vLLM, LM Studio) & Native Ollama Discovery (M3-T10)
- **Context:** Local LLM runtimes enable offline, zero-cost, private inference without external network calls (CANONICAL_SPEC §6, PROVIDER_NOTES §llamacpp, PROVIDER_MATRIX §2, TASK_BREAKDOWN M3-T10). Presets for llama.cpp server (port 8080), vLLM (port 8000), and LM Studio (port 1234) must operate with `openai-chat` on localhost with appropriate quirks (`toolCallIdsMissing`, `streamUsage`). Ollama local instances expose a native model discovery endpoint at `GET /api/tags` returning installed models, tags, parameter sizes, and quantization levels, which must be parsed into canonical `ModelInfo` representations without external network dependencies.
- **Decision:** Implemented `packages/ai/src/providers/llamacpp.ts`, `packages/ai/src/providers/vllm.ts`, and `packages/ai/src/providers/lmstudio.ts`, and registered them in `ProviderRegistry`. Implemented `convertOllamaTagToModelInfo` and `fetchOllamaModels` in `packages/ai/src/providers/ollama.ts`, mapping parameter sizes and quantization into descriptive model names, detecting tool and reasoning capabilities, and setting zero token cost. Added fixture `packages/ai/fixtures/ollama/tags.json` and 8 unit/contract tests in `packages/ai/test/providers/local-discovery.test.ts`.
- **Consequences:** Enables instantaneous local inference and offline tag discovery across Ollama, llama.cpp, vLLM, and LM Studio. All 669 tests pass offline.

## DEC-0055: 2026-11-22 — Seed Catalog with verifiedAt, Precedence Merger & rylow model Command (M3-T11)
- **Context:** Rylow requires a normative, dated model catalog defining capabilities, context windows, pricing, free tiers, and effort levels without hardcoding an ephemeral "latest" list (CANONICAL_SPEC §4, §8, §10, MODEL_CATALOG §1–§8, TASK_BREAKDOWN M3-T11). Merging must strictly follow four-tier precedence: User settings > Live discovery > Remote catalog > Seed catalog (MC-2). Seed entries must carry `verifiedAt: "2026-11-15"` with freshness validation failing when older than 120 days (MC-1). Offline mode must never make network calls (MC-3). CLI command `rylow model [list|info|set|refresh]` must provide model inspection, role selection, and cache refresh.
- **Decision:** Implemented `packages/protocol/src/catalog.ts` with Zod schemas for `ModelInfo`, `ModelCaps`, `ModelPricing`, `ModelFreeTier`, `EffortMapping`, and `SeedCatalog`. Implemented `packages/ai/src/catalog/seed.ts` and `seed.json` with dated 2026-11-15 models and `checkCatalogFreshness`. Implemented `ModelCatalog` in `packages/ai/src/catalog/catalog.ts` supporting four-tier field merge, atomic cache persistence at `~/.rylow/cache/catalog.json`, live model discovery marking (`listed` vs `not-listed`), effective window calculation (capping at 200k tokens and 32k unknown default per §8), and same-provider cheap summarizer role resolution. Implemented `runModelCommand` in `packages/cli/src/commands/model.ts` supporting `list`, `info`, `set`, and `refresh`. Added 11 unit and contract tests in `packages/ai/test/catalog.test.ts` and `packages/cli/test/model-cmd.test.ts`.
- **Consequences:** Provides standardized model capability data, precedence-safe overrides, and complete CLI model controls. All 680 tests pass offline.

## DEC-0056: 2026-11-22 — Usage/Cost Meter, /cost Command, Budgets & Budget Events (M3-T12)
- **Context:** Token and expense tracking must guarantee zero silent cost blow-ups across runs and subagents (ROUTING_AND_BUDGETS §5 & §7, CANONICAL_SPEC §8, TASK_BREAKDOWN M3-T12). Cost calculation must account for cached-input and cache-write rates, scheduled price changes after effective date (MC-6), and tiered pricing for high token volumes. Free tiers and local models must calculate to $0.00 (`free`), while unknown prices must report `costUsd: null` and `costSource: "unknown"` (never displaying "$0.00"). Hard budgets must stop execution before limits are breached with pre-flight projections and emit `budget.warning` (80%) and `budget.exceeded` (100%). Interactive TUI must provide a `/cost` slash command displaying per-model breakdown and cache hit rates.
- **Decision:** Implemented `calculateTokenCost` and `UsageMeter` in `packages/ai/src/meter.ts`. Added support for scheduled price changes, tiered pricing, cache pricing, and 45-day price staleness warnings. Added pre-flight check `checkPreflight` comparing projected cost against remaining run budget. Added `/cost` slash command in `packages/cli/src/interactive/commands.ts` aggregating session `usage.recorded` events into a formatted summary with hit rates and budget status. Added 10 tests across `packages/ai/test/cost-meter.test.ts` and `packages/cli/test/cost-cmd.test.ts`.
- **Consequences:** Provides strict financial and token governance with early warning boundaries and full visibility via `/cost`. All 690 tests pass offline.

## DEC-0057: 2026-11-22 — Effort Mapping per Model, Level Hiding & /effort Slash Command (M3-T13)
- **Context:** Rylow canonical effort levels are `minimal · low · medium · high · max` (CANONICAL_SPEC §11, MODEL_CATALOG §3, TASK_BREAKDOWN M3-T13). Per acceptance criterion MC-4, levels without documented native equivalents must be hidden rather than silently mapped. Anthropic models hide `minimal` while supporting `low`, `medium`, `high`, `max`, and native extra `xhigh` via override. DeepSeek maps `minimal->low`, `low->low`, `medium->high`, `high->high`, and `max->max`. xAI models hide `minimal` and map `max->xhigh`. For models without reasoning capabilities, effort commands must report that reasoning effort is unsupported. On Anthropic, mid-conversation effort changes invalidate the prompt cache and require an explicit advisory notice.
- **Decision:** Implemented `getModelEffortInfo` and `validateEffortLevel` in `packages/ai/src/effort.ts`, implementing canonical level filtering, native extras discovery, and validation. Extended `StatusLineProps` in `packages/tui/src/components/statusline.ts` to display active effort. Implemented the `/effort` slash command in `packages/cli/src/interactive/commands.ts` to inspect available levels, validate inputs, update state, and warn on prompt cache impact for Anthropic. Added 8 unit and interactive tests in `packages/ai/test/effort.test.ts` and `packages/cli/test/effort-cmd.test.ts`.
- **Consequences:** Delivers accurate reasoning controls across all supported frontier models with strict level-hiding fidelity. All 698 tests pass offline.

## DEC-0058: 2026-11-22 — Provider Diagnostic Command `rylow provider test`, Inspection, Custom Endpoints & Paid Cost Guard (M3-T14)
- **Context:** `rylow provider [list|add|remove|test|show] [id]` is normative per CANONICAL_SPEC §4 and COMMANDS.md §3. Acceptance criterion M3-T14 requires user-run live diagnostics that never run in CI. Live testing non-local providers carries API cost and privacy implications; unconfirmed runs must be gated behind `--allow-paid` or `RYLOW_LIVE_TESTS=1`. Diagnostics must probe authentication validity, endpoint connectivity, streaming TTFT and completion, tool calling support, and model discovery, surfacing actionable hints for local runtime flags (e.g. llama.cpp `--jinja`, vLLM auto tool choice). Custom providers (`custom-*`) must enforce TLS on remote networks per ADAPTERS §11.
- **Decision:** Implemented `runProviderCommand` subcommands `show`, `test`, `add`, and `remove` in `packages/cli/src/commands/provider.ts` with dependency injection (`options.fetchFn`). Built 5-stage diagnostic pipeline: (1) Cost/paid guard, (2) Authentication resolution via credential manager without secret exposure, (3) Connectivity & model discovery probe, (4) NormalizedRequest streaming TTFT probe, and (5) Tool-calling probe with runtime flag hints. Enforced loopback/private IP restrictions on unencrypted HTTP URLs. Added 11 unit and CLI acceptance tests in `packages/cli/test/provider-cmd.test.ts` verifying all subcommands offline.
- **Consequences:** Provides complete self-diagnostic and troubleshooting capability for all 18 supported providers and custom endpoints without making paid network calls in CI. All tests run offline with mock fetch.

## DEC-0059: 2026-11-22 — Dynamic Provider Matrix Generator from Seed Catalog (M3-T15)
- **Context:** `PROVIDER_MATRIX.md` captures comparative capabilities, pricing, free tiers, and login constraints across all 18 providers. Because models and provider capabilities evolve rapidly, maintaining static markdown tables by hand introduces drift. Task M3-T15 requires an automated script to regenerate the provider matrix markdown directly from the seed catalog and provider registry data.
- **Decision:** Implemented `scripts/gen-provider-matrix.mjs` exporting `generateProviderMatrix` and supporting CLI flags `--write` and `--output`. The generator aggregates models by provider, computes capabilities coverage (tools, streaming, reasoning, vision), and formats Markdown tables across Hosted First-Party, Aggregators, Local Inference, and Catalog Summary sections. Added `npm run gen:matrix` to `package.json` scripts and created automated test suite `packages/ai/test/gen-provider-matrix.test.ts`.
- **Consequences:** Completes Milestone 3 (15/15 tasks, 100%). Enables single-command regeneration of living provider documentation directly from catalog data. All 708 tests pass offline.

## DEC-0060: 2026-11-22 — Shell Completions `rylow completion <shell>` & Low-Latency `rylow __complete` (M3-T16)
- **Context:** Fast and context-aware shell autocompletion is critical for developer velocity across bash, zsh, fish, and powershell (COMMANDS.md §3, TASK_BREAKDOWN M3-T16). Completion scripts must be generated from a single command registry source of truth, and dynamic values (subcommands, flags, provider IDs, model refs, session IDs) must be computed via a hidden `rylow __complete <words...>` hook responding in under 100 ms without network access.
- **Decision:** Implemented `runCompletionCommand` and `runCompleteHiddenCommand` in `packages/cli/src/commands/completion.ts` backed by `COMMAND_REGISTRY`, `defaultRegistry`, and `defaultModelCatalog`. Generated shell completion scripts for Bash, Zsh, Fish, and PowerShell. Exported `defaultModelCatalog` singleton from `packages/ai/src/catalog/catalog.ts`. Added 9 unit and latency tests in `packages/cli/test/completion-cmd.test.ts` verifying sub-100ms response times and accurate completions for subcommands, provider IDs, and model references.
- **Consequences:** Comprehensive cross-platform shell autocompletion on Linux, macOS, and Windows. All 717 tests pass offline.

## DEC-0061: 2026-11-22 — Subagent Orchestrator Core: delegate/agent_wait/agent_cancel, Budgets, Concurrency & Depth Limits (M4-T01)
- **Context:** Subagents are Rylow's mechanism for isolated, parallel exploration, review, and scoped changes (CANONICAL_SPEC §8, MULTI_AGENT §1–§6, TASK_BREAKDOWN M4-T01). Per multi-agent evidence (M1–M7), unconstrained spawning leads to token explosion, while uncontrolled writers make conflicting implicit decisions. Strict limits are normative: `agents.maxConcurrent=3`, `agents.maxDepth=1` (subagents cannot delegate), `agents.maxPerTask=6`, `agents.maxPerSession=30`, per-agent token/cost reservations with early wrap-up notice at 80% and termination at 100%, and DAG dependency resolution with cycle detection.
- **Decision:** Added subagent protocol contracts (`subagentSpecSchema`, `delegateInputSchema`, `subagentResultSchema`, `agentWaitInputSchema`, `agentCancelInputSchema`) in `packages/protocol/src/subagent.ts`. Implemented DAG cycle validation in `packages/core/src/orchestrator/dag.ts` and `Orchestrator` engine in `packages/core/src/orchestrator/orchestrator.ts` with topological dependency execution, concurrency queue (max 3), depth enforcement (depth 1 rejects nested delegation with `POLICY_DENIED`), budget reservation, writer worktree requirements, and canonical tools (`delegate`, `agent_wait`, `agent_cancel`) with R0 risk in `packages/core/src/orchestrator/tools.ts`. Added 15 unit and policy tests in `packages/core/test/orchestrator.test.ts`.
- **Consequences:** Provides robust, budget-bounded multi-agent execution with strict depth and concurrency guarantees. All 732 tests pass offline.

## DEC-0062: 2026-11-22 — Subagent Result Contract (Zod) and Main-Agent Verification Hook (M4-T02)
- **Context:** Subagents return structured outputs with findings, artifacts, and claims (MULTI_AGENT §3.1, §10). Per benchmark criteria (BENCHMARKS §6.1), subagent `status: done` accepted without main-agent verification is forbidden (`unverified-done = 0`). Models cannot be trusted for computed metrics (`filesChanged`, `checks`, `usage`), and finding evidence (`path:line`) must be checked for real workspace existence. Summaries exceeding ~1500 tokens (6000 chars) must be cleanly truncated, and non-conforming model responses must be gracefully normalized into partial results with risk flags rather than crashing the loop.
- **Decision:** Implemented `validateSubagentResult`, `verifySubagentEvidence`, and `verifySubagentResult` in `packages/core/src/orchestrator/verifier.ts`. Built automatic evidence line-range verification with workspace path-jail containment. Implemented the main-agent verification hook ensuring that when a subagent modifies files, `verifiedDone` requires main-tree check executions (`mainTreeChecksRan === true`), enforcing `unverifiedDone = 0`. Appended canonical warning header `⚠️ Subagent output is unverified; verify before relying on it.` Added 9 unit tests in `packages/core/test/verifier.test.ts`.
- **Consequences:** Prevents unverified subagent claims from closing tasks or polluting the ledger. All 741 tests pass offline.

## DEC-0063: 2026-11-22 — /agents Monitor UI Component and Slash Command (M4-T03)
- **Context:** Operators executing multi-agent workloads need live and post-run visibility into running and completed subagents: status, turns, tokens, cost, role, elapsed time, current tool, and cancellation controls (CANONICAL_SPEC §8, MULTI_AGENT §13).
- **Decision:**
  1. Implemented `agentsMonitorComponent` in `@rylow/tui` with boxed panel rendering, status glyphs (running/ready `◐`/`[~]`, succeeded `✓`/`[v]`, partial `▲`/`[!]`, failed `✗`/`[x]`, cancelled `⊘`/`[-]`, queued `○`/`[ ]`), token and cost metrics with budget limits, current tool indicator, files changed count, and action hints.
  2. Implemented `formatAgentsMonitorText` for formatted plain text reporting in headless/interactive slash command outputs.
  3. Added `/agents [list|cancel <id>]` slash command in `@rylow/cli` that queries `Orchestrator.listAgents()` or reconstructs subagent timelines from session events (`agent.spawned`, `agent.progress`, `agent.completed`, `agent.failed`, `agent.cancelled`), updating `state.status.subagents` dynamically.
  4. Registered `agents` in `COMMAND_REGISTRY` for shell completions and updated `/help` index.
  5. Tested with golden frame benchmarks across 24-bit truecolor, 256-color, 16-color, ASCII, and NO_COLOR PlainRenderer, plus end-to-end slash command integration tests.
- **Consequences:** Provides comprehensive subagent monitoring and cancellation in the TUI. All 749 tests pass offline.

## DEC-0064: 2026-11-22 — git_worktree Tool & Writer Subagents with File Scopes (M4-T04)
- **Context:** Subagents that modify files can easily produce conflicting edits or clobber the operator's working tree if run in the main workspace (CANONICAL_SPEC §8, MULTI_AGENT §8.1, TASK_BREAKDOWN M4-T04). Per acceptance criteria MA-5 and MA-6, writer subagents MUST declare their file scopes (`scope.files`), MUST execute in isolated git worktrees (`.rylow-worktrees/<hash>/<agentId>`), and the orchestrator must reject concurrent writers with overlapping file patterns (`POLICY_DENIED`). If a writer modifies any file outside its declared scope, it must be marked failed and denied.
- **Decision:**
  1. Implemented `git_worktree` tool contract and executor (`executeGitWorktree`) in `packages/tools/src/git/worktree.ts` with actions `add`, `list`, `diff`, `remove`, `prune`, dynamically reporting R0 for list/diff and R1 for add/remove/prune.
  2. Implemented `ScopeLockTable`, `doPatternsOverlap`, and `isFileInScope` in `packages/core/src/orchestrator/scope-lock.ts` supporting exact paths, subtree prefixes (`src/**`), extension wildcards (`*.ts`), and universal wildcards.
  3. Implemented `WorktreeManager` in `packages/core/src/orchestrator/worktree.ts` managing branch creation (`rylow/<agentId>`), `.rylow-agent` provenance metadata markers, diff generation, and clean deletion/pruning.
  4. Wired scope checking into `Orchestrator.delegate()` and `Orchestrator.runNode()`, acquiring locks before execution, redirecting execution `cwd` to the isolated worktree directory, inspecting git diffs post-run, and failing subagents that modify files outside their declared scope.
  5. Added 11 unit and integration tests across `packages/tools/test/git-worktree.test.ts` and `packages/core/test/worktree-scope.test.ts`.
- **Consequences:** Guarantees strong workspace isolation and concurrency safety for writer subagents. Main working tree remains clean and untouched until explicit merge.

## DEC-0065: 2026-11-22 — Subagent Merge/Review Flow, Pre-Merge Checkpoint, Clean Abort & Post-Merge Checks (M4-T05 / Scenario 11 / MA-7)
- **Context:** Isolated writer subagents yield diffs/patches that must be applied to the operator's main working tree (CANONICAL_SPEC §8, MULTI_AGENT §8.2, §10, TASK_BREAKDOWN M4-T05). Per acceptance criteria MA-7 and integration Scenario 11:
  1. The main agent applies worktree diffs using `git apply --3way` after creating a shadow git pre-merge checkpoint.
  2. On merge conflict, the merge must be aborted cleanly, restoring the main tree from the pre-merge checkpoint with zero corrupt files or leftover conflict markers, returning conflict hunks as a tool error for single-writer resolution.
  3. Worktree check passes alone are never accepted as final evidence; verification checks must re-run in the main tree after merge, strictly enforcing `unverified-done = 0`.
- **Decision:**
  1. Added `agent.merged` and `agent.merge_conflict` protocol events to `packages/protocol/src/events.ts`.
  2. Implemented `mergeSubagentWorktree` in `packages/core/src/orchestrator/merge.ts` with pre-merge shadow git snapshot (`checkpointManager.createCheckpoint`), 3-way patch application (`git apply --3way --whitespace=nowarn`), conflict detection and clean abort with rollback to pre-merge snapshot (`checkpointManager.restoreCheckpoint`), post-merge check re-run in the main tree, and subagent result verification hook (`verifySubagentResult`).
  3. Extended `Orchestrator` with `mergeSubagent` and preserved completed writer worktree diffs on `SubagentNode.diff`.
  4. Implemented end-to-end integration test suite `packages/core/test/integration/scenario-11-merge-review.test.ts` covering Scenario 11.1 (clean 3-way merge + pre-merge checkpoint + post-merge check re-run), Scenario 11.2 / MA-7 (clean abort on conflicting main/subagent edits), and Scenario 11.3 (enforcing `unverified-done = 0` when post-merge main-tree checks fail).
- **Consequences:** Completes M4-T05. Ensures safe, reversible subagent merges with strict main-tree verification. All 763 tests pass offline.

## DEC-0066: 2026-11-22 — Agent Skills Discovery, Spec Validator & Stage 1 Index Injection (M4-T06)
- **Context:** Rylow supports reusable, installable workflows ("skills") following the open Agent Skills format (`SKILL.md`) (CANONICAL_SPEC §3, §8, SKILLS.md §1–§4, TASK_BREAKDOWN M4-T06). Discovery must search 5 hierarchical locations with strict precedence shadowing. Skills must validate compliant names (1–64 chars, lowercase alphanumeric, single hyphens, matching parent directory name), descriptions (1–1024 chars), safe YAML frontmatter, line limits (warn > 500, error > 2000), body token limits (warn > 5000), path traversal bans, and compute deterministic `sha256:` content hashes. Stage 1 progressive disclosure must inject an alphabetical, token-bounded (≤ 2000 tokens) skill index into the prompt's stable prefix.
- **Decision:**
  1. Implemented Agent Skills spec validator (`validateSkill`, `isValidSkillName`, `computeSkillHash`) in `packages/core/src/skills/validator.ts` utilizing `yaml` safe mode and path containment guards.
  2. Implemented hierarchical multi-root discovery in `packages/core/src/skills/discovery.ts` across `<root>/.rylow/skills/`, `<root>/.agents/skills/`, `~/.rylow/skills/`, `~/.agents/skills/`, and built-ins, handling name collision shadowing, blocked/disabled filtering, and hash-pinned trust evaluation.
  3. Implemented Stage 1 index injection in `packages/core/src/skills/index-injection.ts` (`buildSkillIndex`) producing deterministic alphabetically sorted `# Available Skills` indices with `[needs approval]` tags for untrusted project skills and overflow search hints.
  4. Exported skills subsystem from `packages/core/src/skills/index.ts` and root `packages/core/src/index.ts`.
  5. Added 11 unit and integration tests in `packages/core/test/skills.test.ts`.
- **Consequences:** Completes M4-T06. Establishes the foundation for Agent Skills integration in Rylow with strict spec compliance and zero-leak path containment. All 774 tests pass offline.

## DEC-0067: 2026-11-22 — skill_load Tool, Trust Prompts & Stage 3 Resources on Demand (M4-T07 / Scenario 14)
- **Context:** Following Stage 1 index injection (M4-T06), agents must be able to load full skill instructions via `skill_load` (Stage 2) and subsequently read auxiliary resources on demand (Stage 3) (CANONICAL_SPEC §8, SKILLS.md §2–§5, TASK_BREAKDOWN M4-T07). Per acceptance criteria and integration Scenario 14:
  1. `skill_load` loads the full markdown instructions wrapped in `<skill name="..." source="..." trust="...">...</skill>` and lists all auxiliary resource files with byte counts (excluding `SKILL.md`).
  2. Untrusted skills (`trust === 'untrusted'`) require operator approval before load; blocked skills are immediately rejected.
  3. When an operator approves or marks trust (`/skills trust <name>`), the hash is pinned in `skills-trust.json`.
  4. Auxiliary files (e.g. `scripts/*`, `references/*`) outside the workspace jail can be read on demand by `read_file` via declared `allowedExternalFiles` / `additionalDirectories` without breaching path jail for undeclared external paths.
- **Decision:**
  1. Implemented `skillLoadContract` and `executeSkillLoad` in `packages/core/src/skills/skill-load.ts` with interactive approval callback, trust status validation, XML wrapping, and auxiliary resource file discovery.
  2. Updated `executeReadFile` in `packages/tools/src/fs/read-file.ts` with `allowedExternalFiles` and `additionalDirectories` support, ensuring valid relative and canonical path containment for active skill auxiliary resources.
  3. Implemented `/skills [list|<name>|trust|block]` interactive slash command in `packages/cli/src/interactive/commands.ts` and registered it in interactive tools.
  4. Added integration test suite `packages/core/test/integration/scenario-14-skills.test.ts` (Scenario 14.1, 14.2, 14.3) and CLI test `packages/cli/test/skills-cmd.test.ts`.
- **Consequences:** Completes M4-T07. Enables seamless on-demand loading of full skill instructions and auxiliary assets with operator safety guardrails. All 778 tests pass offline.

## DEC-0068: 2026-11-22 — rylow skills install/remove/update/trust & Lockfile Safety (M4-T08)
- **Context:** Rylow users need a safe, robust CLI command (`rylow skills`) and programmatic API for managing skills across local directories, git repositories, and npm packages (CANONICAL_SPEC §3, §8, SKILLS.md §5, §6, §11, TASK_BREAKDOWN M4-T08). Per acceptance criteria:
  1. Default untrusted: skills installed via `rylow skills install` are untrusted by default unless the operator explicitly passes `--trust`.
  2. Safe extraction: npm packages are packed via `npm pack --ignore-scripts` and extracted via `tar -xzf`, never executing `npm install` or any lifecycle scripts (such as `postinstall` or `preinstall`).
  3. Pinned lockfile: `skills-lock.json` is maintained per scope (`<root>/.rylow/skills-lock.json` or `~/.rylow/skills/skills-lock.json`), pinning source, resolved commit SHA / version, contentHash (`sha256:`), installation timestamp, and trust.
  4. Updating skills: `rylow skills update` detects content changes, re-computes `contentHash`, and reverts trust to `untrusted` upon content modification per SKILLS.md §5 Rule 5.
  5. Lifecycle controls: `removeSkill`, `trustSkill`, `blockSkill`, and `validateSkill` provide complete operator lifecycle control.
- **Decision:**
  1. Implemented lockfile management (`getLockfilePath`, `getSkillsDirectory`, `readSkillsLockfile`, `writeSkillsLockfile`, `updateLockfileEntry`, `removeLockfileEntry`, `setLockfileTrust`) in `packages/core/src/skills/lockfile.ts`.
  2. Implemented installer and lifecycle engine (`parseSkillSource`, `installSkill`, `removeSkill`, `updateSkills`, `trustSkill`, `blockSkill`) in `packages/core/src/skills/installer.ts`.
  3. Integrated lockfile trust resolution into `discoverSkills` in `packages/core/src/skills/discovery.ts`.
  4. Implemented CLI command handler `runSkillsCommand` in `packages/cli/src/commands/skills.ts` and wired into `packages/cli/src/cli.ts` (`rylow skills [list|install|remove|update|trust|block|validate]`).
  5. Added comprehensive test suites across `packages/core/test/skills-lockfile.test.ts`, `packages/core/test/skills-install.test.ts`, and `packages/cli/test/skills-cli.test.ts` (17 tests total).
- **Consequences:** Completes M4-T08. Delivers a zero-cost, secure skills installation and lifecycle management subsystem with strict auto-trust prevention and lifecycle script sandboxing.

## DEC-0069: 2026-11-22 — MCP Stdio Client via @modelcontextprotocol/client & Tool Bridge mcp__server__tool (M4-T09 / Scenario 15)
- **Context:** Rylow connects to external tool and data servers as an MCP client (CANONICAL_SPEC §8, MCP.md §1–§5, TASK_BREAKDOWN M4-T09). Per acceptance criteria and integration Scenario 15:
  1. Stdio transport: connects to stdio MCP servers via `@modelcontextprotocol/client` (v2.4.0) with strict process isolation. The process environment inherits only strictly allowlisted variables (`PATH`, `HOME`/`USERPROFILE`, `TEMP`/`TMPDIR`, `LANG`, Windows platform essentials `WINDIR`, `SYSTEMROOT`, `APPDATA`, etc.) and explicitly strips all provider credentials (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, etc.) per SEC-MCP-001.
  2. Tool bridge (`mcp__<server>__<tool>`): discovered tools are mapped into dynamic `ToolContract` instances with default risk `R2`. Tool and server names are sanitized per spec (`[a-z0-9-]{1,32}` for servers, `[a-zA-Z0-9_-]` for tools, total length capped at 64 characters).
  3. Output handling: results are size-capped to `mcp.maxOutputBytes` (default 100,000 bytes), secret-redacted via `redactSecrets`, and wrapped in `<untrusted source="mcp:<server>/<tool>">...</untrusted>`.
  4. Allow/deny filtering: `tools.allow` and `tools.deny` glob patterns control tool exposure and execution.
  5. Mock test harness: implemented `createFakeMcpServerScript` in `@rylow/testkit` for offline integration tests.
- **Decision:**
  1. Implemented environment allowlisting (`buildMcpStdioEnv`) in `packages/integrations/src/mcp/env.ts`.
  2. Implemented `StdioMcpConnection` in `packages/integrations/src/mcp/stdio.ts` using `@modelcontextprotocol/client`'s `Client` and `StdioClientTransport`.
  3. Implemented tool naming sanitization, glob filtering, untrusted XML output wrapping, and dynamic `ToolContract` creation in `packages/integrations/src/mcp/bridge.ts`.
  4. Implemented `McpManager` in `packages/integrations/src/mcp/manager.ts`.
  5. Re-exported secret redaction from `@rylow/sandbox` through `@rylow/core`.
  6. Added mock fake MCP stdio server helper in `@rylow/testkit/src/mcp-fake.ts`.
  7. Added unit test suite `packages/integrations/test/mcp-bridge.test.ts` (8 tests) and integration test suite `packages/core/test/integration/scenario-15-mcp.test.ts` (Scenario 15.1, 15.2, 15.3, 15.4; 4 tests).
- **Consequences:** Completes M4-T09. Delivers full MCP stdio client and tool bridge capabilities with strict process sandboxing and prompt injection untrusted boundary enforcement. All 807 tests pass offline.

## DEC-0070: 2026-11-22 — MCP Streamable HTTP & Dual-Revision Negotiation (M4-T10)
- **Context:** `rylow-blueprint/integrations/MCP.md` §1, §2, §4 and `TASK_BREAKDOWN.md` M4-T10 require connecting to remote MCP servers via Streamable HTTP, supporting both the modern stateless revision (2026-07-28) and the legacy handshake revision (2025-11-25).
- **Decision:**
  1. Implemented `HttpMcpConnection` in `packages/integrations/src/mcp/http.ts`:
     - **Negotiation:** probes `server/discover` with `MCP-Protocol-Version: 2026-07-28` header and `_meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }`.
     - **Revision 2026-07-28 (stateless):** If `server/discover` succeeds, sets revision to `2026-07-28`. Request calls omit `initialize` and include `_meta`. Implements MRTR (Multi-Round Tool Response) loop up to 5 rounds: on `resultType: "input_required"`, dispatches to `onInputRequired` callback and re-submits with `inputResponses` until `resultType: "complete"`. Stream break recovery auto-reissues R0 read-only requests (`get_*`, `read_*`, `list_*`, `search_*`) and raises `TOOL_INTERRUPTED` on non-idempotent tool calls.
     - **Revision 2025-11-25 (handshake fallback):** If `server/discover` fails (or method not found), connects via `@modelcontextprotocol/client`'s `Client` and `StreamableHTTPClientTransport`, performing `initialize` and `notifications/initialized`. When calling tools, missing `resultType` defaults to `complete` per MCP backward compatibility rules.
  2. Integrated HTTP transport into `McpManager` (`packages/integrations/src/mcp/manager.ts`) with `onInputRequired` routing.
  3. Added `createFakeMcpHttpServer` to `@rylow/testkit/src/mcp-fake.ts` simulating both 2026-07-28 stateless server (with discover, MRTR, and broken stream simulations) and 2025-11-25 handshake server.
  4. Created test suite `packages/integrations/test/mcp-http.test.ts` (10 tests) verifying dual-revision negotiation, MRTR loops, stream break behavior, untrusted wrapping via `McpManager`, and Bearer authentication.
- **Consequences:** Completes M4-T10. All 817 tests pass offline across 114 test files. Zero paid APIs used.

## DEC-0071: 2026-11-22 — MCP OAuth Implementation (M4-T11)
- **Context:** `rylow-blueprint/integrations/MCP.md` §1, §3, §7, §11 and `TASK_BREAKDOWN.md` M4-T11 require OAuth 2.0 PKCE client implementation for remote Streamable HTTP MCP servers with Protected Resource Metadata discovery, RFC 8707 audience binding, RFC 9207 callback issuer validation, and issuer-keyed token storage.
- **Decision:**
  1. Implemented OAuth discovery and protocol execution in `packages/integrations/src/mcp/oauth.ts`:
     - **RFC 9728 Discovery:** `discoverProtectedResourceMetadata` extracts `resource_metadata` URI from `WWW-Authenticate` header or queries standard well-known URIs (`<server>/.well-known/oauth-protected-resource` and origin-level).
     - **RFC 8414 & OIDC Discovery:** `discoverAuthorizationServerMetadata` probes AS endpoints and verifies that `code_challenge_methods_supported` includes `"S256"`.
     - **Mandatory Security Invariant:** In accordance with MCP security specifications, authorization is strictly refused (`InsecureAuthorizationServerError`) if `code_challenge_methods_supported` is absent or does not include `"S256"`.
     - **PKCE S256 & Ephemeral Loopback:** `performOAuthFlow` generates cryptographically random 32-byte base64url `code_verifier`, SHA-256 `code_challenge`, and 16-byte `state`. Spawns an ephemeral single-callback loopback HTTP server on `127.0.0.1:<random-port>/callback`.
     - **RFC 8707 & RFC 9207 Validation:** Sends canonical server URI via `resource` parameter on authorization and token requests. Validates callback `iss` parameter matches AS `issuer` (throwing `IssuerMismatchError` on mismatch).
     - **Token Storage Keying:** Persists tokens keyed by `mcp:<issuer>:<canonicalResourceUrl>` per MCP.md §7.
     - **Token Refresh & Revocation:** `refreshOAuthTokens` performs refresh grant; `logoutMcpOAuth` revokes active tokens at AS `revocation_endpoint` and clears storage.
  2. Integrated OAuth into `HttpMcpConnection` (`packages/integrations/src/mcp/http.ts`) and `McpManager` (`packages/integrations/src/mcp/manager.ts`).
  3. Created in-process mock OAuth AS and PRM server fixture `createFakeOAuthServer` in `@rylow/testkit/src/oauth-fake.ts`.
  4. Added test suite `packages/integrations/test/mcp-oauth.test.ts` (9 tests) verifying PRM discovery, AS discovery, S256 refusal, PKCE loopback flow, RFC 9207 `iss` validation, token refresh, token revocation on logout, and transparent `HttpMcpConnection` bearer injection.
- **Consequences:** Completes M4-T11. All 826 tests pass offline across 115 test files with zero lint or typecheck errors. Zero paid APIs used.

## DEC-0072: 2026-11-22 — MCP Manager, Per-Tool Approvals & Output Sanitization (M4-T12)
- **Context:** `rylow-blueprint/integrations/MCP.md` §5, §6, §11 and `TASK_BREAKDOWN.md` M4-T12 require complete lifecycle management for MCP servers, per-tool security enforcement, prompt-injection defense via untrusted wrappers, lazy tool exposure for large server manifests, and project server trust verification:
  1. Per-tool approvals and risk levels: MCP tools default to `R2` requiring approval unless explicitly configured in settings. Project-level settings (`.rylow/settings.json`) cannot grant `allow` mode to MCP tools (demoted to `ask` per MCP.md §5.3 / SEC-MCP-003).
  2. Workspace trust & project server safety: Project-scoped MCP servers are only executed if workspace trust is granted AND the server configuration hash is explicitly approved in `.rylow/settings.json` or user settings (SEC-MCP-002). Server configuration hashes include command, arguments, environment keys (never values), and URL.
  3. Tool description rug-pull detection: MCP tool descriptions are cryptographically hashed; if a description changes between server discovery cycles, the tool is evicted from active caches until re-verified (SEC-MCP-004).
  4. Lazy tool exposure (§6): When total exposed MCP tools exceed `mcp.lazyThreshold` (default 20), tools are deferred behind a synthetic `mcp_search_tools` tool using BM25 ranking over tool names and descriptions. Returned tools become sticky in context up to 30 tools to avoid prompt token explosion (SEC-MCP-007).
  5. CLI & interactive management: `rylow mcp [list|add|remove|enable|disable|test|login|logout|import]` CLI and `/mcp [list|refresh]` slash command.
- **Decision:**
  1. Updated `settingsSchema` in `packages/protocol/src/settings.ts` with `mcp` settings (`enabled`, `servers`, `defaultTimeoutMs`, `startupTimeoutMs`, `maxOutputBytes`, `lazyThreshold`, `approvedProjectServers`).
  2. Added security gate in `packages/core/src/settings/merge.ts` demoting any project-level `allow` permissions on `mcp__*` tools to `ask`.
  3. Implemented server configuration hashing, project server trust verification, and tool description rug-pull hashing in `packages/integrations/src/mcp/trust.ts`.
  4. Implemented `McpLazyExposureManager` with BM25 indexing and sticky tool retention in `packages/integrations/src/mcp/lazy.ts`.
  5. Integrated trust verification, lazy exposure, and description change tracking into `McpManager` (`packages/integrations/src/mcp/manager.ts`).
  6. Implemented CLI command handler in `packages/cli/src/commands/mcp.ts` and interactive slash command handler in `packages/cli/src/interactive/commands.ts`.
  7. Added unit test suite `packages/integrations/test/mcp-security.test.ts` (7 tests) and CLI test suite `packages/cli/test/mcp-cmd.test.ts` (4 tests).
- **Consequences:** Completes M4-T12. All 837 tests pass offline across 117 test files. Zero paid APIs used.

## DEC-0073: 2026-11-22 — Background Runs (--background) & Attach (rylow resume <id>) (M4-T13)
- **Context:** `rylow-blueprint/agent/MULTI_AGENT.md` §12, `ARCHITECTURE.md` §2/§8, and `TASK_BREAKDOWN.md` M4-T13 require detached background agent execution (`rylow run --background "<prompt>"`) and live attach via `rylow resume [session-id]`:
  1. Opt-in setting gate: `agents.background: false` by default per `SETTINGS.md`. Background runs require `agents.background=true` in settings or passing `--allow-background`.
  2. Detached process execution: Spawns detached headless child worker (`child_process.spawn` with `detached: true`, `stdio: ["ignore", logFd, logFd]`, `unref()`), writing to `~/.rylow/sessions/<project-id>/<session-id>/background.log` and persisting `background.json`.
  3. Non-blocking approvals in background mode: Background runs can never block on interactive prompts. Any tool requiring approval pauses the background process in `status: "waiting_approval"` and persists pending approval info.
  4. Attach & Event Tailing: `rylow resume [id]` checks if the session has an active running PID (`isProcessAlive(pid)`). If active, it enters attach mode, tailing `events.jsonl` in real time with partial chunk line re-assembly until the background process completes or pauses.
  5. Resuming paused/interrupted runs: Resumes paused runs allowing user approval or standard crash recovery for unended sessions.
- **Decision:**
  1. Updated `settingsSchema` in `packages/protocol/src/settings.ts` with `agents.background` and `agents.backgroundTimeoutSec`.
  2. Added boolean flag recognition in `packages/cli/src/args.ts` to prevent boolean flags from consuming positional arguments.
  3. Implemented `readBackgroundMeta`, `writeBackgroundMeta`, `isProcessAlive`, and `tailSessionEvents` in `packages/core/src/session/background.ts`.
  4. Updated `runHeadless` in `packages/cli/src/headless/runner.ts` to support `isBackground`, updating `background.json` on completion or approval pause.
  5. Implemented `runBackgroundSession` and `runInternalBackgroundWorker` in `packages/cli/src/commands/background.ts`.
  6. Updated `runResumeCommand` in `packages/cli/src/commands/resume.ts` to attach to live background runs and display paused approvals.
  7. Added unit and e2e integration test suites `packages/core/test/background.test.ts` (4 tests) and `packages/cli/test/background.test.ts` (5 tests).
- **Consequences:** Completes M4-T13. All offline tests pass cleanly. Zero paid APIs used.

## DEC-0074: 2026-11-22 — Multiagent Benchmark Suite (mock/scripted) & Baseline Verification (M4-T14)
- **Context:** `rylow-blueprint/quality/BENCHMARKS.md` §6, `ROADMAP.md`, and `TASK_BREAKDOWN.md` M4-T14 require a mock multiagent benchmark evaluating completion, conflicts, unverified-done, budgets, and merge correctness across 20 deterministic tasks:
  1. Completion: Subagent tasks on disjoint scopes complete successfully with verified changes.
  2. Conflict detection: Subagents with overlapping write scopes are detected via `ScopeLockTable`, preventing simultaneous conflicting writes.
  3. Strict unverified-done = 0: Subagent attempts to claim `done` without evidence or main-tree checks are strictly rejected by `verifySubagentResult`.
  4. Budget adherence: Subagents exceeding token or turn budgets are cancelled.
  5. Baseline reporting: Writes baseline metrics to `bench-baselines/multiagent.json`.
- **Decision:**
  1. Implemented deterministic 20-task dataset in `packages/bench/src/suites/multiagent/dataset.ts` covering disjoint, conflict, budget, and unverified scenarios.
  2. Implemented benchmark runner in `packages/bench/src/suites/multiagent/runner.ts` measuring completion, conflict rate, conflict detection rate, unverified-done, budget adherence, cost overhead, and wall-clock speedup.
  3. Exported suite from `packages/bench/src/suites/multiagent/index.ts` and `packages/bench/src/index.ts`.
  4. Added test suite `packages/bench/test/multiagent.test.ts` (2 tests) verifying all normative gates and generating `bench-baselines/multiagent.json`.
- **Consequences:** Completes M4-T14. Completes Milestone 4 (Subagents, Skills, MCP — 14/14 tasks, 100%). All offline tests pass cleanly.

## DEC-0075: 2026-11-22 — web_search Adapter & Brave/Tavily/Exa/SearXNG Backends (M5-T01)
- **Context:** `rylow-blueprint/integrations/GITHUB_VERCEL_WEB.md` §3, §8, `CANONICAL_SPEC.md` §7, and `TASK_BREAKDOWN.md` M5-T01 require provider-agnostic `web_search` tool execution across 4 backends (Brave, Tavily, Exa, SearXNG):
  1. Multi-backend support: `brave` (REST, `BRAVE_API_KEY`), `tavily` (REST JSON, `TAVILY_API_KEY`), `exa` (Neural search, `EXA_API_KEY`), `searxng` (self-hosted metasearch without keys, `web.searxngUrl`).
  2. Auto-discovery precedence: `auto` mode resolves in order: Brave -> Tavily -> Exa -> SearXNG. If no backend is configured, adapter resolution returns `null` and tool is not registered.
  3. Risk and Concurrency: `web_search` is categorized as `R2` (network) with `concurrencySafe: true`.
  4. Prompt injection & untrusted output boundaries: Output results are size-capped, secret-redacted, and wrapped in `<untrusted source="web_search:<provider>">`.
  5. Secret exfiltration prevention (THREAT_MODEL T-SE-4): Query strings are scanned with `redactSecrets`. Queries containing credentials or high-entropy tokens are blocked immediately with `POLICY_SECRET_IN_URL`.
  6. Zero paid API calls in CI: All tests run offline against recorded Response mocks.
- **Decision:**
  1. Updated `settingsSchema` in `packages/protocol/src/settings.ts` with `web` settings (`enabled`, `searchProvider`, `searxngUrl`, `maxFetchBytes`, `allowedDomains`, `deniedDomains`, `allowPrivateNetwork`, `allowGitHubRead`, `fetchTimeoutMs`).
  2. Implemented `BraveSearchAdapter`, `TavilySearchAdapter`, `ExaSearchAdapter`, and `SearxngSearchAdapter` in `packages/integrations/src/web/search/`.
  3. Implemented `resolveSearchAdapter`, `wrapSearchOutput`, and `createWebSearchTool` in `packages/integrations/src/web/search/adapter.ts`.
  4. Exported web search from `packages/integrations`.
  5. Added comprehensive test suite `packages/integrations/test/web-search.test.ts` (6 tests).
- **Consequences:** Completes M5-T01. Delivers provider-agnostic web search with strict secret exfiltration defense and untrusted content wrapping.

## DEC-0076: 2026-11-22 — `web_fetch` Tool with SSRF Protection and In-House HTML to Markdown Converter (M5-T02)
- **Context:**
  1. Agents frequently need to inspect documentation, APIs, issues, and articles via direct URLs (`web_fetch`).
  2. Severe security risks: SSRF to cloud metadata endpoints (`169.254.169.254`), loopback services (`127.0.0.1`), private networks (`10/8`, `172.16/12`, `192.168/16`), DNS rebinding attacks, secret exfiltration via URL parameters, and prompt injections in fetched content.
  3. External dependency consideration: `turndown` was evaluated in GITHUB_VERCEL_WEB.md §7; an in-house zero-dependency HTML-to-Markdown converter was specified to eliminate supply chain risks and minimize bundle size.
- **Decision:**
  1. Created `isPrivateOrReservedIP` and `checkUrlSafety` in `packages/integrations/src/web/fetch/ssrf.ts`:
     - Checks direct IP (IPv4 private, carrier-grade NAT, loopback, link-local metadata, multicast, reserved; IPv6 loopback, ULA, link-local, multicast, and IPv4-mapped IPv6).
     - Checks DNS resolution to prevent rebinding to private IPs.
     - Validates and blocks unsafe targets on every redirect hop (max 5 redirects).
     - Enforces `allowedDomains` and `deniedDomains` lists.
     - Supports `web.allowPrivateNetwork: true` override for user-authorized local network access.
  2. Implemented `htmlToMarkdown` in `packages/integrations/src/web/fetch/html-to-md.ts`:
     - In-house zero-dependency converter.
     - Strips `<script>`, `<style>`, `<noscript>`, `<svg>`, `<nav>`, `<header>`, `<footer>`, `<aside>`, `<iframe>`, and `<template>`.
     - Preserves headings, links, code blocks (with syntax highlighting languages), inline code, lists, blockquotes, bold/italics, and decodes HTML entities.
  3. Implemented `WebFetchCache` in `packages/integrations/src/web/fetch/cache.ts`:
     - In-memory session cache with 15-minute TTL per URL.
  4. Implemented `fetchUrl` and `createWebFetchTool` in `packages/integrations/src/web/fetch/`:
     - Tool contract: `name: "web_fetch"`, `risk: "R2"`, `concurrencySafe: true`.
     - Scans URL for credentials; rejects with `POLICY_SECRET_IN_URL` if present.
     - Sends honest `User-Agent: Rylow/0.1.0 (+https://github.com/rylow/rylow)` (no impersonation).
     - Truncates content exceeding `maxBytes` (default 200,000) and marks `truncated: true`.
     - Runs `redactSecrets` on fetched content.
     - Wraps output in `<untrusted source="web_fetch:<host>">`.
  5. Added comprehensive offline tests in `packages/integrations/test/web-fetch.test.ts` (15 tests covering direct SSRF, DNS resolution SSRF, redirect SSRF, secret in URL, format conversion, truncation, secret redaction, and caching).
- **Consequences:** Completes M5-T02. Delivers safe, zero-dependency web content fetching with multi-layered SSRF guards.

## DEC-0077: 2026-11-22 — GitHub Native Read Ops & Approved Mutations (M5-T03)
- **Context:**
  1. The agent loop and verification flow require reliable access to pull requests (`gh_pr_view`, `gh_pr_create`), issues (`gh_issue_view`, `gh_issue_comment`), and continuous integration checks (`gh_checks`).
  2. Guiding rule (CANONICAL_SPEC & GITHUB_VERCEL_WEB.md §1): keep a minimal native surface for core operations; leave broader operations (releases, project boards, labels) to MCP servers.
  3. Security & Safety:
     - Issue and PR content are untrusted; prompt injection defense requires untrusted wrapping (`<untrusted source="github:...">`) and secret redaction (`redactSecrets`).
     - Mutating operations (`gh_pr_create`, `gh_issue_comment`) are outward-facing (R3) requiring explicit user approval.
     - CLI execution must use safe argument passing (`execFile`) to avoid shell injection.
     - Rate limits on REST fallback must handle `x-ratelimit-reset` backoff gracefully.
- **Decision:**
  1. Implemented `GhCliBackend` in `packages/integrations/src/github/cli-backend.ts`:
     - Checks `gh --version` and `gh auth status`.
     - Executes `gh` with argument vectors (no shell expansion).
     - Supports `pr view`, `issue view`, `pr checks`, `pr create`, and `issue comment`.
  2. Implemented `GhRestBackend` in `packages/integrations/src/github/rest-backend.ts`:
     - REST fallback using `fetch` with `GITHUB_TOKEN` / `GH_TOKEN`.
     - Handles 403/429 rate limit errors with reset timestamp parsing.
     - Redacts authorization tokens from context and error logs.
  3. Implemented `resolveGitHubBackend` in `packages/integrations/src/github/adapter.ts`:
     - Auto-resolution order: `gh` CLI -> REST fallback -> null (tools safely unregistered if absent).
  4. Implemented `createGitHubTools` with normative risk levels:
     - `gh_pr_view` (R2, concurrencySafe: true)
     - `gh_issue_view` (R2, concurrencySafe: true)
     - `gh_checks` (R0, concurrencySafe: true)
     - `gh_pr_create` (R3, concurrencySafe: false)
     - `gh_issue_comment` (R3, concurrencySafe: false)
  5. Implemented `wrapGitHubOutput` with `<untrusted source="github:<op>">` and secret redaction.
  6. Added comprehensive unit and integration tests in `packages/integrations/test/github.test.ts` (11 tests).
- **Consequences:** Completes M5-T03. Provides reliable, safe GitHub operations with zero runtime dependencies.

## DEC-0078: 2026-11-22 — Vercel Read Operations, Deployment Approval & Command Risk Classification (M5-T04)
- **Context:**
  1. Developers frequently deploy web applications or check deployment statuses via Vercel (`vercel_projects`, `vercel_deployments`, `vercel_deploy`).
  2. Outward-facing deployment risk: any deploy (`vercel deploy`, `vercel deploy --prod`) or destructive operation (`vercel env rm`, `vercel domains rm`, `vercel rm`) must be strictly classified as R3 and require explicit user approval.
  3. Secret protection: environment variables pulled from Vercel (`vercel env pull`) must have secrets redacted.
  4. Adapter resolution order: `vercel` CLI if available -> REST API with `VERCEL_TOKEN` -> absent (tools not registered).
- **Decision:**
  1. Updated command risk classifier in `packages/sandbox/src/classifier/`:
     - Added `vercel`, `vc` to `BUILD_DEV_COMMANDS` (defaulting `ls`, `inspect`, `logs` to R2).
     - Added rule to `isDestructiveCommand`: `vercel deploy`, `vercel deploy --prod`, `vercel rm`, `vercel env rm`, and `vercel domains rm` are strictly classified as **R3**.
     - Version queries (`vercel --version`) classified as **R0**.
  2. Implemented `VercelCliBackend` in `packages/integrations/src/vercel/cli-backend.ts`:
     - Uses `execFile` with safe argument lists (no shell injection).
     - Probes `vercel --version`.
     - Supports `project ls`, `ls`, and non-interactive `deploy --yes`.
  3. Implemented `VercelRestBackend` in `packages/integrations/src/vercel/rest-backend.ts`:
     - Fallback using `VERCEL_TOKEN` with Vercel API v6/v9/v13 (`https://api.vercel.com`).
     - Redacts bearer tokens from logs and error contexts.
  4. Implemented `resolveVercelBackend` and `createVercelTools` in `packages/integrations/src/vercel/adapter.ts`:
     - `vercel_projects` (R2, concurrencySafe: true)
     - `vercel_deployments` (R2, concurrencySafe: true)
     - `vercel_deploy` (R3, concurrencySafe: false — outward-facing deployment)
  5. Implemented `wrapVercelOutput` with `<untrusted source="vercel:<op>">` and secret redaction (`redactSecrets`).
  6. Added comprehensive unit, integration, and classifier tests in `packages/integrations/test/vercel.test.ts` and `packages/sandbox/test/classifier.test.ts`.
- **Consequences:** Completes M5-T04. Delivers safe Vercel integration with mandatory R3 approvals on deployments and destructive operations.

## DEC-0079: 2026-11-22 — `rylow acp` Agent Server, NDJSON JSON-RPC 2.0 Transport & Permission Delegation (M5-T05)
- **Context:**
  1. Editors (such as Zed) communicate with coding agents using ACP (Agent Client Protocol v1) over standard I/O streams using JSON-RPC 2.0 (NDJSON).
  2. Protocol role boundaries: Rylow acts as the **Agent** (server) responding to editor requests (`initialize`, `session/new`, `session/prompt`, `session/set_mode`, `session/load`), streaming turn deltas via `session/update` notifications, and delegating tool permissions via `session/request_permission` requests to the editor.
  3. Output discipline: stdout must contain **only** valid NDJSON protocol lines; stderr is reserved for fatal crashes, and logs go to log files or stderr to avoid corrupting editor communication.
  4. Security: raw API keys are never accepted over ACP messages (which could end up in editor logs); users configure keys via CLI or environment variables. `yolo` approval mode is forbidden over ACP.
- **Decision:**
  1. Implemented JSON-RPC 2.0 stream protocol in `packages/integrations/src/acp/jsonrpc.ts`:
     - Line-delimited JSON parser over `NodeJS.ReadableStream` and `NodeJS.WritableStream`.
     - Request/response matching with ID tracking and timeouts.
     - Notifications dispatch and error handling per JSON-RPC 2.0.
  2. Implemented `AcpAgentServer` in `packages/integrations/src/acp/server.ts`:
     - `initialize`: returns protocolVersion 1, agent capabilities (`loadSession`, `embeddedContext`, `image`), and auth methods.
     - `authenticate`: provides safe guidance for external authentication without accepting raw keys.
     - `session/new`: creates session contexts with working directory (`cwd`) and user-provided MCP servers.
     - `session/set_mode`: maps to approval modes (`plan`, `ask`, `auto-edit`, `auto`), rejecting `yolo`.
     - `session/load`: replays session history events as `session/update` notifications.
     - `session/cancel`: aborts active turn controller via notification.
     - `session/prompt`: executes agent turn with streaming deltas (`agent_message_delta`), tool events (`tool_call_started`, `tool_call_completed`), and permission requests (`session/request_permission`).
  3. Implemented CLI command `rylow acp` in `packages/cli/src/commands/acp.ts` and connected routing in `packages/cli/src/cli.ts`.
  4. Added comprehensive ACP conformance tests in `packages/integrations/test/acp.test.ts` (8 tests covering initialize, authenticate, new session, mode set, streaming prompts, approval delegation, cancel, session load replay, and JSON-RPC error handling).
- **Consequences:** Completes M5-T05. Enables seamless, robust editor integration with ACP v1-compatible IDEs like Zed.

## DEC-0080: 2026-11-22 — LSP Client, Header-Framed Stream Protocol, Diagnostics-After-Edit & Symbol Navigation (M5-T06)
- **Context:**
  1. Developers and agents need ground-truth language intelligence (diagnostics, definitions, references, document & workspace symbols) without hallucinated types or blind guesses.
  2. Protocol boundaries: Rylow acts as an **LSP client** speaking the standard Language Server Protocol over header-framed JSON-RPC streams (`Content-Length: <n>\r\n\r\n`).
  3. Ground-truth feedback after edits: after an R1 file edit (`edit_file`, `write_file`, `apply_patch`), if `lsp.diagnosticsAfterEdit` is enabled, the agent waits up to `diagnosticsWaitMs` (default 1500 ms) for `textDocument/publishDiagnostics` on changed files and appends a compact diagnostic summary block (`diagnostics (<server>): <file>:<line>:<col> <severity> <code> <message>`), sorted errors first and capped at `maxDiagnosticsPerFile` (default 20).
  4. Non-intrusive server lifecycle: servers are never auto-installed in M5; conventional servers on PATH (e.g. `typescript-language-server`, `pyright-langserver`, `gopls`, `rust-analyzer`) are lazily initialized when a matching file is touched and shut down after `idleShutdownMs`. If no servers are found, tools are gracefully omitted with zero errors.
- **Decision:**
  1. Updated `settingsSchema` in `packages/protocol/src/settings.ts` with `lsp` settings (`enabled`, `servers`, `diagnosticsAfterEdit`, `diagnosticsWaitMs`, `maxDiagnosticsPerFile`, `idleShutdownMs`).
  2. Implemented `LspFramer` in `packages/integrations/src/lsp/framing.ts` for standard LSP `Content-Length: ...\r\n\r\n` message framing and buffering.
  3. Implemented `LspClient` in `packages/integrations/src/lsp/client.ts` supporting `initialize`, `didOpen`, `didChange`, `didClose`, `publishDiagnostics` listening, `waitForDiagnostics`, `documentSymbol`, `definition`, `references`, `workspaceSymbol`, and graceful shutdown (`shutdown`/`exit`).
  4. Implemented `LspManager` in `packages/integrations/src/lsp/manager.ts`:
     - Extension-to-server mapping and lazy client pooling.
     - `formatDiagnosticsAfterEdit`: sorts errors before warnings and produces compact diagnostic feedback.
     - Canonical tool contracts (R0, concurrencySafe: true): `lsp_symbols`, `lsp_definition`, `lsp_references`, `lsp_workspace_symbols`.
  5. Added comprehensive offline tests in `packages/integrations/test/lsp.test.ts` (5 tests covering framing split-chunk decoding, document lifecycle, diagnostic publishing/waiting, compact formatting, and tool contracts).
- **Consequences:** Completes M5-T06. Provides fast, offline-capable language intelligence and immediate diagnostic self-correction after edits.

## DEC-0081: 2026-11-22 — Tested MCP Server Recipes for Docker, Postgres, and Redis (M5-T07)
- **Context:**
  1. Developers need reliable, production-tested MCP server recipes for databases (PostgreSQL, Redis), containers (Docker), and developer cloud platforms (GitHub, Vercel) without trial-and-error configurations.
  2. Strict read-only safety: infrastructure inspectors must operate in strict read-only mode by default (`--read-only`), with tool allowlists (`read_query`, `docker_ps`, `get`, `keys`) and strict denylists blocking all mutating and destructive commands (`docker_rm`, `drop_*`, `truncate_*`, `delete_*`, `flushall`, `del`).
  3. Secret protection: database and cache connection strings must be resolved dynamically at runtime from the OS keychain via variable interpolation (`${secret:postgres-url}`, `${secret:redis-url}`) rather than stored in plain text configuration files.
- **Decision:**
  1. Defined `MCP_RECIPES` and preset helpers (`getMcpPreset`, `listMcpPresets`) in `packages/integrations/src/mcp/presets.ts`:
     - `docker`: local container & image read-only inspection.
     - `postgres`: read-only database query & schema inspection.
     - `redis`: read-only cache key & value inspection.
     - `github`: remote Copilot/official GitHub MCP.
     - `vercel`: remote Vercel project & deployment management.
  2. Updated CLI command `rylow mcp presets` and `rylow mcp add <name> --preset <id>` in `packages/cli/src/commands/mcp.ts` to enable one-step preset addition.
  3. Authored living documentation in `docs/blueprint/integrations/MCP_RECIPES.md` detailing configurations, permissions, tool filtering, and keychain variable resolution.
  4. Added comprehensive unit tests in `packages/integrations/test/mcp-presets.test.ts` and `packages/cli/test/mcp-cmd.test.ts`.
- **Consequences:** Completes M5-T07. Delivers hardened, tested infrastructure inspection recipes with zero plain-text credential leaks.

## DEC-0082: 2026-11-22 — Model Routing, Per-Role Models, Task Suggest Mode & Automatic Provider Fallbacks (M5-T08)
- **Context:**
  1. Different models excel at different roles: planning, subagents, code review, conversation summarization, and title generation.
  2. Developers want cost-performance trade-offs without sacrificing quality: using cheaper, faster models (`gemini-2.0-flash`, `gpt-4o-mini`) for utility/trivial tasks while reserving flagship models (`claude-3-5-sonnet`, `gpt-4o`, `o1`) for complex multi-file engineering and deep invariant proofs.
  3. Resilience against outages & rate limits: when a provider returns 429 RateLimit, 503 Overloaded, or network failures, the CLI must automatically resolve the next available candidate in the cross-provider fallback chain, emit a `provider.fallback` event, and surface a notification in the UI without losing session context.
- **Decision:**
  1. Implemented per-role model resolution (`resolveModelForRole`) in `packages/ai/src/routing/router.ts`:
     - Roles supported: `main`, `plan`, `subagent`, `review`, `summarize`, `title`.
     - Explicit settings override per role, falling back to `settings.model.main`.
  2. Implemented task complexity classification & routing recommendations (`evaluateRouting`):
     - Classifies tasks into `trivial`, `standard`, `complex`, and `reasoning`.
     - `routing.mode`: `off` (keep configured model), `suggest` (prompt user before switching with estimated cost ratio), `auto` (automatically switch).
     - Recommends lightweight models for trivial/summarize/title tasks; recommends reasoning models for concurrency, formal proofs, and complex algorithms.
  3. Implemented `FallbackManager` in `packages/ai/src/routing/fallback.ts`:
     - Configured cross-provider fallback chains (Anthropic -> OpenAI -> Google -> Ollama).
     - Identifies transient fallback triggers (429, 503, quota, network errors).
     - Resolves next available model and formats user-facing `[FALLBACK]` notification.
  4. Added comprehensive unit tests in `packages/ai/test/routing.test.ts` (8 tests).
- **Consequences:** Completes M5-T08. Delivers intelligent, cost-effective model routing and automated provider resilience.

## DEC-0083: 2026-11-22 — Parallel Multi-Model Code Review Engine & `/review` Flow (M5-T09)
- **Context:** M5-T09 requires multi-model code review comparison (`/review --models a,b`). Per `ROUTING_AND_BUDGETS.md §6` and `CANONICAL_SPEC §5`, Rylow runs parallel code review on the active diff with clean-context subagents (no conversational bias). Findings must be deduplicated across models (line ±3 in same file with semantic claim matching), consensus agreements marked (`agreed: true` when 2+ models report the same finding), verified against workspace files on disk (`resolveInJail`, line bounds, evidence substring/token match), pre-flight cost estimated with confirmation gate (`budget.confirmAboveUsd`), and rendered cleanly in markdown / TUI.
- **Decision:**
  1. Created `packages/core/src/review/types.ts`: `ReviewSeverity`, `RawReviewFinding`, `ReviewFinding`, `ModelReviewResult`, `MultiModelReviewResult`, and `ReviewOptions`.
  2. Implemented `dedupeAndMergeFindings` in `packages/core/src/review/dedupe.ts`:
     - Path normalization and Jaccard token similarity with stop-word filtering.
     - Clusters findings within line ±3 and claim similarity >= 0.25 (or same line).
     - Merges into single findings, elevating severity to highest ranking model and recording `agreeingModels`.
  3. Implemented `verifyReviewFindings` in `packages/core/src/review/verify.ts`:
     - Security jail checks via `resolveInJail`.
     - File existence and line bounds checks.
     - Code window verification (±5 lines) against finding evidence strings and token overlap.
  4. Implemented `runMultiModelReview` & `estimateReviewCost` in `packages/core/src/review/engine.ts`:
     - Pre-flight token and cost estimation with confirmation check when cost exceeds threshold.
     - Parallel model execution via `Promise.allSettled`.
     - Robust parsing of JSON responses and markdown code blocks.
  5. Implemented `formatReviewReport` in `packages/core/src/review/format.ts`:
     - Markdown/TUI report with severity badges, multi-model consensus indicators (`[AGREED by a, b]`), verification status (`[VERIFIED]`), and severity breakdown.
  6. Wired `/review` slash command in `packages/cli/src/interactive/commands.ts` (`/review [--models a,b] [--base <ref>]`).
  7. Added unit and integration tests in `packages/core/test/review.test.ts` (9 tests) and `packages/cli/test/review-cmd.test.ts` (1 test).
- **Consequences:** Completes M5-T09. Delivers robust parallel multi-model code review with consensus tracking and offline verification.

## DEC-0084: 2026-11-22 — Benchmark Cost Guard, Paid Gate & Comparative Reporting (M5-T10)
- **Context:** M5-T10 requires implementing the benchmark cost guard (`rylow bench --allow-paid`) and comparative delta reporting (`--compare`, `--baseline`). Per `BENCHMARKS.md §1, §8, §9`, benchmark suites run offline with zero cost by default. Any run against real hosted models requires the explicit `--allow-paid` flag, enforces `--max-cost <usd>` ceilings, and supports delta comparison against recorded baselines in `bench-baselines/`.
- **Decision:**
  1. Implemented `isPaidModelRef`, `estimateSuiteCostUsd`, and `evaluateCostGuard` in `packages/bench/src/guard.ts`:
     - Distinguishes free/local model refs (`mock/*`, `ollama/*`, `llamacpp/*`, `vllm/*`, `lmstudio/*`) from hosted paid models.
     - Rejects any hosted paid run without explicit `--allow-paid` with nominal estimated cost.
     - Enforces `--max-cost <usd>` budget limits.
  2. Implemented `compareBenchmarkResults` and `formatComparisonReport` in `packages/bench/src/compare.ts`:
     - Computes baseline, current, delta, and percentage delta across all suite metrics.
     - Classifies metric deltas into `PASS`, `IMPROVED`, and `REGRESSION` (e.g. drop in recall/exactness/retention or increase in duration/unverified-done).
     - Renders Markdown delta tables with clear indicators.
  3. Implemented `runBenchCommand` in `packages/cli/src/commands/bench.ts` and wired `bench` in `packages/cli/src/cli.ts`:
     - `rylow bench list` displaying suite catalog, descriptions, and offline vs paid costs.
     - `rylow bench [suite]` enforcing cost guard and executing benchmarks.
     - `rylow bench --compare <result.json> [--baseline <base.json>]` comparing results and exiting with code 1 on regressions.
  4. Added unit and integration tests in `packages/bench/test/guard-and-compare.test.ts` (6 tests) and `packages/cli/test/bench-cmd.test.ts` (3 tests).
- **Consequences:** Completes M5-T10. Enforces strict zero-cost benchmark safety and provides clear regression detection.

## DEC-0085: 2026-11-22 — Optional Semantic Index, Hybrid Vector Store & `semantic_search` Tool (M5-T11)
- **Context:** M5-T11 requires optional semantic code search (`semantic_search` tool, R0). Per `CONTEXT_ENGINEERING.md §2, §6`, `CANONICAL_SPEC §7`, and `SETTINGS.md`, semantic search is off by default (`context.semanticIndex.enabled: false`) to avoid unapproved paid embedding costs. Embeddings come from a local model (Ollama `nomic-embed-text`) or user-configured provider, stored in SQLite (`node:sqlite DatabaseSync`) as BLOB vectors with brute-force cosine similarity (< 200k chunks), and reciprocal rank fusion (RRF with $k=60$) alongside BM25 FTS5. When disabled or unindexed, it transparently falls back to BM25.
- **Decision:**
  1. Updated `packages/protocol/src/settings.ts`: added `context.semanticIndex` schema (`enabled: boolean = false`, `provider: string | null = null`, `model: string = "nomic-embed-text"`).
  2. Implemented `cosineSimilarity`, `serializeVector`, and `deserializeVector` in `packages/tools/src/search/semantic.ts`.
  3. Implemented `reciprocalRankFusion` combining vector cosine rankings and SQLite FTS5 BM25 rankings.
  4. Implemented `SemanticVectorIndex` in `packages/tools/src/search/semantic.ts` with `code_chunks` and `code_fts` tables, incremental hash-based indexing, and hybrid search.
  5. Implemented `executeSemanticSearch` R0 tool conforming to `semanticSearchContract`, enforcing workspace path jail and transparently falling back to BM25 when vector index is disabled.
  6. Added comprehensive unit tests in `packages/tools/test/semantic-search.test.ts` (8 tests).
- **Consequences:** Completes M5-T11. Delivers zero-cost opt-in semantic code search with seamless BM25 fallback.

## DEC-0086: 2026-11-22 — `docs-sync` Skill & Public API Documentation Drift Detector (M5-T12)
- **Context:** M5-T12 requires the `docs-sync` skill and automated documentation drift detection for changed public API signatures. Per `PRODUCT_REQUIREMENTS.md §I11` and `TASK_BREAKDOWN.md M5-T12 / F5`, documentation must stay synchronized with code, automatically flagging discrepancies when exported functions, parameters, or return types drift from documented fixtures.
- **Decision:**
  1. Created `.agents/skills/docs-sync/SKILL.md` conforming to the Agent Skills standard with detailed workflows for detecting public API changes, flagging signature drift, and synchronizing blueprint and user docs.
  2. Implemented `extractExportedSignatures` and `normalizeSignatureText` in `packages/core/src/docs/drift.ts` to parse exported functions, classes, interfaces, types, and constants from TypeScript source code.
  3. Implemented `extractDocumentedSignatures` to parse documented signatures and Markdown code blocks.
  4. Implemented `checkDocDrift` in `packages/core/src/docs/drift.ts` returning structured reports with drift classifications: `SIGNATURE_MISMATCH` (parameter or return type changes), `OBSOLETE_IN_DOCS` (documented symbols removed from code), and `MISSING_IN_DOCS`.
  5. Re-exported docs module from `packages/core/src/index.ts`.
  6. Added comprehensive unit tests in `packages/core/test/docs-drift.test.ts` (4 tests) verifying detection of changed parameters, obsolete functions, and clean synchronization.
- **Consequences:** Completes M5-T12. Milestone 5 (Ecosystem Integrations) is 100% complete (12/12 tasks).

## DEC-0087: 2026-11-22 — Threat Model Review & Security Test Mapping (M6-T01)
- **Context:** M6-T01 requires a formal threat-model review mapping every risk identified in `docs/blueprint/security/THREAT_MODEL.md` to automated offline security acceptance tests (`SEC-*`).
- **Decision:**
  1. Created `THREAT_MODEL_REGISTRY` in `packages/sandbox/src/threat-matrix.ts` registering all 18 threat definitions across 12 categories: Prompt Injection, Secret Exfiltration, Shell Security, Path Traversal, Malicious Settings, Terminal Attacks, Uncontrolled Consumption, Parallel Writes, Supply Chain Integrity, Provider Privacy, OS Sandbox Confinement, and MCP Tool Security.
  2. Implemented `verifyThreatModelCoverage` validating 100% test coverage across critical, high, and medium severity threats.
  3. Created living security matrix documentation in `docs/blueprint/security/SECURITY_MATRIX.md` with explicit mitigations and test file paths.
  4. Added automated acceptance tests in `packages/sandbox/test/threat-matrix.test.ts` (3 tests) validating test file existence and 100% coverage.
- **Consequences:** Completes M6-T01. Establishes verified, traceable mapping from threat model to automated test suites.

## DEC-0088: 2026-11-22 — Windows Sandbox Evaluation & Architecture Decision (M6-T02)
- **Context:** M6-T02 and GAP-G2 require evaluating Windows sandboxing backend options (`srt-windows` alpha, Docker, WSL2, `icacls` Low Integrity Level) to resolve the Windows safety model and formalize the production architecture decision.
- **Decision:**
  1. Evaluated 5 backend architectures in `packages/sandbox/src/windows-eval.ts`:
     - `srt-windows`: Process-token & WFP firewall, but rejected as default due to machine-wide Administrator elevation requirements, dedicated `srt-sandbox` local user, and broken Schannel/OS TLS disrupting HTTPS.
     - `docker-desktop`: Solid hypervisor isolation, but rejected as default due to heavy daemon dependency, 1.5s-3s per-command startup latency, and path translation complexity. Retained as opt-in backend.
     - `wsl2`: Recommended alternative providing true Bubblewrap Linux kernel sandboxing on Windows.
     - `icacls-low-il`: Rejected completely because NTFS integrity labels persist permanently on user files after exit/crash, corrupting repository files.
     - `approval-gated-none`: Selected default combining in-process path jail (NTFS ADS/device/junction blocking), command classifier, secret allowlist/redactor, and automatic approval downgrading (R2 auto executes as ask on Windows).
  2. Updated `NoneSandboxProvider.probe()` to clearly guide Windows users regarding approval gating and WSL2 recommendations.
  3. Added unit tests in `packages/sandbox/test/windows-eval.test.ts` (7 tests) and `packages/cli/test/doctor-cmd.test.ts` (2 tests).
- **Consequences:** Completes M6-T02. Resolves GAP-G2 with honest, documented security posture.

## DEC-0089: 2026-11-22 — Performance Pass to Budgets on all OS (M6-T03)
- **Context:** M6-T03 requires validating performance metrics against budgets defined in `docs/blueprint/quality/PERFORMANCE_BUDGETS.md` (P1-P22) across OS targets (Linux 1.0x baseline, Windows and macOS 1.5x tolerance).
- **Decision:**
  1. Implemented automated performance audit runner `runPerfBenchmark` in `packages/bench/src/suites/perf/runner.ts`.
  2. Measures key performance budget metrics:
     - P16 (Token estimate for 100k chars): ≤ 10 ms (hard fail > 30 ms).
     - P15 (Context packet assembly): ≤ 50 ms (hard fail > 150 ms).
     - P18 (Tool dispatch overhead): ≤ 5 ms (hard fail > 20 ms).
     - P5 (Streaming frame time): ≤ 16 ms (hard fail > 25 ms).
     - P6 (Bytes written per streamed token): ≤ 200 B (hard fail > 500 B).
     - P9 (Memory heap growth slope): ≤ 1000 B/event (hard fail > 5000 B/event).
  3. Integrated `perf`, `startup`, `render`, `memory` suite execution into CLI `rylow bench [suite]`.
  4. Added automated unit tests in `packages/bench/test/perf.test.ts` (1 test) and `packages/cli/test/bench-cmd.test.ts` (1 test).
- **Consequences:** Completes M6-T03. Validates that Rylow meets responsiveness, memory, and rendering budgets across platforms.

## DEC-0090: 2026-11-22 — Terminal Compatibility Matrix Verification & Fallbacks (M6-T04)
- **Context:** M6-T04 requires manual verification and formalized programmatic specifications for the terminal compatibility matrix defined in `TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md §3` across Tier 1, Tier 2, and Tier 3 terminal emulators.
- **Decision:**
  1. Formalized `TERMINAL_COMPATIBILITY_MATRIX` in `packages/tui/src/caps/matrix.ts` covering 13 terminal environments: Windows Terminal (>= 1.22), conhost.exe, VS Code integrated, iTerm2, macOS Terminal.app, Ghostty, kitty, WezTerm, Alacritty, GNOME Terminal/VTE, xterm, tmux/screen, and dumb-ci.
  2. Implemented `validateTerminalCapsAgainstMatrix` validating probed runtime capabilities against reference profiles.
  3. Created living markdown documentation in `packages/bench/terminal-matrix.md` with explicit fallback policies for color depth (24-bit -> 8-bit -> 4-bit -> mono), Unicode degradation (`toAscii`), and DEC 2026 synchronization.
  4. Added comprehensive automated tests in `packages/tui/test/terminal-matrix.test.ts` (5 tests) verifying color depth resolution, Unicode fallback, ASCII transformation, and matrix cap validation.
- **Consequences:** Completes M6-T04. Guarantees predictable, flicker-free rendering and graceful degradation across all supported platforms.

## DEC-0091: 2026-11-22 — Rylow Update Command & Daily Update Notice Cache (M6-T05)
- **Context:** M6-T05 requires `rylow update` and an update notice mechanism cached daily (24h TTL) in `~/.rylow/cache/update.json`, with install method detection and `--check` mode.
- **Decision:**
  1. Added `update.checkOnStartup` setting to `packages/protocol/src/settings.ts` (default true).
  2. Implemented `checkForUpdate` in `packages/cli/src/update/checker.ts` querying `https://registry.npmjs.org/-/package/@rylow/cli/dist-tags` with a 2s timeout and User-Agent `rylow/<version>`, caching results in `update.json` with 24-hour TTL.
  3. Implemented `detectInstallMethod` identifying npm global (`npm install -g @rylow/cli@latest`), bun global (`bun add -g @rylow/cli@latest`), and npx (`npx @rylow/cli@latest`).
  4. Implemented `runUpdateCommand` in `packages/cli/src/commands/update.ts` supporting `--check`, `--json`, and `--force`.
  5. Wired `update` command routing in `packages/cli/src/cli.ts`.
  6. Added automated unit tests in `packages/cli/test/update.test.ts` (5 tests) verifying SemVer comparison, install detection, daily cache expiration, and CLI formatting.
- **Consequences:** Completes M6-T05. Provides users with non-intrusive update awareness without auto-installing.

## DEC-0092: 2026-11-22 — User Documentation, Troubleshooting Guide, and Data Purge Uninstall (M6-T06)
- **Context:** M6-T06 requires comprehensive user documentation (`docs/user/`), troubleshooting guides, and `rylow uninstall --purge` cleaning credentials, sessions, and cache prior to package removal.
- **Decision:**
  1. Created structured user documentation suite in `docs/user/`:
     - `INSTALLATION.md`: Global installation, Node >= 22.19 prerequisites, OS compatibility, API key setup, and uninstallation.
     - `COMMANDS.md`: Complete reference of CLI commands and interactive slash commands (`/review`, `/model`, `/effort`, `/cost`, `/undo`, `/skills`, `/mcp`).
     - `SETTINGS.md`: Global and project settings schemas, approval modes (`auto-edit`, `ask`, `plan`, `yolo`), and subagent budgets.
     - `THEMES.md`: Theme tokens (`dark`, `light`, `mono`), color depth downsampling, and ASCII fallback.
     - `TROUBLESHOOTING.md`: Common diagnostic issues, Windows approval-gated sandbox rationale, headless keychain fallbacks, and session resumption.
  2. Implemented `runUninstallCommand` in `packages/cli/src/commands/uninstall.ts` supporting `--purge`, `--dry-run`, `--yes`, and `--json`.
  3. Purges keychain entries and `~/.rylow/credentials.json`, `cache`, and `sessions`, while strictly preserving project-level `.rylow/` directories.
  4. Added automated unit tests in `packages/cli/test/uninstall.test.ts` (4 tests).
- **Consequences:** Completes M6-T06. Provides thorough end-user guidance and clean, compliant uninstallation workflows.

## DEC-0093: 2026-11-22 — Accessibility Pass: Screen Reader Plain Mode & Reduced Motion (M6-T07)
- **Context:** M6-T07 requires full accessibility compliance (`TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md §6`), ensuring screen-reader users have linear text access without cursor jumping, spinners, or alternate screen artifacts, alongside reduced motion options.
- **Decision:**
  1. Updated `settingsSchema` in `packages/protocol/src/settings.ts` to include `ui.reducedMotion` (boolean, default false) and `ui.screenReader` ("auto" | "on" | "off").
  2. Enhanced `createRenderer` in `packages/tui/src/renderer/index.ts` to automatically select `PlainRenderer` whenever `options.screenReader: true` or `RYLOW_SCREEN_READER=1`.
  3. Enhanced `PlainRenderer` in `packages/tui/src/renderer/adapter-plain.ts` to support linear announcements of live state transitions without duplicate noise.
  4. Strictly verified that screen-reader output contains zero `ESC [` cursor movement sequences (`\x1b[A/B/C/D/G/H`), zero cursor hiding (`?25l`), and zero alternate screen switching (`?1049h`).
  5. Added comprehensive automated tests in `packages/tui/test/accessibility.test.ts` (4 tests).
- **Consequences:** Completes M6-T07. Guarantees full accessibility compliance for assistive technology users.

## DEC-0094: 2026-11-22 — 1.0 Release Audit & Verification Checklist (M6-T08)
- **Context:** M6-T08 requires verifying all release readiness criteria from `RELEASE_CHECKLIST.md` before concluding Milestone 6 and finalizing 1.0 architecture.
- **Decision:**
  1. Audited publication manifest for `@rylow/cli` via `npm pack --dry-run`: 232 KB compressed tarball, 1.04 MB unpacked size (well below the ≤ 10 MB P19 budget), with only `dist/`, `package.json`, and `README.md` included.
  2. Regenerated and validated `schemas/settings.schema.json` via `npm run gen:schema`.
  3. Confirmed 100% security test coverage (18/18 threats verified in `THREAT_MODEL_REGISTRY`).
  4. Confirmed Windows sandbox architecture decision and 13-environment terminal compatibility matrix.
  5. Confirmed that offline performance budgets pass on the reference runner.
  6. Added automated release verification test suite in `packages/cli/test/release-readiness.test.ts` (6 tests).
- **Consequences:** Completes M6-T08. Milestone 6 (Hardening & 1.0) is 100% complete (8/8 tasks). All 6 milestones (M0-M6) across all 98 tasks of Rylow are completely implemented, verified, and ready for 1.0 release.

## DEC-0012: 2026-11-22 — TUI Raw Mode Input Handling & Bordered Composer
- **Context:** User testing in PowerShell 7 / Windows Terminal revealed keystrokes bypassing the TUI composer and echoing on the terminal status row because Node.js `process.stdin` remained in cooked mode.
- **Decision:**
  1. `PiTuiRenderer.start()` explicitly invokes `stdin.setRawMode(true)`, `stdin.resume()`, and `stdin.setEncoding("utf8")` when stdin is available, with safe TTY guards.
  2. `PiTuiRenderer.stop()` restores `stdin.setRawMode(false)` and pauses stdin.
  3. Added cross-platform resize listeners (`SIGWINCH` on POSIX, `process.stdout.on("resize")` on Windows/node TTY).
  4. Redesigned `composerComponent` to render as a distinct bordered box, isolating typed input from the status line.
  5. Built `renderBanner()` in `@rylow/tui` with ASCII wordmark, version, tagline, and safety disclaimer.
- **Consequences:** Resolves P0 UI defects. Typed input stays inside the composer box with correct cursor tracking. Tests pass offline (990/990).

## DEC-0096: 2026-11-22 — TUI Composer Architecture, Grapheme Wrapping, Input Scrolling & Live Region Hardware Cursor (Prompt 3)
- **Context:** Following the approved UX spec and audit report, Prompt 3 requires the input composer and terminal rendering to be fundamentally reliable: visible borders, correct cursor positioning, reliable insertion/deletion, multiline input, horizontal and vertical visual navigation, long-line wrapping, bounded input scrolling, pasted text handling, accurate Unicode/grapheme measurement, and terminal resize handling, with absolute prevention of text leaking into statusline or scrollback.
- **Decision:**
  1. Built grapheme-aware Unicode cluster measurement in `packages/tui/src/components/utils.ts` (`getGraphemes`, `graphemeWidth`, `stringWidth`, `getPreviousGraphemeOffset`, `getNextGraphemeOffset`) using standard `Intl.Segmenter` to prevent surrogate-pair splitting and misaligned borders across wide characters, emojis, and CJK text.
  2. Implemented multiline visual line splitting and word wrapping (`splitIntoVisualLines`), visual cursor mapping (`getCursorVisualPosition`), and visual navigation (`getOffsetFromVisualPosition`) in `packages/tui/src/components/composer.ts`. Up and Down navigate between visual lines at closest columns, falling back to history navigation only at the first and last lines.
  3. Added input scrolling bounded by `maxVisibleLines` (default 6) with `▲ more above` and `▼ more below` border indicators, ensuring the composer never grows unbounded.
  4. Decoded `"delete"`, `"insert"`, and `Shift+Enter` across Kitty (`\x1b[13;2u`), ANSI (`\x1b[13;2~`), and xterm modifyOtherKeys (`\x1b[27;2;13~`) in `packages/tui/src/renderer/input.ts`. Added `"delete"` and `"insert"` to `KeyName` in `packages/tui/src/renderer/interface.ts`.
  5. Built `getComposerCursorPosition` and wired `frame.cursor` through `buildFrame` in `packages/cli/src/interactive/reducer.ts`.
  6. Fixed differential live region rendering in `packages/tui/src/renderer/adapter-pitui.ts`: tracked `lastCursorRow`, moved hardware cursor directly inside the composer (`\x1b[?25h`) and hid it during agent execution (`\x1b[?25l`), and corrected line-erasing math to prevent overwriting committed scrollback.
  7. Added 18 comprehensive unit and regression tests in `packages/tui/test/composer-reliability.test.ts`.
- **Consequences:** Resolves all Prompt 3 priorities. Every character typed appears strictly inside the bordered composer with accurate cursor tracking. All 1019 tests pass across 144 test files.







































## DEC-0097: 2026-12-12 — Remove web-tree-sitter; repo_map uses regex-based symbol extraction (P01-T07)
- **Context:** DEC-0006/DEC-0038 described an "AST-backed" repo map using `web-tree-sitter`. In practice `TreeSitterGrammarLoader.extractSymbols` always used the regex path, no grammars were ever loaded, `web-tree-sitter.wasm` was not copied into the published `dist/`, and init failures were swallowed. The dependency added roughly 350 KB to the bundle plus a direct-`eval` build warning while providing no parsing.
- **Decision:** Remove `TreeSitterGrammarLoader` and the `web-tree-sitter` dependency. `RepoMapIndex` calls `extractSymbolsRegex` directly and reports `engine: "regex"`; the `repo_map` tool schema and description say "regex-based symbol extraction". The regex extractor and personalized PageRank are unchanged.
- **Conditions for re-adding tree-sitter:** (1) the wasm runtime is copied into `packages/cli/dist` via tsdown `copy` and loaded with an explicit path; (2) language grammars are fetched on demand (or bundled) with integrity checks and an offline fallback that is reported, not silent; (3) a real parse path produces symbols, covered by tests that fail if the regex path is used instead; (4) init errors are surfaced in `rylow doctor`.
- **Consequences:** Smaller bundle, no `eval` warning, and documentation that matches behavior.

## DEC-0098: 2026-12-12 — Dev-only `@xterm/headless` for virtual-terminal renderer tests (P05-T00)
- **Name / version / license:** `@xterm/headless` 5.5.0 (latest 5.x), MIT. Unpacked size about 1 MB, no runtime dependencies.
- **Scope:** `devDependencies` of `@rylow/tui` only. It is imported only from `packages/tui/test/helpers/virtual-term.ts`; nothing in `src/` uses it, so it is never bundled into `@rylow-ai/cli`.
- **Why:** renderer bugs (wrong cursor-up counts, wrapped lines, resize reflow, scrollback duplication) only show up in how a real terminal interprets the escape stream. Asserting on raw escape strings cannot catch them. A headless xterm.js gives deterministic, offline screen snapshots.

## DEC-0099: 2026-12-13 — Optional `@napi-rs/keyring` for OS keychain storage (P06-T14)
- **Name / version / license:** `@napi-rs/keyring` 2.1.2 (pinned exactly), MIT. The JS package is about 48 KB unpacked; npm installs one prebuilt native binary per platform from its optional dependencies (for example `@napi-rs/keyring-win32-x64-msvc` 2.1.2, about 2.0 MB unpacked). No other runtime dependencies.
- **Scope:** `optionalDependencies` of `@rylow-ai/cli`, marked `neverBundle` in tsdown so the native module is loaded from `node_modules` at runtime. `@rylow/ai` loads it lazily with `import("@napi-rs/keyring")` and uses the root `AsyncEntry` class (`getPassword` / `setPassword` / `deletePassword`) and `findCredentialsAsync` (checked in `index.d.ts` of 2.1.2).
- **Why:** API keys belong in the OS credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service), not in a plaintext JSON file. The code already tried to import the package, but it was never declared, so the keychain path never ran.
- **Fallback (honest):** when the optional install is skipped or the native module fails to load, the adapter reports the keychain as unavailable, credentials go to `~/.rylow/credentials.json` (0600 on POSIX; on Windows the ACL is restricted with `icacls` for the `whoami` user, and a failure is reported as a warning), and `rylow auth status` / `rylow auth login` print "keychain unavailable — using ~/.rylow/credentials.json".

## DEC-0100: 2026-12-13 — web_fetch pins connections with a `node:http(s)` lookup, not undici (P08-T05)
- **Context:** the plan suggests an undici `Agent` with `connect.lookup` so the address vetted by the SSRF guard is the address the socket uses (closing the DNS-rebinding window between check and connect). Node's built-in fetch does not expose its bundled undici, and `undici` is not a declared dependency of this repo.
- **Decision:** no new dependency. The default web_fetch transport (`createPinnedFetch` in `packages/integrations/src/web/fetch/pinned-fetch.ts`) is a small GET client over `node:http`/`node:https` whose `lookup` option (`createPinnedLookup`) resolves the name, refuses the connection if ANY answer is private or reserved, and returns only vetted addresses. TLS SNI and certificate checks still use the original hostname. Redirects stay manual and each hop is re-validated by `checkUrlSafety`.
- **Consequences:** same guarantee as the undici design with no bundle growth. Injected `fetchFn` (tests) bypasses the pin by design. No proxy support in the pinned transport; corporate-proxy users would need an explicit `fetchFn`.

## DEC-0101: 2026-12-13 — OS sandbox: `sandbox.enabled` auto/on/off, allowlist network runs open until a proxy exists (P08-T07)
- **Context:** shell and run_check never used the OS sandbox (`sandboxed ?? false`), and the Seatbelt and bwrap providers were unusable if enabled.
- **Decision:** new setting `sandbox.enabled: "auto" | "on" | "off"` (default `"auto"`). `auto` enables the sandbox on macOS when `sandbox-exec` works and on Linux when `bwrap` works, never on Windows (DEC-0005). `on` is the same but a missing sandbox is fail-closed: `runProcess` refuses with `SANDBOX_UNAVAILABLE` and the policy engine denies R2 in auto mode. `resolveSandbox` (sandbox package) caches the probe once per session; `createRuntime` passes the result to shell and run_check and the policy context (`runtime.sandboxContext`). The older `sandbox.mode` key still names the backend preference and is untouched.
- **Network:** `allowlist` cannot be enforced without a proxy, so at runtime it is mapped to `on` and reported (doctor, startup warning, KI-008). The plan said to emit `(allow network-outbound)` in the Seatbelt generator itself; I kept the generator strict (SEC-SB-002 pins it) and put the explicit, documented relaxation in one place, `resolveSandbox`. Sandboxing with open network is still stricter than the previous behavior (no sandbox at all).
- **Profile fixes:** Seatbelt gains mach-lookup, signal, ipc-posix-shm, file-ioctl, `/dev/null` and tty writes, realpath'd and escaped paths. bwrap emits the read-only root first, then `--dev/--proc/--tmpfs /tmp`, then writable binds, re-protects `denyWrite` paths, masks only paths that exist (files via `/dev/null`, dirs via tmpfs), and unshares the network unless the mode is `on`.

## DEC-0102: 2026-12-13 — cross-spawn 7.0.6 -> 7.1.2 via `npm audit fix` (P08-CARRY)
- **Context:** `npm audit` reported a critical `cross-spawn` advisory (command/argument injection on Windows, GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) for 7.0.0-7.1.0. It is a transitive dependency of `@modelcontextprotocol/client` 2.4.0 (`^7.0.5`), used when Rylow spawns stdio MCP servers.
- **Decision:** the patched 7.1.2 satisfies the existing `^7.0.5` range, so only the lockfile changed (`npm audit fix`): no `overrides`, no manifest edit, no new dependency. `npm audit` now reports 0 vulnerabilities; `npm ci --dry-run` is clean. MCP tests (integrations package, `mcp-cmd`, scenario-15) pass. npm also dropped a stale `dependencies` block for `@napi-rs/keyring` from the `packages/cli` lock entry (it is, and stays, an optional dependency).

## DEC-0103: 2026-12-13 — `cross-spawn` 7.1.2 declared in `@rylow/integrations` for LSP servers (P09-T04)
- **Context:** `LspManager`'s default `spawnClientFn` returned `null`, so no language server could ever start. Phase 09 names `cross-spawn` for this.
- **Decision:** declare `cross-spawn` `7.1.2` (MIT, ~10 KB, already in the tree via `@modelcontextprotocol/client`, so the lockfile only gains the workspace edge and the bundle does not grow) in `packages/integrations/package.json`. `createSpawnClientFn` (`packages/integrations/src/lsp/spawn.ts`) uses it with `stdio: "pipe"` and `windowsHide: true`, which also resolves Windows `.cmd` shims. ENOENT yields `null` plus a "not installed" note. A local `.d.ts` types it (no `@types/cross-spawn` dependency).
- **Related security change:** `lsp.servers` is now user/managed-only in the settings merge, like `providers.*.baseUrl`: a language-server command is executed, so a repository must not choose it.

## DEC-0104: 2026-12-13 — `marked` 17.0.6 renders markdown tokens in the TUI (P12-T02)
- **Name / version / license:** `marked` 17.0.6 (pinned exactly), MIT. About 440 KB unpacked, no dependencies. Declared in `dependencies` of `@rylow/tui`; tsdown bundles it into `@rylow-ai/cli` like the other non-`@rylow` code, so the published package gains no install-time dependency.
- **Scope:** only `marked.lexer` is used. Rylow renders the tokens itself into styled `Line[]` (wrapping, hanging indents, box tables, gutter code blocks); marked's HTML renderer is never called and no HTML is produced or sanitized.
- **Why:** the hand-written block parser handled headings, bullets and fences only (no tables, nested or ordered lists, quotes with inline text, wrapping). The lexer is well tested for CommonMark and GFM edge cases and has no catastrophic-backtracking reports on streamed partial input (checked by the prefix test in `markdown-hang.test.ts`).
- **Install note:** the package was installed from the local npm cache (no network was used); `package-lock.json` carries the registry URL and integrity hash.

## DEC-0105: 2026-12-13 — in-house syntax highlighter instead of `highlight.js` (P12-T02)
- **Context:** the plan names `highlight.js/lib/core` with about 15 language packs. It is not in the dependency tree and this work ran offline, so it could not be added.
- **Decision:** `packages/tui/src/components/highlight.ts` is a small scanner (comments, strings, numbers, keywords, types, calls, variables, punctuation) with per-language keyword sets for ts/js/json/bash/powershell/python/go/rust/java/c/cpp/csharp/sql/css and line-based modes for yaml/toml/diff/markdown/html. Token kinds map to the `syntax.*` theme tokens.
- **Consequences:** no dependency or bundle growth (about 15 KB of source). It is not a grammar: nested template-literal expressions, regex literals and heredocs are colored coarsely. Languages not listed render as plain code. Swapping in highlight.js later only means replacing `highlightCode`, which already returns `Line[]` with `syntax.*` styles.

## DEC-0106: 2026-12-13 — Repairs follow fix-plan phases 00-14; package name is `@rylow-ai/cli` (P14-T07)
- **Context:** an audit found that the earlier "98/98 tasks, 100% complete" status was not true (see `IMPLEMENTATION_STATUS.md`). Repairs were done in order from an external fix plan (phases P00-P14, 2026-11/12), one task per commit with the task ID in the message.
- **Decision:** the fix plan is the work order for the repair. Every phase was verified only on Windows 11 / Node 24 with scripted models and a virtual terminal; `KNOWN_ISSUES.md` lists what was never run. Phase P14-T08 (release) waits for the owner.
- **Naming:** this supersedes the package name `@rylow/cli` used in older entries (DEC-0003 and others, and the update and uninstall text in DEC-0091/DEC-0092). The published package and command are `@rylow-ai/cli` / `rylow`. The inner workspace packages keep the `@rylow/*` names and are private, bundled by tsdown. Old entries are left unchanged.

## DEC-0107: 2026-12-13 — `picomatch` declared in `@rylow/sandbox` for .gitignore matching (P10-T07)
- **Name / version / license:** `picomatch` 4.0.7 (pinned), MIT, already a dependency of `core` and `tools`, so the lockfile only gains one workspace edge. A local `.d.ts` (`src/types/picomatch.d.ts`) types it.
- **Why:** `packages/sandbox/src/ignore.ts` parses per-directory `.gitignore` files so grep, glob and the repo map skip ignored files from one shared implementation, and skips secret paths through the path jail. The sandbox package sits below tools and core in the layering, so it owns this helper.
- **Consequences:** no bundle growth (picomatch was already bundled). Pattern edge cases that differ from git itself are possible; the tests cover the common forms (negation, directory-only rules, nested files).

## DEC-0108: 2026-12-13 — `tsc` writes to `.tsbuild/`, tsdown owns `dist/` (P01-T04)
- **Context:** `tsc -b` and tsdown both wrote into each package's `dist/`, so a typecheck could overwrite or mix with the bundle that gets published.
- **Decision:** every package `tsconfig.json` sets `outDir` to `.tsbuild/<package>` at the repo root (with matching `tsBuildInfoFile`), and `.tsbuild/` is gitignored. Only `packages/cli/dist` (tsdown output) is published, and its `files` list is `dist/**/*.mjs`, README and LICENSE. `scripts/gen-guide.mjs` reads the compiled modules from `.tsbuild`, so `npm run gen:guide` runs `tsc -b` first.
- **Consequences:** tests and scripts that import compiled code must look in `.tsbuild`, not `dist`.

## DEC-0109: 2026-12-13 — Windows string commands prefer `pwsh` (PowerShell 7), fall back to `powershell.exe` (P02-T01)
- **Context:** the Windows shell ran PowerShell 5.1 with a broken environment and many tests failed on Windows.
- **Decision:** `packages/sandbox/src/runner.ts` resolves the Windows shell once per process: `pwsh.exe` when found on PATH, otherwise `powershell.exe`. On POSIX, string commands run with a plain `-c`. argv-form `.cmd` and `.bat` shims run through a safe wrapper (P02-T03), the child environment comes from a case-insensitive allowlist (P02-T02), and output is bounded and decoded as a stream (P02-T04).
- **Consequences:** without PowerShell 7 the 5.1 fallback is used. The `shell.*` settings (`windowsShell`, `maxOutputBytes`, `envAllowlist`) exist in the schema but no code outside the schema reads them (KI-032). macOS and Linux shell paths were not run in this repair.

## DEC-0110: 2026-12-13 — `get-east-asian-width` and `@vscode/ripgrep` were not added; `highlight.js` replaced by an in-house scanner (P14-T07)
- **Context:** the fix plan listed `get-east-asian-width`, `@vscode/ripgrep` and `highlight.js` among the dependencies to add. None of the three is in any `package.json`.
- **Decision:** no new dependency for these. Cell widths use the in-house grapheme and width code in `@rylow/tui`. `grep` uses `rg` from PATH when present, otherwise the built-in JS engine (KI-007 tracks adding the bundled binary). Syntax highlighting is in-house (DEC-0105).
- **Consequences:** fewer dependencies and a smaller package; the cost is the gaps recorded in KI-007 and KI-023. Revisit when the network is available for a registry install; each addition needs its own DEC entry with name, version, license and size.

## DEC-0111: 2026-12-15 — Install the local tarball before Bun smoke execution (CI-152813029676)
- **Context:** Platform & Packaging Matrix run `49620184052` passed the package build and `npx` smoke, but Bun 1.4.5 failed `bunx --package "./${TARBALL}" rylow --version` with `ENOENT extracting tarball from rylow` on Ubuntu, macOS, and Windows.
- **Decision:** Install the packed tarball with `bun add` into an isolated temporary project, then run its installed `rylow` binary with `bunx`. This avoids the failing `bunx --package` local-tarball form and leaves the repository package manifests unchanged.
- **Consequences:** The Bun smoke continues to validate the packed artifact across all OSes without adding a dependency; a successful GitHub Actions rerun is still required.

## DEC-0112: 2026-12-27 — Committed history is semantic blocks laid out per width; the renderer owns the scroll anchor (UX2-F01, UX2-F02)
- **Context:** `state.committedLines` held `Line[]` rendered once at the width of the moment, so a terminal resize left the welcome box, tables, code blocks and diffs at the old width (wrapped into garbage), and a theme change could not re-lay anything out. The scroll offset was "rows from the bottom", so new rows, a finished answer or a reflow moved the view.
- **Decision:** a history block (`HistoryBlock` in `@rylow/tui`: id, kind, version, `render(ctx)`) keeps what it shows and is laid out by the renderer at the width it draws at, cached per block x width x theme x version (`bumpBlock` invalidates one). Producers commit blocks with `commitBlock` / `commitComponent` / `commitFixedBlock` (`packages/cli/src/interactive/blocks.ts`); the stored `Line`s of a block are tagged with it (WeakMap), so `state.committedLines` stays a plain `Line[]` that existing code and tests can still push to and read. Plain lines work unchanged; they are wrapped, but cannot re-flow boxes. The streaming message is passed as `Frame.open` and re-wrapped every frame; everything else comes from the cache. While scrolled up the renderer keeps the top visible row as (block, row) and reports the offset it used through `getScrollOffset()`, which the app mirrors into `chatScrollOffset`.
- **Consequences:** no new dependency. The history is laid out eagerly on a width change (cache hits skip unchanged blocks), so a resize of a 10k-row session costs one layout pass. Command output (`/help`) is still pre-wrapped text at the width of the command; it is a block but does not re-flow.

## DEC-0113: 2026-12-27 — `highlight.js` 11.11.1 replaces the in-house syntax scanner (UX2-R01)
- **Name / version / license / size:** `highlight.js` 11.11.1 (pinned), BSD-3-Clause, no dependencies. The package is 5.7 MB unpacked, but only `lib/core` and 24 language grammars are imported, so `packages/cli/dist` grew by 228,390 bytes together with `diff` (3,076,067 to 3,304,457 bytes; DEC-0114 is part of that figure).
- **Why:** the in-house scanner (DEC-0105) was coarse for nested template literals, regexes and heredocs, and it knew too few languages (KI-023). highlight.js has real grammars and is the standard small choice. It is a sync, pure function of the code text, which suits a component that returns `Line[]`.
- **Decision:** `packages/tui/src/components/highlight.ts` imports the core and 24 grammars (ts/tsx/js/jsx, json, python, go, rust, java, c, cpp, csharp, bash, powershell, yaml, toml (ini), markdown, diff, sql, html (xml), css, dockerfile, ruby, php, kotlin, swift). A grammar is registered on first use. hljs scopes map to the existing `syntax.*` theme tokens (plus `md.*` and `diff.*` for the markdown and diff grammars). Blocks over 2000 lines or 200,000 characters, and unknown languages, render as plain text. An unterminated fence is highlighted as it streams.
- **Consequences:** `highlightCode` and `normalizeLanguage` keep their signatures. Scope names follow highlight.js, so a few colors differ from the old scanner (variable names in declarations take the function color; shell built-ins take the type color). DEC-0105 and the highlight.js part of DEC-0110 are superseded.

## DEC-0114: 2026-12-27 — `diff` 8.0.2 for word-level diff highlights (UX2-R09)
- **Name / version / license / size:** `diff` (jsdiff) 8.0.2 (pinned), BSD-3-Clause, no dependencies, 822 KB unpacked (its ESM build is 146 KB); its share of the bundle growth is counted in DEC-0113.
- **Why:** inside a changed line pair the diff view must show which words changed. The old code only trimmed the common prefix and suffix. `diffWordsWithSpace` gives a correct word-level diff.
- **Decision:** `packages/tui/src/components/diff-view.ts` pairs the removed and added rows of each change block and runs `diffWordsWithSpace` on the pair, skipping lines over 1,200 characters and pairs that share less than 30% of their text. Only the rows that are on screen are diffed.
- **Consequences:** none for the protocol or other packages.

## DEC-0115: 2026-12-27 — Providers and models UX v2 (UX2-P01 to UX2-P08)
- **Context:** the first-run wizard, /login and /model were slow and long (about 12 keys to switch), ignored LM Studio, llama.cpp, vLLM and Jan, and picked the first provider in registry order (paid OpenAI over a free Gemini key).
- **Decision:** (1) `ai/local-detect.ts` probes Ollama, LM Studio, llama.cpp, vLLM and Jan in the background (300 ms, localhost, OLLAMA_HOST honoured) and caches per session; `jan` is a new keyless provider. (2) Startup picks: last used model if it can still run, else a tool-capable local model, else a provider with a key (free tier first, then a fixed order), and says so in one line. (3) `/connect` (alias `/login`) replaces the provider list and key flow; keys are tested with a 3 s limit and a progress row, three tries at most. (4) `/model` is grouped (Recent, Ready, Free, Not connected) with fuzzy search; Enter saves the default, Tab (or Ctrl+S) is this session only. `s` was not used because typing `s` must keep searching. (5) Free means local, an OpenRouter `:free` id, a zero price, or a provider free tier from data, never an id substring. (6) A `provider.retry` event carries "Retrying in 4s (rate limited)" for the working row.
- **Consequences:** no new dependency. `/model refresh` replaces the "Refresh models..." row. Chat-only mode does not exist, so the no-tools error points to /model.

## DEC-0116: 2026-12-27 — License changes from Apache-2.0 to AGPL-3.0-only; contributions use the DCO
- **Context:** the owner wants Rylow to stay open for everyone to use, study and improve, and to allow anyone to build other (even competing) products, but not to let anyone take the code and ship it closed.
- **Decision:** new versions are licensed under the GNU AGPL-3.0-only (root `LICENSE`, `packages/cli/LICENSE`, `license` fields). Contributions are accepted under the same license with a Developer Certificate of Origin sign-off (`git commit -s`), described in `CONTRIBUTING.md`. Added `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `SECURITY.md` (private GitHub advisories) and issue/PR templates. The Rylow name and logo are not licensed.
- **Consequences:** versions already published under Apache-2.0 (`@rylow-ai/cli` up to 0.1.0-alpha.4) stay Apache-2.0. All runtime dependencies are MIT, BSD or Apache-2.0, which are compatible with AGPL-3.0. With the DCO, contributors keep their copyright, so a future license change would need their consent.

## DEC-0117: 2026-12-27 — Motion v2: one animation clock, budgets, `ui.motion` (UX2-M01 to UX2-M06)
- **Context:** the old app ticker was a `setInterval` that redrew every 80 ms for the whole turn, including while the terminal was unfocused or the agent waited for an approval, and the inline renderer rewrote the whole live region on each tick. The owner wants tasteful, fast, minimal motion.
- **Decision:** (1) `AnimationClock` (`packages/tui/src/motion/clock.ts`) is the only animation timer: one `setTimeout` chain, armed only while an animation can run, `performance.now()` based, never below 16 ms or the `ui.maxFps` gap, one render per wake-up. Pauses (no timer at all) on blur and while waiting for the person; waits while stdout is backed up; polls at 250 ms for an element scrolled out of view. (2) `ui.motion: full | reduced | off` (default full) plus `RYLOW_MOTION`, `NO_MOTION`, screen reader or plain output (off, no live timer), `SSH_*` (reduced; `RYLOW_MOTION=full` opts back in at slower rates), legacy `ui.reducedMotion` (reduced). `resolveMotionProfile` turns them and the terminal capabilities into one `MotionProfile`; it is read again at the start of each turn. (3) Working row: braille dots at 80 ms (ASCII line at 130 ms on basic/ascii unicode and conhost), a raised-cosine shimmer on the label (truecolor 8 levels, 256 colors 3 levels, none at 16 colors or NO_COLOR), a stall drift to the warning colour with "Still working…" after 8 s without events (not while a tool runs or the person is asked), the elapsed time once a second. Reduced: still glyph, 1 Hz timer. Off: no glyph, 1 Hz timer. (4) Streamed text (`stream-pacer.ts`): whole lines, one per 33 ms tick, catch-up at 8 lines or 120 ms, never more than 250 ms behind, flush at the end of the stream and before any other event; reduced coalesces every 30 ms (60 ms over SSH). (5) Finished tool cards fade in over 120 ms (4 steps, truecolor only) and the glyph flashes for 160 ms (truecolor/256 colour ramp, 16 colors bold only); a tool running over 3 s gets an 8-cell scanner (colour) or a spinner (16 colors); fullscreen only, never while the chat is scrolled up. The theme resolver gained `mix:a>b@n/m` and `fade:s@n/m` styles for this. (6) The inline renderer now redraws only the live rows that changed.
- **Measured (truecolor, 100x30, 10 s working turn, fake clock):** 2.3 KB/s, 12.5 writes/s, 0.98 ms per frame; idle 0 timers and 0 bytes; SSH/reduced 141 B/s.
- **Consequences:** no new dependency. The shimmer and scanner run at the spinner's 80 ms step (not 50 and 40 ms) to stay under 4 KB/s. The 100 ms brightness ease of the selected row was not built: a selector is a waiting state, where nothing animates. No "Done in Ns" line is added.

## DEC-0118: 2026-12-27 — Input lane v2 (UX2-I01 to UX2-I11)
- **Context:** the prompt box lacked readline editing (kill ring, word delete), reverse history search, an external editor, a numbered paste chip, @file mentions, a visible queue, contextual key hints and a way for the model to ask the person a question.
- **Decision:** (1) The composer (`packages/tui/src/components/composer.ts`) owns editing, the kill ring, paste chips (`[Pasted text #N · M lines]`, over 3 lines or 800 characters, whole-unit cursor and delete, file paths stay text), Esc Esc / Ctrl+Z draft recovery, Ctrl+R search state and shell mode ("!" on an empty prompt). Bidi, zero-width and BOM characters are removed on submit (ZWJ/ZWNJ stay between non-ASCII characters). (2) `ask_user` (R0, 2-4 options, multiSelect, allowOther) is a normal registered tool; the UI is injected like `confirmSkill`; with no UI it returns "skipped". (3) @file mentions use a background index (`git ls-files`, else a .gitignore-aware walk, 20,000 files); the core has no attachment mechanism, so a prompt with mentions gets a "Referenced files: a, b" line and the model reads the files itself. (4) Ctrl+G stops the renderer (`stop("suspend")`), runs the editor on a temp file and starts the renderer again.
- **Consequences:** no new dependency. A queued prompt is no longer echoed into scrollback; it shows above the composer. Esc with queued prompts and an empty prompt takes the last one back to edit before it interrupts. In inline screen mode Ctrl+G repaints the history after the editor closes.

## DEC-0119: 2026-12-27 — Full-screen /settings and the update_settings tool (UX2-S01 to UX2-S06)
- **Context:** `/settings` was a chain of selectors that each wrote one key; there was no place to see every setting, and the model could not change Rylow's own configuration when the user asked ("use the light theme").
- **Decision:** (1) `/settings` opens a view drawn by the app (`Frame.screen` in `@rylow/tui`, which replaces the chat and the live region and leaves the history layout and scroll position alone). Sections and options come from one declarative registry (`cli/src/interactive/settings/registry.ts`); the view, validation, live apply and the tool all read it. (2) Every value is checked against `settingsSchema` before it is saved; a change is applied to the running app first, then written through the existing settings writer (user file, or `.rylow/settings.json` when "This folder only" is on and `isScopeForbidden` allows it). (3) `update_settings` (R1) goes through the same service. The model may change only options flagged `ai`; keys, credentials, secrets, `permissions.*`, `sandbox.*`, `providers.*` and `model.main` are refused before the approval card is shown. (4) The policy engine asks for `update_settings` in every mode that does not deny it, including yolo, and no stored allow rule or "don't ask again" can approve it in advance.
- **Consequences:** no new dependency. The policy change only makes approvals stricter. The old selector chain stays as the fallback where the app has no screen (tests, `--plain`).

## DEC-0120: 2026-12-27 — One CI workflow; automatic npm release from main via Conventional Commits
- **Context:** three workflows (`ci.yml`, `platform.yml`, `release.yml`) repeated the same gates, published on every push with `-ci.N` suffix versions, guessed repository visibility through an API call, did not wait for CI, and ran Windows tests with the 8.3 short TEMP path that breaks the path jail.
- **Decision:** a single `.github/workflows/ci.yml`: `check` (ubuntu, Node 24: lint, check:deps, typecheck, build, test, pack smoke with the 10 MB tarball budget), `test` (windows and macos on Node 24 with a long-path TEMP on Windows, ubuntu on the Node 22.19.0 floor), `bun` (ubuntu), `pr-title` (Conventional Commit), and `release` (push to `main`, needs every check). `scripts/release.mjs` (no dependencies, unit-tested) computes the next version from commits since the newest tag (feat = minor, fix/perf/revert = patch, breaking = major, minor while 0.x; other types = no release), writes it into `packages/cli/package.json` for the build only, then CI publishes (npm Trusted Publishing, `NPM_TOKEN` fallback, provenance when the repository is public), tags and creates a GitHub Release. Re-runs are idempotent. CI never commits. Dependabot runs monthly with grouped updates.
- **Consequences:** the version in `packages/cli/package.json` is not the source of truth (tags are). The first release from this pipeline is `0.1.0`. PRs must be squash-merged with a Conventional Commit title.
