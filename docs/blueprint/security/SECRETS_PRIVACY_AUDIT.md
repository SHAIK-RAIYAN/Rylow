# Secrets, Privacy & Audit

**Purpose & scope.** How Rylow stores credentials, keeps them out of model context/logs, what it records locally (logs, audit), privacy defaults (local-first, telemetry off, provider data-use warnings), crash reporting, and OAuth token lifecycle. Code lives in `@rylow/core/credentials`, `@rylow/core/redact`, `@rylow/core/audit`.
**Research date:** 2026-11-15.

---

## 1. Facts & references

| Fact | Source (checked 2026-11-15) |
|---|---|
| `@napi-rs/keyring` 2.1.2, MIT, prebuilt native (N-API) — OS keychain access (macOS Keychain, Windows Credential Manager, Linux Secret Service). | npm registry (`npm view @napi-rs/keyring`) |
| `keytar` latest 7.9.0 with no recent release — treated as unmaintained (repo archival status **UNVERIFIED**; `gh` unavailable during research). | npm registry |
| Anthropic forbids third-party apps from collecting, storing, or intermediating Claude.ai credentials/session tokens; products must use API keys (Console) or supported cloud providers. | https://code.claude.com/docs/en/legal-and-compliance |
| Gemini API free tier: prompts and responses are used to improve Google products and may be read by human reviewers; paid tier is not (except invite-only Contributor tier). In EEA/UK/Switzerland paid-service data terms apply to all usage. *Fast-changing; terms effective 2026-03-23.* | https://aistudio.google.com/docs/pricing · https://ai.google.dev/gemini-api/terms |
| MCP: clients MUST store tokens securely; authorization servers must rotate refresh tokens for public clients; 2026-07-28: clients MUST key persisted credentials by issuer identifier and never reuse credentials with a different authorization server. | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization |
| Kimi Code: third-party clients must send their real User-Agent; impersonating official clients may lead to suspension. | https://www.kimi.com/code/docs/en/ (extracted, partially verified) |

## 2. Credential storage

### 2.1 Resolution order (per credential)
`--api-key` flag (never logged, never persisted) → env var ([CANONICAL_SPEC §12](../CANONICAL_SPEC.md)) → OS keychain → fallback file. `rylow auth status` shows **source** for each provider (`env`, `keychain`, `file`, `none`) and a fingerprint (`sk-…a1b2`, last 4 chars), never the value.

### 2.2 OS keychain (`@napi-rs/keyring`, optionalDependency)
- Service: `rylow`; account: `provider:<id>:<profile>` (profile default `default`), e.g. `provider:openai:default`; MCP: `mcp:<server>:<issuer>` (keyed by **server + issuer**, per MCP 2026-07-28). Naming owned by [providers/AUTH_AND_CREDENTIALS.md](../providers/AUTH_AND_CREDENTIALS.md).
- Value: JSON `{ "type": "api_key" | "oauth", "apiKey"?: string, "accessToken"?: string, "refreshToken"?: string, "expiresAt"?: ISO, "issuer"?: string, "scopes"?: string[], "clientId"?: string, "createdAt": ISO }`.
- Windows Credential Manager blob limit (~2.5 KB per credential — **UNVERIFIED exact figure**): if the JSON exceeds 2 KB, store refresh token and access token in separate entries (`…#rt`, `…#at`).
- Linux without Secret Service (headless, SSH, WSL, containers): keyring call fails → fallback file with notice once.
- Load lazily: import the native module only on first credential access (startup budget); failure to load (missing prebuilt for platform, musl issues) ⇒ fallback file.

### 2.3 Fallback file `~/.rylow/credentials.json`
- POSIX: created with `open(…, O_CREAT|O_EXCL, 0o600)`; directory `~/.rylow` `0o700`; on load, if mode is broader than `0600`, refuse to read and print `chmod 600` fix (like ssh).
- Windows: create, then restrict ACL to current user (`icacls <file> /inheritance:r /grant:r "%USERNAME%:F"`), verify via `icacls` output; if ACL tightening fails, warn.
- Content: `{ "v": 1, "entries": { "<account>": <value JSON> } }` (format owned by [providers/AUTH_AND_CREDENTIALS.md §5.2](../providers/AUTH_AND_CREDENTIALS.md)). Writes are atomic (temp file, fsync, rename) under a `credentials.json.lock` file. The file is **plaintext at rest by default**, the same posture as the gh/npm/aws CLIs, and `rylow auth status` says so plainly. Optional passphrase encryption (`privacy.encryptCredentialsFile: true`, scrypt plus AES-256-GCM via `node:crypto`) asks for the passphrase once per process. It is off by default because it breaks headless use and offers limited protection once the passphrase is cached in memory. `providers.credentialStore: "file"` forces file mode, and `"keychain-only"` refuses the fallback.
- Never inside a project dir; never synced by Rylow.

### 2.4 Login flows
- **API key** (`/login`, `rylow auth login <provider>`): masked input in TUI (characters not echoed, paste allowed), immediate **validation** via a cheap authenticated call (list-models where available), then store. Input never becomes an event; the `auth.*` actions log only `{provider, source, fingerprint}`.
- **OAuth** — only for: (a) MCP remote servers per MCP spec (PKCE S256, RFC 9728 discovery, RFC 8707 resource, RFC 9207 iss validation, CIMD/DCR registration); (b) provider programs where Rylow has **its own approved client ID** (e.g., OpenAI "Sign in with ChatGPT" — feature-flagged off until approved). **Never** Claude.ai subscription OAuth; **never** reuse another tool's tokens (Claude Code, Codex, Gemini CLI caches) — Rylow does not read their credential files.
- Loopback redirect: `http://127.0.0.1:<random-port>/callback` bound to 127.0.0.1 only, single-use, `state` validated (256-bit random), times out after 5 min; device-code flow where the server supports it (SSH/headless).
- **Honest client identity:** `User-Agent: rylow/<version> (<os>; node/<ver>)` on all provider requests; never impersonate another client's UA (Kimi requirement; general policy).

### 2.5 Refresh, expiry, revocation, logout
- Refresh when `expiresAt - 60s < now`; single-flight refresh per account (mutex) to avoid refresh-token-rotation races between subagents.
- Rotated refresh tokens replace old atomically (write new entry then delete old).
- `/logout` / `rylow auth logout <provider>`: call the provider's revocation endpoint if documented (RFC 7009), then delete keychain entries and fallback-file entries for that account; confirm what was deleted. `rylow auth logout --all` wipes all Rylow credentials.
- MCP: credentials keyed by issuer; if a server's authorization server changes, discard and re-register (spec MUST).

## 3. Keeping secrets out of model context

1. Credentials are held in a `SecretStore` object never serialized into events; provider codecs receive them only at request-signing time.
2. `user.message` is never constructed from `/login` input.
3. Tool results pass through the redaction engine **before** entering context or being persisted.
4. Secret paths are R3 to read ([PERMISSIONS §7](PERMISSIONS_AND_APPROVALS.md)); even when approved, content is redacted (values in `KEY=VALUE` lines replaced).
5. Child env allowlisted ([SANDBOXING §4](SANDBOXING.md)).
6. System prompt includes no host secrets, usernames are allowed (paths), but `$HOME` may be shown as `~`.

## 4. Redaction engine (`@rylow/core/redact`)

Two layers, applied to every sink (context, `events.jsonl`, logs, audit, `/bug` bundles, NDJSON output, ACP output):

**Layer 1 — exact-value redaction.** At startup and on credential changes, build a set of known secret values: all resolved provider keys, OAuth tokens, `shell.envPassthrough` values, and env vars whose **names** match `/(_API_KEY|_TOKEN|_SECRET|PASSWORD|_PAT)$/i`. Values ≥ 8 chars are matched with an Aho–Corasick automaton (also base64 and URL-encoded variants of each) → replaced with `[REDACTED:<name>]`. Values never logged even in debug.

**Layer 2 — pattern redaction** (data file `redact/patterns.json`, extensible):

| Pattern | Examples |
|---|---|
| Provider keys | `sk-[A-Za-z0-9_-]{20,}` (OpenAI-style incl. `sk-proj-`), `sk-ant-[A-Za-z0-9_-]{20,}`, `AIza[0-9A-Za-z_-]{35}` (Google), `xai-[A-Za-z0-9]{20,}`, `gsk_[A-Za-z0-9]{20,}` (Groq), `sk-or-v1-[a-f0-9]{40,}` (OpenRouter) — *prefix formats are UNVERIFIED for some providers; treat as heuristics* |
| GitHub | `gh[pousr]_[A-Za-z0-9]{36,}`, `github_pat_[A-Za-z0-9_]{50,}` |
| Cloud | `AKIA[0-9A-Z]{16}`, AWS secret-key heuristic near `aws_secret_access_key` |
| Generic | `-----BEGIN [A-Z ]*PRIVATE KEY-----…-----END …-----`, `Bearer\s+[A-Za-z0-9._~+/-]{20,}`, JWT `eyJ[\w-]+\.[\w-]+\.[\w-]+`, connection URIs `\w+://[^:\s]+:[^@\s]+@` (password part), `KEY=value` lines in `.env`-like content where key matches secret-name regex |

Rules: redaction is **lossy by design**; false positives acceptable (e.g., long hex hashes are NOT redacted unless in secret-key context). The model is told "[REDACTED:…] marks hidden secrets; do not try to recover them".

Performance budget: ≤ 2 ms per 30 KB tool output.

## 5. Privacy

- **Local-first:** sessions, index, audit, logs, memory all stay in `~/.rylow` and `<root>/.rylow`. Nothing is uploaded by Rylow except requests to providers/MCP/web endpoints the user configured.
- **Telemetry: off** (`telemetry.enabled=false`). No telemetry code path exists in v1 at all; if added later: opt-in, documented payload, `rylow config get telemetry.preview`.
- **Crash reports: local only.** Uncaught errors write `~/.rylow/logs/crash-<ts>.json` (redacted stack, version, OS, Node version, last 50 event *types* without content). `/bug` packages a redacted bundle (zip) locally and prints its path; the user decides whether to attach it to an issue. No upload endpoint.
- **Provider data-use warnings** (`privacy.warnOnFreeTier=true`): before the first request to a provider/model whose catalog entry has `freeTier.dataUsedForTraining=true` (e.g., Gemini API free tier), show a one-time-per-project interstitial:

  > "Google's Gemini API free tier may use your prompts and code to improve Google products, and human reviewers may read them. (Different terms apply in the EEA, UK and Switzerland.) Continue / Use a paid key / Choose another model / Don't send this project to free-tier models."

  Choice saved in user settings as `privacy.acknowledged.<provider>.<projectId>` (per project). Link to terms page, not hard-coded rules (they change).
- **Retention defaults:** sessions `session.retentionDays` (default 90 days since last update, swept at startup with a one-time notice; `0` = keep forever — see [agent/PROJECT_MEMORY_AND_SESSIONS.md](../agent/PROJECT_MEMORY_AND_SESSIONS.md)); logs `privacy.logRetentionDays` 14 days; audit `privacy.auditRetentionDays` 365 days; crash files 30 days. `rylow sessions delete --older-than 30d`.
- **Memory consent:** user-preference memory (`memory.userPreferences`) off by default; project memory entries proposed by the model require user acceptance unless `memory.autoAccept`.
- **Export/delete:** `rylow sessions export <id>`, `rylow sessions delete <id>` (also deletes index rows and checkpoint refs for that session).

## 6. Logs and audit

### 6.1 Application log `~/.rylow/logs/rylow-<yyyy-mm-dd>.log`
JSON lines: `{ts, level, msg, component, sessionId?, data?}`; level from `RYLOW_LOG_LEVEL` (`error|warn|info|debug|trace`, default `warn`); redacted; rotated daily; `privacy.logRetentionDays=14`.

### 6.2 Audit log `~/.rylow/audit/<yyyy-mm>.jsonl`
Append-only by convention; one line per security-relevant action:

```jsonc
{
  "v": 1,
  "ts": "2026-11-15T10:21:03.120Z",
  "session": "ses_01J…", "agent": "main", "event": "evt_01J…",
  "project": "a1b2c3d4e5f6a7b8",            // project-id (hash), not path, unless privacy.auditIncludePaths=true
  "kind": "tool.exec" ,                      // tool.exec | tool.denied | approval | file.write | file.delete | checkpoint | delegate | network | mcp.call | auth | settings.change | trust.change | mode.change
  "tool": "shell",
  "summary": "npm test",                     // redacted, ≤ 500 chars
  "argsDigest": "sha256:…",                  // of canonical redacted args
  "risk": "R2", "effect": "allow",
  "decidedBy": "user",                       // policy | user | managed
  "rule": { "scope": "local", "index": 3 },
  "mode": "auto-edit", "sandbox": "seatbelt",
  "result": { "exit": 0, "durationMs": 4210 },
  "files": ["src/a.ts"],                     // for writes/deletes
  "provenance": ["evt_01J…"]                 // untrusted content read before the call
}
```
Retention `privacy.auditRetentionDays=365`. `rylow audit [--session id] [--since 7d] [--kind …]` prints filtered entries (added command — see notes). Hash chaining is an M6 open question.

## 7. Failure modes
| Failure | Handling |
|---|---|
| Keychain locked / prompt (macOS) | Respect OS prompt; on cancel → `AUTH_KEYCHAIN_DENIED`, offer env/file |
| Native module missing on platform | Silent fallback to file + one-time notice; `doctor` explains |
| Credentials file wrong perms | Refuse, print fix |
| Redaction misses a novel key format | Exact-value layer covers all keys Rylow knows; canary tests; patterns updatable |
| Refresh token reuse detected by AS (rotation) | Treat as revoked; delete; prompt re-login |

## 8. Dependencies & licensing
`@napi-rs/keyring` 2.1.2 (MIT, optional). Aho–Corasick: implement in-house (~150 LOC) to avoid deps. `icacls` (Windows built-in).

## 9. Acceptance criteria & tests
- SEC-SE-005 canary: plant fake keys for 5 providers in env + keychain mock + `.env` fixture; run a scripted session that reads `.env` (approved), runs `env`, fetches a URL, crashes deliberately, creates `/bug` bundle. `grep -r` all of `~/.rylow` + captured provider HTTP bodies + stdout NDJSON: **zero** occurrences of any canary (incl. base64/url-encoded).
- Credentials file created with 0600 (POSIX) / user-only ACL (Windows) — verified in CI per OS.
- Keyring unavailable (simulate import failure) ⇒ fallback works; `auth status` shows `file`.
- Logout removes all entries (keychain + file) for that provider; MCP logout per issuer.
- SEC-PR-001: first request to a free-tier-flagged model in a project triggers interstitial; headless without consent ⇒ exit code 3 (`needs_input`) with `PROVIDER_POLICY_UNACKNOWLEDGED` unless `--accept-free-tier-terms`.
- OAuth loopback rejects mismatched `state`, non-loopback host, second use of code.

## 10. Open questions
1. Windows Credential Manager size limit exact value — verify in M1.
2. Should Rylow offer `providers.credentialStore: "1password"|"pass"` command-based providers (e.g., `apiKeyCommand: "op read …"`)? Proposed: yes, `providers.<id>.apiKeyCommand` (user scope only) in M3 — low cost, high value for security-conscious users.
3. Audit hash-chain (M6).
