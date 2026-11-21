# Authentication & Credentials

**Purpose & scope.** This document covers how Rylow authenticates to model providers:
- which login routes are allowed for each provider;
- the `/login`, `/logout` and `rylow auth` flows;
- the order in which credentials are looked up;
- OS keychain storage and its fallback;
- the PKCE rules for any OAuth flow that is ever permitted;
- what happens on logout.

MCP-server OAuth is covered in [integrations/MCP.md](../integrations/MCP.md). The broader secrets threat model is in [security/](../security/).
**Research date:** 2026-11-15. Evidence marks ✅ 📄 🧠 are defined in [PROVIDER_MATRIX](PROVIDER_MATRIX.md#evidence-legend-applies-to-every-cell).

---

## 1. Policy (non-negotiable)

1. **Use API keys by default.** Every hosted provider is supported through user-supplied API keys (BYOK) or cloud identity (GCP ADC, AWS IAM, Entra ID).
2. **OAuth or subscription login only with documented permission.** Rylow only implements one where the provider documents that third-party apps may use it, and only with **Rylow's own client ID**.
3. **Never** import, read, copy or proxy another tool's tokens. That includes Claude Code, Codex CLI, Gemini CLI or Antigravity tokens, browser cookies, and anything in their config directories.
4. **Never** fake a User-Agent or client identity. Every request sends `User-Agent: rylow/<version> (<os>-<arch>; node/<version>)` 📄 (Kimi requires honest identification).
5. Credentials **never** enter model context, `events.jsonl`, logs, or bug-report bundles.

## 2. Per-provider rules

| Provider | Allowed routes | Forbidden / not offered | Evidence |
|---|---|---|---|
| `anthropic` | Console API key (`ANTHROPIC_API_KEY`); later, Claude via Bedrock or Vertex cloud identity | **Claude.ai OAuth / Free/Pro/Max/Ultra plan login.** Anthropic forbids third-party developers from offering Claude.ai login, routing requests through plan credentials, or collecting, storing or intermediating Claude.ai tokens, and may enforce this without notice. Also forbidden: Anthropic's `ant auth login` profile files (`~/.config/anthropic/`), which are a first-party CLI credential. Rylow does not read them | ✅ https://code.claude.com/docs/en/legal-and-compliance (checked 2026-11-15) |
| `openai` | API key (`OPENAI_API_KEY`). **"Sign in with ChatGPT"** only after OpenAI approves a Rylow client ID; behind feature flag `providers.openai.chatgptSignIn` (default `false`, hidden from the UI until a client ID is configured in the build) | Reusing Codex CLI's OAuth client or `~/.codex` tokens | ✅ https://learn.chatgpt.com/docs/sign-in-with-chatgpt (was developers.openai.com/codex/sign-in-with-chatgpt) ⚡ |
| `google` | AI Studio API key (`GEMINI_API_KEY` / `GOOGLE_API_KEY`) | Google-account login borrowed from Gemini CLI or Antigravity CLI. No documented third-party route was found ❓ | ✅ free-tier terms; route status ❓ |
| `vertex` | GCP Application Default Credentials (`gcloud auth application-default login`, or a service account via `GOOGLE_APPLICATION_CREDENTIALS`). Rylow calls the ADC token flow itself and never stores the refresh token in Rylow storage | — | 🧠 https://cloud.google.com/docs/authentication/application-default-credentials |
| `moonshot` | Platform API key; **Kimi Code membership API keys** (created in the Kimi Code Console, up to 5 keys, each shown once 📄) for the coding endpoint | Spoofing an official client User-Agent | 📄 https://www.kimi.com/code/docs/en/ |
| `zai` | Pay-as-you-go API key on the general endpoint | **GLM Coding Plan** on the coding endpoint: Z.ai limits it to an allowlist that does **not** include Rylow. Shipped disabled. The UI explains this and links Z.ai's docs | 📄 https://docs.z.ai/devpack/tool/others ⚡ |
| `openrouter` | API key. OpenRouter's own OAuth PKCE "connect" flow is 🧠-documented for third-party apps; candidate for M5 after verification | — | 🧠 https://openrouter.ai/docs |
| `xai`, `deepseek`, `mistral`, `qwen`, `cohere`, `groq`, `together`, `fireworks`, `cerebras` | API key | Any subscription or OAuth route until documented (Qwen Code OAuth: UNVERIFIED, not offered) | ❓ |
| `bedrock` | AWS credential chain (env, shared config/SSO profile, IMDS); SigV4 | Storing long-lived AWS keys in Rylow storage | 🧠 |
| `azure` | `api-key` or Entra ID token (`az account get-access-token`) | — | 🧠 |
| `ollama`, `llamacpp`, `vllm`, `lmstudio` | none locally; optional key; hosted Ollama uses Bearer `OLLAMA_API_KEY` 📄 | — | 📄 |
| `custom-*` | API key (header name configurable), Bearer, or none | — | — |

## 3. Flows

### 3.1 `/login` (interactive) and `rylow auth login [provider]`

```mermaid
sequenceDiagram
  participant U as User
  participant R as Rylow
  participant K as Credential store
  participant P as Provider
  U->>R: /login (or /platform -> Add)
  R->>U: Pick provider (shows allowed routes only)
  R->>U: "Paste API key" (masked input, bracketed paste, never echoed)
  U->>R: key
  R->>P: Validation call (list-models or 1-token request), free or cheap, skippable with --no-verify
  P-->>R: 200 / 401
  alt valid
    R->>K: store(service "rylow", account "provider:ID:PROFILE")
    R->>U: Saved to OS keychain or credentials file, shows key fingerprint ending abcd
  else invalid
    R->>U: Error with provider message (redacted), key NOT stored
  end
  opt provider has data-use caveat (e.g. Gemini free tier)
    R->>U: Data-use notice, requires explicit acknowledgement
  end
```

- Input comes from a masked prompt, or from `--with-key-stdin` for scripts. Rylow never accepts a key as a CLI argument, because arguments end up in shell history and process lists. The one exception is `--api-key` for headless CI: it is accepted only when the session's audit marks `CI=true`, and a warning is printed.
- Multiple keys per provider are supported through **profiles**: `providers.<id>.profile` (default `default`), with keychain account `provider:<id>:<profile>`.
- For `google`, after the key is validated Rylow asks whether the project is on the free tier and records `providers.google.tier`.

### 3.2 OAuth (only where §2 allows; ChatGPT sign-in and OpenRouter are candidates)

Implementation rules for **every** future provider OAuth flow (RFC 6749 / OAuth 2.1, RFC 7636, RFC 8252 native apps):

| Rule | Requirement |
|---|---|
| Client type | Public client, **Rylow's own registered client ID**, compiled into the build. Never borrowed. |
| Redirect | Loopback `http://127.0.0.1:<ephemeral-port>/callback`, bound to 127.0.0.1 only. The listener closes after one request or 5 minutes. Device-code flow is used where the provider offers it, for SSH or headless sessions. |
| PKCE | `S256` only; 32-byte random `code_verifier` from `crypto.randomBytes`. Abort if the server metadata lacks S256 support. |
| `state` | 128-bit random, compared in constant time, single-use. |
| Issuer | Validate `iss` (RFC 9207) when present. Credentials are stored keyed by issuer and never reused with a different issuer (same rule as MCP 2026-07-28 ✅). |
| Browser | Open with the OS opener (`start`, `open`, `xdg-open`) via argument arrays. Also print the URL for copy/paste. |
| Tokens | Access and refresh tokens go to the keychain only. Refresh is proactive at 80% of lifetime, and a rotated refresh token replaces the old one atomically. |
| Scopes | Request the minimum. Show the scopes in the consent summary before opening the browser. |
| Logout | Revoke (RFC 7009) if the provider supports it, then delete locally (§3.3). |

**ChatGPT sign-in specifics** ✅⚡: sign-in and plan usage are **separate permissions** that the user approves. Plan usage only works for eligible Go, Plus, Pro and Business subscribers, and it counts against their existing plan limits. Rylow must show which permission was granted. If only sign-in was granted, requests fall back to the API key. Owner action: request a client ID through OpenAI's "Request a client ID" page. Until it is approved the code path stays compiled out (`RYLOW_FEATURE_CHATGPT_SIGNIN` build flag).

### 3.3 `/logout` and `rylow auth logout [provider|--all]`
1. Revoke OAuth tokens remotely where supported. If revocation fails, show a warning but continue.
2. Delete keychain entries `provider:<id>:*`, or only the named profile.
3. Remove the matching entries from `~/.rylow/credentials.json` if present, then rewrite the file atomically: temp file → fsync → rename.
4. Clear in-memory caches and abort in-flight requests that use the credential.
5. Emit an audit record `{action:"logout", provider, profile}` without any secret material.
6. Tell the user if an **environment variable** still provides a key. Rylow cannot unset the parent shell's environment.

### 3.4 `rylow auth status`
Shows, per provider:
- the source of the active credential: `flag` / `env:NAME` / `keychain` / `file` / `adc` / `none`;
- the key fingerprint (last 4 characters);
- the profile;
- the OAuth expiry;
- the tier (free/paid, if declared);
- whether the data-use notice was acknowledged.

It exits with code 0 if the current model's provider has a usable credential and 1 otherwise. This is scriptable.

## 4. Credential resolution order

As in [CANONICAL_SPEC §12](../CANONICAL_SPEC.md#12-environment-variables):

```
1. --api-key flag (headless CI only, warned)            → never persisted, never logged
2. Environment variable (providers.<id>.apiKeyEnv, default per CANONICAL_SPEC §12)
3. OS keychain  service "rylow", account "provider:<id>:<profile>"
4. ~/.rylow/credentials.json  (fallback store, see §5.2)
5. Ambient cloud identity (vertex ADC, bedrock AWS chain, azure CLI) when the provider uses it
→ none: PROVIDER_AUTH error with a "/login" hint
```

Project-level `.rylow/settings.json` **cannot** define credentials or `apiKeyEnv` overrides. A malicious repository could otherwise redirect key lookup or exfiltrate keys by changing `baseUrl`. Therefore, for the keys `providers.<id>.baseUrl`, `providers.<id>.apiKeyEnv` and `providers.<id>.headers`, **project-scope values are ignored unless the workspace is trusted, and the user confirms each changed value once**. The confirmation is recorded in `~/.rylow/settings.json` under `providers.<id>.approvedProjectOverrides`.

## 5. Storage

### 5.1 OS keychain: `@napi-rs/keyring` (MIT, 2.1.2, verified on npm 2026-11-15)
- macOS Keychain, Windows Credential Manager, Linux Secret Service (libsecret / gnome-keyring / KWallet) 🧠.
- Installed as an **optionalDependency**: prebuilt N-API binaries, no postinstall compile. If it fails to load (unsupported platform, `--ignore-scripts` edge cases, or headless Linux with no Secret Service running), Rylow falls back automatically and tells the user once.
- Windows Credential Manager limits blob size 🧠. OAuth token bundles larger than about 2 KB are split into `account#1..n` chunks.
- `keytar` is rejected because it is unmaintained ([TECH_STACK_DECISION §5](../TECH_STACK_DECISION.md)).

### 5.2 Fallback: `~/.rylow/credentials.json`
- Format: `{ "v": 1, "entries": { "provider:openai:default": { "type": "api_key", "value": "...", "createdAt": "..." } } }`
- POSIX: created with mode `0600` inside a `0700` directory. Rylow refuses to read the file if it is group- or world-readable, and prints the `chmod` fix.
- Windows: the ACL is restricted to the current user via `icacls "<path>" /inheritance:r /grant:r "%USERNAME%:F"`, run with argument arrays at creation. `rylow doctor` verifies it.
- **Not encrypted by default**, which is the same posture as the gh/npm/aws CLIs. This is stated honestly in `rylow auth status`. An optional passphrase encryption (`privacy.encryptCredentialsFile: true`, scrypt plus AES-256-GCM via `node:crypto`) asks for the passphrase once per process. It is off by default because it breaks headless use.
- Writes are atomic (temp file, fsync, rename) and protected by a lockfile (`credentials.json.lock`, stale after 10 s).

## 6. Data-use acknowledgements
Before the first send per (provider, tier, workspace), any provider with `dataPolicyNote` shows a notice and requires explicit acknowledgement. This covers the Gemini free tier ✅ and possibly Mistral's free plan (UNVERIFIED). The acknowledgement is stored in user settings as `privacy.acknowledged.<provider>.<projectId>: "<ISO date>"`. If the note text changes (hash mismatch), the user must acknowledge again. In headless mode an unacknowledged notice is a hard error (`PROVIDER_POLICY_UNACKNOWLEDGED`, exit code 3, `PROVIDER_POLICY_UNACKNOWLEDGED`) unless the user passes `--accept-free-tier-terms`.

## 7. Failure modes & security

| Threat | Mitigation |
|---|---|
| Key exfiltration through the model (e.g. a prompt-injected "print your env") | Keys never reach model context. Child processes get an **allowlisted** environment that excludes `*_API_KEY`, `*_TOKEN` and `*SECRET*` by default ([security/PERMISSIONS_AND_SANDBOX](../security/PERMISSIONS_AND_APPROVALS.md)). Output redaction catches known key prefixes and high-entropy matches of stored keys. |
| Malicious project config redirects `baseUrl` to an attacker host that receives the key | §4: project overrides of `baseUrl`, `apiKeyEnv` and `headers` need trust plus per-value confirmation. The status line shows non-default base URLs in a warning color. |
| Keys visible in process args | Keys are never accepted as arguments, except in CI with a warning. |
| Shared machine / backups copy the credentials file | Use the keychain preferentially. Fallback file permissions are checked on every read. Opt-in encryption. |
| OAuth code interception | PKCE S256, loopback bound to 127.0.0.1, single-use `state`, issuer check. |
| Stale or revoked token loops | A 401 after a refresh attempt produces one prompt to log in again, never an automatic loop. |
| Bug reports leak secrets | `/bug` bundles run a redaction pass and a canary check, and Rylow shows the bundle file list before writing. Nothing is uploaded. |

## 8. Dependencies & licensing
`@napi-rs/keyring` (MIT; optional). All OAuth and SigV4 code uses Node built-ins (`node:crypto`, `node:http`), with no extra dependencies.

## 9. Acceptance criteria & tests
- AC-1: There is no code path, flag or setting that performs Claude.ai OAuth. A static test greps for Anthropic OAuth endpoints and client IDs.
- AC-2: The resolution order is unit-tested with every combination of flag, env, keychain and file.
- AC-3: A project `.rylow/settings.json` that sets `providers.openai.baseUrl` in an untrusted workspace is ignored. In a trusted workspace it requires one confirmation (integration test with a fake TTY).
- AC-4: The canary test plants `sk-test-CANARY…` in the keychain mock and the environment, runs a full scripted session with shell tools that run `env`, and confirms the canary never appears in events, logs, provider request bodies, or tool results returned to the model.
- AC-5: The fallback file is created with 0600 / a user-only ACL, and reading a 0644 file fails with a fix hint (POSIX CI and Windows CI).
- AC-6: Logout removes keychain and file entries and reports a lingering environment variable.
- AC-7: If keychain load fails (simulated by making the import throw), Rylow falls back to the file and shows a one-time notice.
- AC-8: The OAuth test harness (local fake authorization server) covers PKCE S256, state mismatch, issuer mismatch, port reuse and timeout.

## 10. Open questions
1. Should Rylow apply for the OpenAI "Sign in with ChatGPT" client ID? This is the owner's decision; it needs a public project site and privacy policy 🧠.
2. Is the OpenRouter OAuth PKCE flow documented for CLI or native apps? Verify at M5.
3. Should passphrase encryption of the fallback file become the default on Linux without Secret Service? Revisit after user feedback.
4. Does Kimi Code require a specific User-Agent format beyond being honest? Re-read the docs at M3, because the third-party page returned 404 during research 📄.
