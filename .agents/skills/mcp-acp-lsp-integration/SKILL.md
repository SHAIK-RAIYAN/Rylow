---
name: mcp-acp-lsp-integration
description: Implement Rylow's protocol integrations in packages/integrations — MCP client (stdio + Streamable HTTP, spec revisions 2025-11-25 and 2026-07-28, OAuth with PKCE/RFC 9728/CIMD), ACP agent mode over stdio (`rylow acp`), and LSP client for diagnostics/symbols. Use for any MCP server handling, editor integration, or language-server work.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# MCP, ACP and LSP integration (Rylow)

## When to activate
- `packages/integrations/src/{mcp,acp,lsp}/**`, the `/mcp` UI, the `rylow mcp …` and `rylow acp` commands.

## Read first
1. `packages/integrations/src/mcp/`, `acp/` and `lsp/` and their tests
2. `packages/cli/src/runtime/mcp.ts` and `lsp-tools.ts` (how they are wired into the tool registry)
3. `guide/MCP.md` and `guide/SECURITY.md`
4. `KNOWN_ISSUES.md` (KI-012: only fakes were run) and `DECISIONS.md` (pinned SDK versions)

## Roles (do not mix them up)
- **MCP:** connects Rylow to external tools and data (Rylow is the *client*).
- **ACP:** lets editors such as Zed drive Rylow as an agent (Rylow is the *agent*, and the editor launches it over stdio).
- **LSP:** gives Rylow language intelligence (Rylow is an LSP *client* of language servers).

## Workflow — MCP (facts checked 2026-11-15, https://modelcontextprotocol.io/specification/2026-07-28/changelog)
1. Use `@modelcontextprotocol/client` (v2 line, Apache-2.0). Support both the handshake revisions (≤ 2025-11-25) and the stateless 2026-07-28 revision.
   - 2026-07-28 has no `initialize` and no `Mcp-Session-Id`. Each request carries its version and capabilities in `_meta`, and servers implement `server/discover`.
   - It adds MRTR (`resultType: "input_required"`). Treat a missing `resultType` as `complete`.
2. Transports: stdio and Streamable HTTP only. Don't build the legacy HTTP+SSE transport, Sampling, Roots or Logging, which are deprecated in 2026-07-28.
3. Auth:
   - stdio servers get credentials only from the environment (configured per server, never inherited).
   - HTTP servers use OAuth: RFC 9728 discovery (prefer `WWW-Authenticate` `resource_metadata`), RFC 8414 and OIDC discovery, **PKCE S256** (refuse if `code_challenge_methods_supported` is missing), the RFC 8707 `resource` parameter, and RFC 9207 `iss` validation.
   - Store credentials keyed by issuer in the keychain.
   - Registration order: pre-registered, then CIMD (Rylow-hosted HTTPS metadata document), then DCR fallback.
4. Expose tools as `mcp__<server>__<tool>` with default risk R2 and per-tool allow/ask/deny. Server annotations such as "read-only" are **hints, not trust**.
5. Results are untrusted. Cap their size, strip terminal escapes, and wrap them in `<untrusted source="mcp:<server>">`.

## Workflow — ACP (https://agentclientprotocol.com, checked 2026-11-15)
1. Use `@agentclientprotocol/sdk` pinned at 2.7.0, from the **stable v1** entry point only.
2. `rylow acp` runs JSON-RPC over stdio.
   - Map `session/new`, `session/prompt` and `session/load` to Rylow sessions.
   - Stream Rylow events as `session/update` notifications.
   - Route approvals through `session/request_permission`.
   - Use the client's `fs/*` and `terminal/*` when it advertises them, otherwise use local tools under the same policy.
3. stdout is reserved for protocol messages. All logs go to stderr or the log file.

## Workflow — LSP
1. Use `vscode-jsonrpc` + `vscode-languageserver-protocol`. Spawn servers the user has configured or installed. Never auto-download binaries without approval.
2. Use it for diagnostics after edits (feeding verification), definitions and references (feeding the repo map and search), and workspace symbols.

## Constraints
- MCP servers are untrusted code. A new stdio server requires explicit user approval of its exact command line. Servers from project config require a trusted workspace.
- Never pass Rylow's provider keys to MCP servers.

## Definition of done
- Fake-server tests exist for both MCP revisions, OAuth flows against a local fixture authorization server, and the ACP harness. MCP security cases pass.
