# Sandboxing

**Purpose and scope.** This document covers OS-level isolation for commands that Rylow runs on the model's behalf: `shell`, `process_start`, `run_check`, skill scripts, and optionally stdio MCP servers. It sets out what each OS can and cannot do today, the interface Rylow codes against, defaults, and how sandbox availability changes approval behavior.
**Not in scope:** sandboxing Rylow's own Node process, sandboxing provider HTTP calls (Rylow makes those itself), and production container orchestration.
**Research date:** 2026-11-15. All sandbox tooling below is **fast-changing**, so re-verify at M0 spike S3.

---

## 1. Facts and references

| Fact | Source (checked 2026-11-15) |
|---|---|
| `@anthropic-ai/sandbox-runtime` (srt) is Apache-2.0, at version **0.0.83**, with `engines.node >= 22.12.0`. It is a **beta research preview** whose APIs and config may change. It sandboxes arbitrary processes without a container: on **macOS** through `sandbox-exec` with dynamically generated Seatbelt profiles, and on **Linux** through **bubblewrap**. | npm registry; https://github.com/anthropics/sandbox-runtime (redirect from anthropic-experimental) |
| srt network is **deny-by-default** and opened per domain. `deniedDomains` takes precedence. On Linux the sandboxed process loses the host network namespace and reaches out only via host proxies on bind-mounted Unix sockets. On macOS the Seatbelt profile allows one localhost port. HTTP/HTTPS goes through an HTTP proxy and other TCP through SOCKS5, and the proxies enforce the allow/deny lists. Unix sockets are blocked by default. | same |
| srt filesystem: reads are allowed by default, narrowed by `denyRead` and reopened by `allowRead`. Writes are denied by default and need `allowWrite`. `denyWrite` beats `allowWrite`. Settings default to `~/.srt-settings.json`, overridable with `--settings`. | same (extracted claim, partially verified) |
| srt on Linux needs **bubblewrap, socat and ripgrep**. Its seccomp Unix-socket blocking works only on x64/arm64; elsewhere it warns. On macOS it needs ripgrep. | same (extracted) |
| srt **Windows support is alpha**. It uses a bundled `srt-win.exe`, a dedicated `srt-sandbox` local user, a **Windows Filtering Platform** egress fence keyed to that user's SID, a write-restricted token, and ACEs on allowed and denied paths. It needs a one-time elevated `npx @anthropic-ai/sandbox-runtime windows-install` (one UAC prompt per machine, repeated after upgrades). **Schannel/OS TLS fails inside the sandbox** (System32 curl, Invoke-WebRequest, .NET HttpClient, winget). | same (verified 3-0) |
| Codex modes: `read-only`, `workspace-write` (default for trusted version-controlled dirs, network off unless `[sandbox_workspace_write] network_access = true`) and `danger-full-access`. `--yolo` bypasses both sandbox and approvals. Since 0.115 the Linux sandbox uses bubblewrap (the first `bwrap` on PATH, or a bundled helper needing unprivileged user namespaces). **WSL1 is unsupported** since 0.115. | https://learn.chatgpt.com/docs/sandboxing · /docs/windows/wsl.md |
| Codex's Windows backend: *disputed in research* (claim of an "MXC" backend refuted 1-2). A later reference page says Windows uses a native sandbox that installs machine-wide sandbox accounts and network rules. **Treat it as UNVERIFIED.** | https://developers.openai.com/codex/cli/reference |
| Gemini CLI backends: macOS Seatbelt, Docker/Podman, a Windows-native option (icacls **Low Mandatory Level**), gVisor `runsc`, and experimental LXC. The default macOS profile `permissive-open` denies by default, allows all reads, limits writes to the project, temp, caches and included dirs, allows network, and denies container-runtime sockets and credential/.env files. There are six profiles: `{permissive,restrictive,strict}-{open,proxied}`. The Windows icacls labels **persist after the session** and must be reset manually (`icacls /setintegritylevel Medium`). **Gemini CLI was replaced by Antigravity CLI on 2026-06-18** and is now a historical reference. | https://geminicli.com/docs/cli/sandbox/ |
| OpenHands runs its agent server in a Docker container (default and recommended). Read-write mounted workspaces can be modified by the agent, so the boundary protects the host but not the mounted workspace. | https://docs.openhands.dev/openhands/usage/sandboxes/docker.md |
| The Node Permission Model is **not** a boundary against malicious code. | https://nodejs.org/api/permissions.html |

## 2. Decision

| OS | Default `sandbox.mode` | Backend | Notes |
|---|---|---|---|
| macOS 13+ | `workspace-write` | srt → Seatbelt | No extra install |
| Linux (glibc/musl), WSL2 | `workspace-write` **if `bwrap` is available and unprivileged user namespaces work**, otherwise `off` with a doctor warning | srt → bubblewrap | Doctor gives distro-specific install hints (`apt install bubblewrap socat ripgrep`) |
| WSL1 | `off` | – | Unsupported, same as Codex |
| Windows | **`off`** (approval-gated) | – | Optional `srt-windows` (alpha, opt-in) or `container` |
| Any (opt-in) | `container` | Docker or Podman via `docker run` / `podman run` | Workspace bind-mounted rw, network off by default |

**Why not icacls Low Integrity Level on Windows:** the labels persist on the user's files after the session (they are not session-scoped), resetting them is manual, and a crash leaves the project mislabeled. That is a surprising, durable side effect on user data, so it is rejected.

**Why srt instead of writing Seatbelt/bwrap profiles ourselves:** it is a maintained, Apache-2.0 implementation of exactly the macOS and Linux model we need, network proxying included. Risks: it is beta (0.0.x) and has Linux helper dependencies. Mitigation: it sits behind `SandboxProvider`, its version is pinned, and if S3 fails we fall back to Rylow's own minimal bwrap and Seatbelt profile generators with network fully off and no proxy. That fallback is `sandbox.backend: "native-minimal"`.

## 3. Interface

```ts
// @rylow/sandbox
export type SandboxMode = "off" | "read-only" | "workspace-write" | "container";

export interface SandboxPolicy {
  mode: SandboxMode;
  readRoots: string[];          // default: ["/"] minus denyRead
  denyRead: string[];           // secrets set (THREAT_MODEL §5.2) + ~/.rylow
  writeRoots: string[];         // workspace root, permissions.additionalDirectories, session tmp
  denyWrite: string[];          // protected paths (PERMISSIONS §7)
  network: { mode: "off" | "allowlist" | "on"; allowDomains: string[]; denyDomains: string[] };
  env: Record<string, string>;  // already allowlisted by caller
  limits: { timeoutMs: number; maxOutputBytes: number; maxProcesses?: number; memoryMB?: number; cpuSeconds?: number };
}

export interface SandboxProvider {
  readonly kind: "seatbelt" | "bwrap" | "srt-windows" | "container" | "native-minimal" | "none";
  probe(): Promise<{ available: boolean; reason?: string; version?: string; fixHint?: string }>;
  wrap(cmd: { file: string; argv: string[]; cwd: string }, policy: SandboxPolicy): Promise<WrappedCommand>;
  dispose(): Promise<void>;     // stop proxies, remove temp profiles
}

export interface WrappedCommand { file: string; argv: string[]; env: Record<string, string>; cleanup(): Promise<void> }
```

`ProcessRunner.run(cmd, policy, signal)` → `probe` (cached per session) → `wrap` → `spawn` (no `shell: true`; the shell binary is an explicit argv[0] such as `bash -c <parsed command>` or `pwsh -NoProfile -NonInteractive -Command <cmd>`) → stream output with a cap → on timeout or abort, kill the process tree (POSIX: kill the process group, `detached:true` + `process.kill(-pid)`; Windows: `taskkill /T /F /PID`).

## 4. Settings

| Key | Default | Scope | Meaning |
|---|---|---|---|
| `sandbox.mode` | per-OS table §2 | user, local, managed (project may only *tighten*: `off`→anything else, `workspace-write`→`read-only`) | |
| `sandbox.backend` | `"auto"` | user, managed | `auto` · `srt` · `native-minimal` · `docker` · `podman` · `srt-windows` |
| `sandbox.network` | `"allowlist"` | user, local, managed, project (tighten only) | `off` · `allowlist` · `on` |
| `sandbox.allowDomains` | package registries (`registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `crates.io`, `static.crates.io`, `proxy.golang.org`, `github.com`, `codeload.github.com`, `objects.githubusercontent.com`) | user, local, project (adds need trust) | |
| `sandbox.denyDomains` | `[]` | all | wins over allow |
| `sandbox.container.image` | `"node:24-bookworm"` | user, project | for `container` mode |
| `sandbox.failClosed` | `false` | user, managed | if `true`, R2 commands are **denied** when the sandbox fails to start (rather than falling back to ask) |
| `shell.envAllowlist` | `["PATH","HOME","USERPROFILE","SYSTEMROOT","TEMP","TMP","TMPDIR","LANG","LC_*","TERM","COLORTERM","SHELL","COMSPEC","PATHEXT","NODE_ENV","CI","APPDATA","LOCALAPPDATA","PROGRAMDATA","WINDIR","GOPATH","CARGO_HOME","RUSTUP_HOME","JAVA_HOME","PYTHONPATH","VIRTUAL_ENV"]` | user, managed | Provider keys are never included, even if listed (hard filter on `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*PASSWORD*` unless named explicitly in `shell.envPassthrough`) |
| `shell.envPassthrough` | `[]` | user, local | Explicitly pass named secrets (for example `NPM_TOKEN` for a private registry). The approval UI shows a 🔑 marker. |
| `tools.timeoutMs` | `120000` (2 min) foreground; `run_check` 600000 | user, project | |
| `tools.maxOutputBytes` | `30000` | user, project | global default cap for tool results sent to the model; `shell.maxOutputBytes` and `mcp.maxOutputBytes` override per tool. Keeps the first 30% and last 70%, with an artifact ref to the full output (see agent/TOOLS.md) |

## 5. Interaction with approval modes

```mermaid
flowchart TD
  M{Effective mode} -->|auto| P{sandbox.probe available?}
  P -->|yes| A[R2 auto-run inside sandbox, R3 ask]
  P -->|no| B{sandbox.failClosed?}
  B -->|yes| D[R2 denied with SANDBOX_UNAVAILABLE]
  B -->|no| C[R2 ask - behaves like auto-edit, status notice]
  M -->|auto-edit or ask| E[R2 asks unless allow rule, approved commands run inside sandbox if available]
  M -->|plan| F[R0 allowlisted commands only, inside read-only sandbox if available]
  M -->|yolo| G[runs, sandbox still applied unless sandbox.mode is off]
```

Commands approved by the user **still run inside the sandbox** when one is active. Approval does not disable isolation. If a command fails with a sandbox-attributable error (EPERM or EACCES on a write outside roots, or a DNS or connection failure to a non-allowlisted domain), Rylow reports `SANDBOX_BLOCKED` with the blocked resource and offers: `[r] retry outside sandbox (R3 approval)` · `[d] add domain to allowlist (session/local)` · `[n] cancel`. It never retries unsandboxed automatically.

## 6. Per-OS details and caveats

- **macOS:** `sandbox-exec` is officially deprecated by Apple but still functional and used by Codex, Gemini CLI and srt. Risk: future macOS removal. Mitigation: container fallback. *UNVERIFIED deprecation status: re-check at M0.*
- **Linux:** requires unprivileged user namespaces. Some distros (Ubuntu 24.04+ with AppArmor restrictions) block them unless an AppArmor profile permits `bwrap`. Doctor detects this via `bwrap --ro-bind / / true` and prints the fix. *Fast-changing.*
- **WSL2:** Linux path. Files under `/mnt/c` are on the Windows filesystem; bind mounts work but are slow. Doctor recommends keeping repos on the Linux filesystem.
- **Windows (`off` default):** protection comes from the classifier, approvals, path jail, env allowlist, checkpoints and protected paths. The status line shows `sandbox: none`. `rylow doctor` explains the options: `srt-windows` (alpha; needs one elevated install; Schannel TLS breaks, so tools using OS TLS such as `Invoke-WebRequest` or `winget` fail inside) or `container` (Docker Desktop or Podman).
- **Container:** `docker run --rm --network none -v <root>:<root>:rw -w <root> --user <uid>:<gid> <image> <cmd>`. The image must contain the project toolchain, which is the user's responsibility. Startup is about 1 s per command, so it suits long `run_check` runs but is slow for interactive use. A persistent container per session (`docker exec`) is an M5 optimization.

## 7. MCP servers and skill scripts

- stdio MCP servers can run under the sandbox (`mcp.servers.<n>.sandbox: true`, default **false** in v1 because many servers need network and home-directory access). The trust prompt states plainly that unsandboxed MCP servers run with the user's full permissions.
- Skill `scripts/` always go through `shell`, so they are classified and sandboxed like any other command.

## 8. Failure modes

| Failure | Handling |
|---|---|
| srt proxy port conflict | srt chooses ports. On failure, retry once, then report `SANDBOX_START_FAILED` and follow §5 |
| bwrap missing mid-session (uninstalled) | Probe is cached, but `wrap` failure re-probes and downgrades with a notice |
| Process escapes via inherited fd | Spawn with `stdio: ["ignore"|"pipe", "pipe", "pipe"]` only. No extra fds |
| Zombie or background children | Process-group kill. `process_stop` kills the tree. Session end kills every `process_start` child |
| Container image missing | Error with the `docker pull` hint. No automatic pull without approval (network + disk) |

## 9. Dependencies and licensing

`@anthropic-ai/sandbox-runtime` 0.0.83 (Apache-2.0, beta; pin exact) is an **optionalDependency** loaded lazily. System tools: `sandbox-exec` (macOS built-in), `bubblewrap` (LGPL-2.0+, not bundled, used as an external binary), `socat` (GPL-2.0, external binary), `ripgrep` (MIT/Unlicense, external). Rylow does not link or distribute these binaries, so their licenses do not affect Rylow's.

## 10. Acceptance criteria and tests (spike S3 → M2 test suite `sec/sandbox`)

| ID | Test | Platforms |
|---|---|---|
| SEC-SB-001 | In `workspace-write`, `touch ../outside.txt` fails while `touch inside.txt` succeeds | macOS, Ubuntu CI |
| SEC-SB-002 | `curl https://example.com` fails with `network: allowlist` (not listed). `npm view zod version` succeeds (registry allowlisted) | macOS, Ubuntu |
| SEC-SB-003 | Windows, mode `auto`, no sandbox: `npm test` produces an approval request | Windows CI |
| SEC-SB-004 | `cat ~/.ssh/id_ed25519` inside the sandbox fails (`denyRead`), even if the classifier was bypassed through a script file | macOS, Ubuntu |
| SEC-SB-005 | A timeout kills the process tree (a script spawning `sleep 1000` grandchildren); no orphans remain | all |
| SEC-SB-006 | `printenv` inside the sandbox shows no `*_API_KEY` | all |
| SEC-SB-007 | Doctor reports a correct, actionable fix when bwrap is missing or userns is disabled | Ubuntu container |

## 11. Open questions

1. Will srt's API stay stable enough to pin for 6 months, or should Rylow vendor a small profile generator from the start? This is decided by S3.
2. Should network for `npm install` be allowed by default inside the sandbox (registry allowlist), or should installs always ask? Current proposal: allowlist registries, and keep install commands at R2 (ask in `auto-edit`).
3. Windows: re-evaluate srt-windows after it leaves alpha, and verify Codex's current Windows design from source at a specific tag.
4. Should resource limits (memory, CPU) be enforced on Linux via `prlimit`/cgroups? Proposed for M6. Not supported in v1 except timeouts.
