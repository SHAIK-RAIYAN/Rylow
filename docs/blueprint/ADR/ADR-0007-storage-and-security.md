# ADR-0007: Storage, credentials and execution security

- **Status:** Accepted, pending M0 spikes S3 (sandbox) and S4 (sqlite) and M1 keychain validation.
- **Date:** 2026-11-15
- **Deciders:** project owner (approval), blueprint author (proposal)
- **Details:** [ARCHITECTURE §8–9](../ARCHITECTURE.md) · [security/](../security/) · [agent/PROJECT_MEMORY_AND_SESSIONS.md](../agent/PROJECT_MEMORY_AND_SESSIONS.md)

## Context
Rylow runs model-proposed actions on real machines, stores long-running session state, and holds API keys for many providers. The owner wants it to compete on **execution safety** and reliability. The reference projects show the range of approaches:
- **Pi** has no built-in permission system or sandbox and relies on containers.
- **Codex** uses OS sandboxes in three modes plus approval policies. It protects `.git`, `.codex`, `.agents` and `.aws`.
- **Gemini CLI** used Seatbelt profiles, Docker/Podman, and an icacls Low-IL scheme on Windows whose labels persist.
- **OpenCode V2** evaluates permission rules last-match-wins with a default of ask. It allows paths outside the worktree by default.
- **OpenHands** runs a Docker runtime.

Verified constraints (2026-11-15; sources in the linked docs):
- Node's `--permission` model is not a security boundary and does not jail symlinks.
- `@anthropic-ai/sandbox-runtime` 0.0.83 (Apache-2.0, beta) provides macOS Seatbelt and Linux bubblewrap with network allowlisting through proxies. Its Windows support is alpha: it needs elevated setup, and Schannel TLS breaks inside the sandbox.
- `node:sqlite` with FTS5 works without flags on Node 24.22 (tested locally on Windows).
- `@napi-rs/keyring` 2.1.2 (MIT) is maintained. `keytar` has had no recent release.
- Anthropic forbids third-party apps from storing or reusing Claude.ai credentials.

## Decision

### Storage
1. **Each session is stored as an append-only JSONL event log** at `~/.rylow/sessions/<project-id>/<session-id>/events.jsonl`, and this log is the source of truth. Events are fsynced at turn, tool and checkpoint boundaries. On load, a corrupt line is skipped with a warning.
2. **A derived SQLite index** at `~/.rylow/index.sqlite` holds the session list, FTS5 search over events and summaries, memory and budgets. Under Node it uses `node:sqlite`, and under Bun `bun:sqlite`. It can always be rebuilt with `rylow sessions reindex`, so it is never the only copy of anything.
3. **Checkpoints use a shadow git repository** at `~/.rylow/checkpoints/<project-id>.git`, driven with `GIT_DIR` and `GIT_WORK_TREE` so the user's repository and history are never touched. A checkpoint is taken before every R1 batch, and pruning follows `checkpoints.retentionDays` and `checkpoints.maxSizeMB`.
4. **Settings are JSON (JSONC) files** with a zod-generated JSON Schema and a `settingsVersion`, migrated forward with backups.

### Credentials
5. **Credentials are resolved in this order:** flag (never persisted), then environment variable, then OS keychain via `@napi-rs/keyring` (an optionalDependency loaded lazily), then the fallback file `~/.rylow/credentials.json`. The fallback file is mode `0600`, or restricted to the user by ACL on Windows, and Rylow refuses to read it if its permissions are broader.
6. **Login methods are limited to what providers officially permit.** API keys are always available. OAuth is used only for MCP servers (per spec) and for programs where Rylow holds its own approved client ID. Rylow never uses Claude subscription OAuth and never reuses another tool's tokens.
7. **Secrets never reach the model context or any sink.** This is enforced by an env allowlist for child processes, R3 classification of secret paths, and a two-layer redaction engine (exact known values plus patterns) applied to context, events, logs, audit, `--json`/ACP output and bug bundles.

### Execution security
8. **A policy engine outside the model** assigns risk R0–R3 and applies **deny-wins** rule evaluation. Among the remaining rules the most specific wins, then the mode table applies. Hard invariants (protected paths, depth limits, secrets in URLs, project scope unable to allow R3) cannot be overridden.
9. **The shell command classifier** handles bash/POSIX, PowerShell and cmd. It classifies every sub-command and takes the maximum risk. Input it cannot parse is R3.
10. **Filesystem jail:** every access goes through realpath checks against the workspace root plus `permissions.additionalDirectories`. Rylow applies Windows path normalization rules and keeps a protected-path list (`.git` internals, `.rylow/settings*`, secret files, CI workflows and hooks).
11. **OS sandbox behind a `SandboxProvider` interface.** Defaults:
    - macOS: srt → Seatbelt.
    - Linux and WSL2: srt → bubblewrap, used when available.
    - Windows: off. Commands are approval-gated, with srt-windows (alpha) and Docker/Podman as opt-in options.
    - Network is allowlist-only and package registries are allowlisted by default.
    - `auto` mode auto-runs R2 commands only while a sandbox is active.
    - We do not use icacls Low-IL labels, because they persist after the session.
12. **Workspace trust gate.** Until the user trusts a workspace it runs in `plan` mode. Project settings can only tighten safety-relevant keys, and project MCP servers, check commands and skills need explicit approval.
13. **Terminal output sanitization.** Control sequences, OSC and C1 codes, and BiDi overrides are stripped from all untrusted text before rendering. Only whitelisted SGR color codes are re-emitted.
14. **Local-only audit log** at `~/.rylow/audit/<yyyy-mm>.jsonl`, redacted and retained for 365 days. Telemetry is off, and v1 contains no telemetry code at all.

## Consequences
**Positive**
- Safety does not depend on the model resisting prompt injection.
- Session data survives crashes, and the index can be rebuilt.
- There are no required native dependencies, so `npx` stays reliable.
- Users can see and audit what happened.

**Negative / costs**
- Windows has no OS sandbox by default, so it gets more approval prompts in `auto` mode. This is documented honestly.
- srt is beta. Pinning it and maintaining a fallback generator (`native-minimal`) is extra work.
- On machines without a keychain (headless Linux), credentials are stored in a plaintext file at rest. Mitigations are file permissions, a clear warning, `providers.<id>.apiKeyCommand`, and env-var use.
- The shell classifier is a large, security-critical component that needs a golden corpus and fuzzing.
- Shadow-git checkpoints use disk space in proportion to churn; this is bounded by pruning.

## Alternatives considered
| Alternative | Why rejected |
|---|---|
| SQLite as the source of truth (no JSONL) | Opaque to users, a corrupted database loses everything, and `bun:sqlite`/`node:sqlite` API differences sit on the critical path. JSONL is greppable, append-only and crash-tolerant. |
| `better-sqlite3` | A native build dependency hurts `npx` reliability. |
| `keytar` | Unmaintained, with native build issues. |
| Encrypted credentials file with a passphrase **by default** | Poor CLI UX, breaks headless use, and gives false assurance once the passphrase is cached. Offered opt-in only (`privacy.encryptCredentialsFile`). |
| Node `--permission` as the sandbox | Not a security boundary (official docs). |
| Docker-by-default (OpenHands style) | Docker is heavy, needs a separate install on Windows and macOS, and a per-command container start is slow. It remains an opt-in backend. |
| Last-match-wins rules (OpenCode V2) | A later-merged project rule could silently override a user deny. Deny-wins is monotonic and easier to test. |
| icacls Low Integrity Level on Windows (Gemini CLI) | The labels persist on user files after the session, and a crash leaves them in place. |
| Git commits in the user's repo for checkpoints | Pollutes history and interferes with the user's workflow. |

## Validation
- Spike S3: sandbox tests SEC-SB-001 to SEC-SB-007 pass on macOS and Ubuntu CI.
- Spike S4: FTS5 queries work on Node 22.19, 24 and 26 and under Bun on all three OSes.
- Canary secret test SEC-SE-005 passes on every CI run.
- Crash test: `kill -9` during a tool run, then resume, gives a consistent state and an `INTERRUPTED` marker.
- Policy decision table: 80 exhaustive cases plus at least 300 classifier corpus entries per dialect, all passing.

## Revisit when
- srt reaches 1.0, or srt-windows leaves alpha. At that point, consider making Windows sandboxing the default.
- OpenTUI or another TUI stack changes the process model (no effect expected).
- A provider officially allows third-party subscription OAuth. Add it behind its own client ID.
- Node's permission model gains symlink jailing and a security-boundary guarantee.
