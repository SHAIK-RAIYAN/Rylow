---
name: secure-fs-and-shell
description: Implement and harden Rylow's execution safety — workspace path jail (traversal, symlinks, junctions, Windows path forms), command risk classifier for POSIX sh, PowerShell and cmd, process runner with timeouts/output caps/env allowlist, OS sandbox adapters (Seatbelt, bubblewrap via sandbox-runtime), policy engine decisions and approval modes. Use for packages/sandbox, core/src/policy, and any security test.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Secure filesystem and shell (Rylow)

## When to activate
- `packages/sandbox/**`, `packages/core/src/policy/**`, any tool that touches paths, processes or the network, and any `SEC-*` test.

## Read first
1. `packages/sandbox/src/` (`path-jail.ts`, `classifier/`, `redact.ts`, `resolve.ts`, `providers/`, `threat-matrix.ts`) and its tests
2. `packages/core/src/policy/engine.ts` (the approval mode x risk table)
3. `guide/SECURITY.md`
4. `KNOWN_ISSUES.md` (KI-002, KI-008, KI-009) and `DECISIONS.md`

## Workflow
1. **Path jail.** Resolve the absolute path, normalize it, check its prefix against the root(s), then `realpath` the nearest existing ancestor and re-check. After opening, re-check the realpath of the file descriptor's path where possible (TOCTOU).
   - Reject UNC, device paths (`\\?\`, `\\.\`), drive-relative paths, ADS (`::$DATA`), trailing dots and spaces on Windows, and null bytes.
   - Compare case-insensitively on Windows and macOS.
   - Writes outside the root are R3. Secret-file patterns are R3 even for reads.
2. **Classifier.** Tokenize per shell (sh, PowerShell, cmd). Split compound commands (`&&`, `;`, `|`, newlines, subshells) and classify every segment. The command's overall risk is the maximum of its segments.
   - Known read-only commands → R2-safe (allowlistable).
   - Destructive patterns (`rm -rf`, `git push --force`, `git reset --hard`, `Remove-Item -Recurse`, `del /s`, `mkfs`, `dd`, `curl|sh`, `iex`, `-EncodedCommand`) → R3.
   - Anything unparseable → R3.
3. **Runner.** Use `spawn` with an argument array. On Windows, pass explicit `cmd.exe /d /s /c` or `pwsh -NoProfile -NonInteractive -Command` with correct quoting.
   - Kill the whole process tree on timeout or cancel (`taskkill /T /F` on Windows, process group on POSIX).
   - Cap output at 1 MB in memory and send the rest to an artifact file.
   - Environment: allowlist `PATH`, `HOME`/`USERPROFILE`, `LANG`, `TERM`, `TMP*` plus user-configured names. Provider keys are never inherited.
4. **OS sandbox** (`SandboxProvider`):
   - macOS uses Seatbelt and Linux uses bubblewrap, both via `@anthropic-ai/sandbox-runtime`. It is Apache-2.0 and **beta**, so pin it. Network is denied by default with per-domain allowlists. Source: https://github.com/anthropics/sandbox-runtime, checked 2026-11-15.
   - Windows defaults to **no OS sandbox**, so the `auto` mode falls back to asking. The srt Windows alpha needs a one-time elevated install, and OS TLS fails inside it. It is opt-in only.
5. **Policy engine.** Implement the approval mode x risk table in `PolicyEngine.evaluateMode` exactly (see `guide/SECURITY.md`), and test it exhaustively.
   - `deny` rules win.
   - Project settings cannot raise permissions until the workspace is trusted.
   - Managed policy locks win over everything.
   - `batch` takes the max risk of its inner calls.
   - MCP tools default to R2.

## Constraints
- Never weaken a check to make a test pass. A failing security test is a blocker.
- Node's `--permission` model is a "seat belt for trusted code" and not a sandbox against malicious code. It also follows symlinks. Do not rely on it (https://nodejs.org/api/permissions.html, checked 2026-11-15).
- All security-relevant decisions are written to the audit log with redaction.

## Definition of done
- New `SEC-*` tests pass on Windows, macOS and Linux CI, and the `security` bench passes. A threat-model entry is linked in the PR.
