# Security, Policy & Sandboxing — Rylow

Specification for execution safety, permissions, path jailing, shell command classification, secret redaction, and prompt injection defense.

---

## 1. Threat Model & Trust Boundaries

### Trust Levels
- **Trusted:** User interactive input, `~/.rylow/settings.json`, managed policies, Rylow code.
- **Semi-Trusted (Trust-Gated):** `<root>/.rylow/settings.json`, project skills, project MCP server definitions. Ignored or tightened until the user trusts the workspace.
- **Untrusted Data (Never Instructions):** Repository files, tool/shell outputs, web pages, MCP tool results, issue/PR bodies, model outputs.
  - Wrapped in `<untrusted source="...">...</untrusted>`.
  - BiDi override characters and terminal escape codes are stripped before rendering.

---

## 2. Policy Engine (`@rylow/core/policy`)

### Pipeline
1. **Target Resolution:** Canonicalize paths via `realpath`, parse shell commands into simple command ASTs, extract URLs and domains.
2. **Classification:** Compute risk level `R0–R3` and flags (`destructive`, `network`, `interpreter`, `outside-jail`, etc.).
3. **Evaluation:**
   - **Deny-Wins:** If any rule from any scope (user, managed, project, local) evaluates to `deny`, the operation is denied immediately.
   - **Hard Invariants Check:** Writes to protected paths, reading credentials, secrets in URLs, subagent depth > 1 are rejected.
   - **Mode Table:** Check effective approval mode (`plan`, `ask`, `auto-edit`, `auto`, `yolo`).
   - **Most Specific Allow/Ask Rule:** Non-deny rules match by specificity.

### Protected Paths (R3 for Writes)
- `.git/**` (only modifiable via Rylow git tools)
- `.rylow/settings.json`, `.rylow/settings.local.json`, `.rylow/skills/**`, `.rylow/commands/**`
- `AGENTS.md`, `RYLOW.md`
- Secret files: `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `~/.ssh/**`, `~/.aws/**`, `~/.rylow/credentials.json`
- CI/Workflow paths: `.github/workflows/**`, git hooks

---

## 3. Shell Command Classifier (`@rylow/sandbox/classifier`)

- **Dialects Supported:** POSIX sh/bash, PowerShell (`pwsh`/`powershell`), and `cmd.exe`.
- **Compound Parsing:** Splits pipelines (`|`), statement separators (`;`, `&&`, `||`), subshells, and command substitutions.
- **Max-Risk Attribution:** Risk of compound command = max risk of its constituent simple commands.
- **Unparseable / Dynamic Code:** Any command using `eval`, `iex`, `Invoke-Expression`, `-EncodedCommand`, or unbalanced syntax resolves to **`R3`**.
- **Windows Shim Safety:** Never execute via `child_process.spawn(..., { shell: true })`. Resolves `.cmd`/`.bat` shims safely via explicit `cmd.exe /d /s /c` quoting.

---

## 4. Path Jail (`@rylow/sandbox/path-jail`)

- Canonicalizes paths using `fs.realpathSync.native`.
- Verifies that target path lies within `workspaceRoot ∪ permissions.additionalDirectories`.
- Windows Quirk Protections:
  - Long path prefixes `\\?\` handled.
  - 8.3 short name aliases resolved.
  - NTFS Alternate Data Streams (`file.txt:stream`) rejected.
  - Reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`) rejected.
  - Case-insensitive comparison on Windows.

---

## 5. Secret Redaction (`@rylow/sandbox/redact`)

- Two-layer scanner:
  1. Exact-value redaction of known active secrets (API keys, tokens, passwords from env and keychain).
  2. High-entropy regex pattern matching for standard provider key formats.
- Sinks Scanned: Prompts sent to providers, event logs (`events.jsonl`), app logs, audit log, headless NDJSON, `/bug` diagnostic bundles.
- Replacement Marker: `⟦redacted:<kind>⟧`.
- Write Protection: Any file write containing the redaction marker is aborted with `REDACTION_MARKER_IN_WRITE` to prevent accidental corruption.
