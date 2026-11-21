# Workstream E: Tools, Integrations, Security and Permissions

**Scope.** This workstream covers:
- **Integrations:** MCP, ACP, LSP, Agent Skills, GitHub/Vercel and web search.
- **Execution safety:** OS sandboxing, the Node permission model, secrets and keychains, and permission models in reference tools.
- **Threats:** inputs to the threat model.

**Method.** Findings come from the pass-1 angle "Protocols, sandboxing, secrets and npm distribution", the pass-2 angles "Integration protocols (MCP/ACP/LSP/Skills)" and "Per-OS sandboxing and credential storage", and direct npm checks.

**Legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking · ❌ refuted.

---

## 1. MCP

| Finding | Evidence |
|---|---|
| **2026-07-28 is the current revision.** It is **stateless**: the `initialize`/`notifications/initialized` handshake and `Mcp-Session-Id` are gone. Every request carries `io.modelcontextprotocol/protocolVersion` and `clientCapabilities` in `_meta`. Servers **MUST** implement `server/discover`. Streamable HTTP still sends `MCP-Protocol-Version`. It stays backward compatible with handshake revisions, so a client must speak both. | ✅ E2, E3 |
| **MRTR** replaces server-initiated requests (roots/list, sampling/createMessage, elicitation/create). The server returns `resultType: "input_required"` with `inputRequests`, and the client retries with `inputResponses`. `resultType` is required on every result; a missing value from an old server means `complete`. | ✅ E2 |
| **Deprecated:** Roots, Sampling and Logging (window of at least 12 months, earliest removal 2027-07-28), legacy HTTP+SSE transport, and Dynamic Client Registration (in favor of CIMD; DCR requests now need `application_type`). | ✅ E2, E4 |
| Tasks moved to the `io.modelcontextprotocol/tasks` extension (`tasks/get`, new `tasks/update`, no `tasks/list`). SSE resumability (`Last-Event-ID`) was removed, so a client re-issues a request if its stream breaks. | 📄 E2 |
| **Authorization is OPTIONAL** and applies only to HTTP transports. stdio servers get credentials from the **environment**. | ✅ E1, E5 |
| OAuth client MUSTs: RFC 9728 Protected Resource Metadata (from `WWW-Authenticate` on a 401, otherwise well-known paths, path-specific first); support both RFC 8414 and OIDC discovery; **PKCE S256**, and refuse if `code_challenge_methods_supported` is absent; RFC 8707 `resource` parameter in both the authorization and token requests; Bearer header only, never in the query string. 2026-07-28 adds: validate RFC 9207 `iss`, check that the issuer matches, and **key stored credentials by issuer**. | ✅ / 📄 E1, E5 |
| Registration order: pre-registered → **CIMD** (an HTTPS URL as client_id; the document must include client_id, client_name and redirect_uris) → DCR → manual entry. | ✅ E1 |
| Refresh tokens must be rotated for public clients. Step-up consent via 403 `insufficient_scope`, with retries bounded. | 📄 E1 |
| TS SDK: v2 line **2.4.0**, split into `@modelcontextprotocol/client`, `server`, `core`, `server-legacy`, `codemod`, and `@modelcontextprotocol/node` 2.1.2. Apache-2.0. Supports 2025-11-25 and 2026-07-28. The v1 line (1.32.2) is still maintained. | 📄 E6 (secondary) · 🔎 (`client` 2.4.0 Apache-2.0 Node ≥ 20; `sdk` 1.32.2 MIT Node ≥ 18) |

**Rylow decisions:**
- Support stdio and Streamable HTTP only.
- Do not implement Sampling, Roots or Logging.
- Speak both revisions.
- Host a CIMD document (static hosting, free) and keep DCR as a fallback.
- Store tokens in the keychain, keyed by issuer.
- Treat all MCP output as untrusted.
- Default MCP tool risk is R2.

## 2. ACP

| Finding | Evidence |
|---|---|
| JSON-RPC between editors (clients) and agents. The standard transport is **stdio**: the editor launches the agent as a subprocess. Custom transports are allowed, and Streamable HTTP is in an RFD. | ✅ E7 |
| Methods. Client → agent: `initialize`, `authenticate`, `session/new`, `session/prompt`, and optionally `session/load` and `session/set_mode`. Agent → client: `session/request_permission`, and optionally `fs/read_text_file`, `fs/write_text_file`, `terminal/*` and `elicitation/create`. Updates arrive as `session/update` notifications. | ✅ E7 |
| `ContentBlock` is a superset of MCP's 2025-06-18 ContentBlock, so MCP output can be forwarded unchanged. One connection can carry several sessions. The editor can pass its MCP servers to the agent or proxy them. | ✅ / 📄 E7 |
| v1 schema is stable; v2 is a draft. Official SDKs exist for Rust, TS, Python, Kotlin and Java. | 📄 E7 |
| TS SDK builder API: `agent({name}).onRequest(methods.agent.initialize, …).connect(stream)` and `ndJsonStream(output, input)`. Entry points `/unstable` and `/experimental/v2` may break. Peer dependency is zod ^3.25.76 or ^4. No engines field. | ✅ (medium) / 📄 E8 |
| Package `@agentclientprotocol/sdk` **2.7.0, Apache-2.0** | ❌ as a research claim (0-3), but **🔎 confirmed directly on npm 2026-11-15** |

**Rylow decision:** `rylow acp` runs as a stdio ACP agent. It maps Rylow events to `session/update` and approvals to `session/request_permission`. Use the SDK's stable v1 entry point only, with the version pinned.

## 3. Agent Skills

| Finding | Evidence |
|---|---|
| A skill is a directory with a required `SKILL.md` (YAML frontmatter plus Markdown). `scripts/`, `references/` and `assets/` are optional, and loaders must accept other files too. | ✅ E9 |
| `name`: 1–64 chars, lowercase a-z, 0-9 and `-`, no leading, trailing or double hyphen, must equal the directory name. `description`: 1–1024 chars. Optional: `license`, `compatibility` (≤ 500 chars), `metadata` (string map), `allowed-tools` (experimental, space-separated; support varies). | ✅ E9 |
| Three loading stages: about 100 tokens (name and description) at startup, the body on activation (< 5000 tokens recommended, SKILL.md < 500 lines), and resources only when needed. References one level deep. Validate with `skills-ref validate`. | ✅ E9 |
| MCP TS SDK v2.4.0 added a "Skills" feature that works on both spec revisions | 📄 E6 (secondary) |

**Rylow decisions:**
- Fully compatible loader.
- `allowed-tools` is treated as a *request*, not a grant. It can narrow permissions but never widen them beyond the user's policy.
- Newly installed skills are untrusted until the user reviews them.

## 4. LSP, GitHub, Vercel, web search
There are **no verified findings** for these. Package metadata was checked on npm: `vscode-jsonrpc` 10.0.0 MIT and `vscode-languageserver-protocol` 3.18.5 MIT. The GitHub MCP server, the Vercel MCP server and REST scopes, and web-search API free tiers (Brave, Tavily, Exa, SearXNG) are all 🧠 and must be checked at M5.

## 5. OS sandboxing

| System | Mechanism | Evidence |
|---|---|---|
| **Codex** | Modes read-only, workspace-write (default) and danger-full-access; network off by default; `--yolo` bypasses both sandbox and approvals. Linux uses bubblewrap since 0.115 (bundled helper needs unprivileged user namespaces; AppArmor on Ubuntu 24.04 can block it); WSL1 unsupported. macOS uses Seatbelt. Windows uses a native sandbox with machine-wide accounts and network rules (details ❌/📄). `.git`, `.agents`, `.codex` and `.aws` are protected in writable roots. | ✅ / 📄 |
| **srt** (`@anthropic-ai/sandbox-runtime` 0.0.83, Apache-2.0, Node ≥ 22.12, beta) | macOS: `sandbox-exec` with generated Seatbelt profiles. Linux: bubblewrap, with the network namespace removed and egress only through host proxies on bind-mounted Unix sockets. Network is **deny by default** with per-domain allow (deny wins, optional port), using an HTTP proxy for HTTP(S) and SOCKS5 for other TCP. Unix sockets are blocked by seccomp (x64/arm64 only; otherwise a warning). Filesystem: reads allowed by default and narrowed with denyRead/allowRead; writes denied by default and opened with allowWrite (denyWrite wins). Config at `~/.srt-settings.json`. Linux needs bubblewrap, socat and ripgrep; macOS needs ripgrep. | ✅ / 📄 / 🔎 |
| **srt Windows (alpha)** | Dedicated `srt-sandbox` local user; WFP egress filter keyed to its SID; write-restricted token; ACEs on paths. One elevated `windows-install` (UAC), repeated after upgrades. Password is DPAPI-encrypted in HKLM. **Known issue: Schannel TLS fails inside the sandbox** (curl.exe, Invoke-WebRequest, .NET HttpClient, winget). | ✅ (medium) |
| **Gemini CLI** (legacy; replaced by Antigravity CLI 2026-06-18) | Seatbelt (6 profiles: permissive/restrictive/strict × open/proxied; default permissive-open = `(deny default)`, all reads, writes limited to project/temp/caches, network open, denies container sockets and credential/.env files), Docker/Podman, Windows `icacls` Low Mandatory Level (persists; reset by hand), gVisor, LXC. Tool-level sandboxing per tool run. | ✅ / 📄 |
| **Node permission model** | Stable `--permission` with `--allow-fs-read/write`, `--allow-child-process` and others. It is a **"seat belt for trusted code", not a security boundary**: symlinks are not jailed, existing file descriptors bypass it, and there are gaps (workers with overridden execArgv, `--env-file`, `process._debugProcess`). | 📄 E11 |

**Rylow decisions:**
- macOS and Linux use srt behind `SandboxProvider`, with Rylow's own profile generator as the fallback.
- Windows has no OS sandbox by default and is approval-gated. srt is opt-in, with the TLS caveat documented.
- An optional container backend is available.
- Never rely on the Node permission model as a boundary.
- `.git` is read-only inside the sandbox.
- Secret paths are denied.

## 6. Permission models in reference tools
- OpenCode V2: allow/ask/deny rules, last match wins, no match means ask. Deny is never overridden by saved approvals. Unparseable shell is refused. Defaults are permissive, including outside the worktree. (📄)
- Codex: sandbox modes are orthogonal to the approval policy (on-request/never); an optional auto-review agent. (📄)
- Pi: none built in. (✅)
- Cline: plan (read-only) vs act. (📄)

## 7. Secrets
- `keytar` latest is 7.9.0 with no recent versions (🔎). Its repo archive status was not checked (🧠).
- `@napi-rs/keyring` 2.1.2, MIT (🔎), is the chosen optional dependency. Its behavior with headless Linux and libsecret was **not researched** (🧠).
- Fallback is a `0600` file plus a warning, as in TECH_STACK_DECISION.

## 8. Threat-model inputs (for security/THREAT_MODEL.md)

| Threat | Source of concern | Mitigation in Rylow |
|---|---|---|
| Prompt injection via repo files, tool output, web, MCP results, issue/PR text, skills | Agent reads untrusted text | `<untrusted>` wrappers; policy outside the model; no permission escalation from content; network-off sandbox |
| Secret exfiltration | Agent can read `.env` and keys, then send them out via web_fetch or shell | Secret files are R3; env allowlist; output redaction; network allowlist in sandbox |
| Shell injection | Model-built commands | argv arrays, no string interpolation; classifier refuses unparseable input (OpenCode precedent) |
| Path traversal and symlinks | `../`, symlink escapes; the Node permission model doesn't jail symlinks | realpath-based jail, re-checked at open time |
| Destructive operations | rm, reset --hard, force push | R3; trash instead of delete; shadow-git checkpoints |
| Untrusted MCP servers | Local stdio server is arbitrary code | Explicit user add and trust; sandboxed launch where possible; per-tool allowlists |
| OAuth token misuse | Cross-issuer token reuse | Issuer-keyed storage (MCP 2026-07-28) |
| Supply chain | npm dependencies | Few dependencies; lockfile; provenance publishing; `--ignore-scripts`-friendly install |

## Refuted claims
- ACP SDK package metadata (0-3), contradicted by the direct npm check.
- Codex per-OS "MXC" description (1-2).

## Gaps
- LSP integration patterns.
- GitHub and Vercel MCP vs REST.
- Web-search APIs.
- Keychain on headless Linux.
- Prompt-injection research (OWASP LLM 2025, CaMeL).
- A Windows sandbox that is production-ready for an npm CLI.
