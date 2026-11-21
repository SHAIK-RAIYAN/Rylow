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





