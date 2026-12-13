# Security model

This describes what the code is designed to do and what has been tested. All tests ran on Windows 11 with fakes; the OS sandbox tests for macOS and Linux were skipped there (KI-009).

## Risk levels

Every tool call gets a level. Shell commands are classified from their text (POSIX, PowerShell and cmd).

| Level | Meaning | Examples |
| --- | --- | --- |
| R0 | Read-only | `read_file`, `grep`, `glob`, `git_status`, `recall` |
| R1 | Workspace edits | `edit_file`, `write_file`, `apply_patch`, `run_check` |
| R2 | Shell commands that change state | many `shell` calls |
| R3 | Dangerous or unparseable commands, `sudo` | never auto-allowed by project rules; no "always allow" can be saved for them |

## Modes

`plan`, `ask`, `auto-edit`, `auto`, `yolo`. See `USAGE.md` for the table. A deny rule always wins. An untrusted workspace is capped at `ask`, and its own project rules cannot allow anything. `yolo` is ignored unless `permissions.allowYolo` is true.

## Path jail

File tools are confined to the workspace plus `permissions.additionalDirectories`. Traversal, symlink and junction escapes, NTFS alternate streams and null bytes are rejected. Every edit is snapshotted in a shadow git repository so `/undo` can revert it.

## Secrets

- Files such as `.env` and keys are not returned by `read_file` unless matched by `permissions.allowSecretRead` (user or managed scope only). Rylow's own credential file is protected.
- Known secret values and common key patterns are redacted from tool output, logs and session files.
- Shell commands get an allowlisted environment (a fixed list; the `shell.envAllowlist` setting is not read by any code yet, KI-032).
- Web pages, MCP output and other outside text are wrapped as untrusted content. `web_fetch` blocks private network addresses (unless `web.allowPrivateNetwork`) and pins the resolved address.
- Keys live in the OS keychain when `@napi-rs/keyring` works, otherwise a `0600` file (KI-026).

## Sandbox per OS

| OS | What runs the shell | Status |
| --- | --- | --- |
| Windows | No OS sandbox. Shell and `run_check` are gated by approvals. | By design (KI-002) |
| macOS | Seatbelt (`sandbox-exec`) when `sandbox.enabled` is `auto` or `on` | Profile text unit-tested; never run on macOS (KI-009) |
| Linux | `bwrap` when available | Argument building unit-tested; never run on Linux (KI-009) |

`sandbox.network`: `off` cuts the network inside the sandbox. `allowlist` is **not enforced**: it runs with the network open until a filtering proxy exists (KI-008). `rylow doctor` prints the effective values. With `sandbox.enabled: "on"` commands are refused if the sandbox cannot start.

## Reporting

Report vulnerabilities privately to the repository owner (https://github.com/shaik-raiyan/rylow).
