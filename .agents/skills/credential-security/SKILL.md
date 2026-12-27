---
name: credential-security
description: Implement Rylow credential handling — API key entry and storage (OS keychain via optional @napi-rs/keyring, permission-restricted file fallback, env vars), credential resolution order, /login and /logout, OAuth only where a provider officially permits third-party use, MCP OAuth token storage keyed by issuer, and secret redaction/canary tests. Use for any auth, keychain, or secrets work.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Credential security (Rylow)

## When to activate
- `rylow auth …`, `/login`, `/logout`, credential resolution in `@rylow/ai`, MCP OAuth token storage, and redaction code.

## Read first
1. `packages/ai/src/auth/` (`credentials.ts`, `keyring.ts`, `file-store.ts`, `verify.ts`) and its tests
2. `packages/core/src/policy/engine.ts` (credential-store hard invariant)
3. `packages/sandbox/src/redact.ts` and `packages/sandbox/src/path-jail.ts` (`isSecretPath`)
4. `guide/PROVIDERS.md` and `guide/SECURITY.md`, plus `DECISIONS.md`

## Policy facts (checked 2026-11-15)
- **Anthropic:** third-party products must use API keys (Console) or supported cloud providers. They must not offer Claude.ai login, route requests through subscription credentials, or collect, store or intermediate Claude.ai tokens (https://code.claude.com/docs/en/legal-and-compliance). **Rylow implements no Claude subscription login.**
- **OpenAI:** "Sign in with ChatGPT" for third-party apps requires an approved client ID (https://developers.openai.com/codex/sign-in-with-chatgpt, which redirects to learn.chatgpt.com). Keep it behind a disabled feature flag until it is approved. Never reuse Codex's client ID or tokens.
- **Z.ai GLM Coding Plan:** restricted to an allowlist of tools (https://docs.z.ai/devpack/tool/others). Rylow isn't on it, so don't offer the coding-plan endpoint.
- **Kimi Code:** members may create API keys for third-party coding tools and must send an honest User-Agent (https://www.kimi.com/code/docs/en/).

## Workflow
1. Resolve credentials in this order: CLI flag (never persisted or logged), then env var, then OS keychain, then the fallback file `~/.rylow/credentials.json`.
2. Keychain: `await import("@napi-rs/keyring")` inside try/catch. Service `rylow`, account `<provider-id>` (or `mcp:<issuer>`). If the import or a call fails (headless Linux without Secret Service, unsupported platform), fall back to the file **with a visible warning** shown once.
3. Fallback file: create it with mode `0600` on POSIX. On Windows, restrict the ACL to the current user (e.g. `icacls /inheritance:r /grant:r "%USERNAME%:F"`, verified in a test). Write atomically (temp file + rename). Never place it inside a project.
4. Key entry: masked input in the TUI. `rylow auth login <provider> --stdin` is for scripts. Validate the key with a **free** call where one exists (for example list-models). Otherwise store it unvalidated and say so.
5. `/logout` deletes the credential from the keychain and the file, and revokes the OAuth token where the provider supports revocation.
6. OAuth (MCP HTTP servers; any provider only if officially permitted):
   - PKCE S256, a random `state`, and a loopback redirect `http://127.0.0.1:<random port>/callback`.
   - Validate `state` and `iss`.
   - Store refresh tokens keyed by issuer. Rotate on refresh.
7. Redaction: one shared redactor for logs, events, audit and tool output. It matches known key formats (sk-…, AIza…, xai-…, ghp_…/github_pat_…, AWS AKIA…, JWT-like, PEM blocks) plus the **exact values** of all loaded secrets.

## Constraints
- Secrets never enter model context, events, logs, fixtures, crash bundles (`/bug`) or child-process environments, except that MCP stdio servers get their own configured env.
- Never read browser cookies, other tools' credential stores, or `~/.codex` / `~/.claude` token files.

## Definition of done
- Canary tests pass (SEC-SECRET-*). The fallback path is tested on all OSes. `rylow auth status` shows the source (env/keychain/file), never the value.
