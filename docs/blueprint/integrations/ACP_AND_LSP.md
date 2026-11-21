# ACP and LSP Integration

**Purpose and scope.** This document covers two protocols that are often confused with MCP:
- **ACP:** Rylow running as an agent *inside an editor*.
- **LSP:** Rylow consuming language servers for diagnostics, symbols and references.

## 0. Role boundaries: MCP vs ACP vs LSP

| Protocol | Who is the server? | Who is the client? | What flows | Rylow's role |
|---|---|---|---|---|
| **MCP** | External tool/data provider (GitHub, DB, browser) | The agent (Rylow) | Tool calls, resources, prompts | **Client** ([MCP.md](MCP.md)) |
| **ACP** | The coding agent (Rylow) | The editor/IDE (e.g. Zed) | User prompts in, agent updates/diffs/permission requests out, fs/terminal access delegated to the editor | **Agent** (`rylow acp`) |
| **LSP** | Language server (tsserver, pyright, gopls, rust-analyzer…) | Editor, or here Rylow | Diagnostics, symbols, references, definitions | **Client** (internal) |

```mermaid
flowchart LR
  Editor[Editor e.g. Zed] -- ACP JSON-RPC over stdio --> Rylow[rylow acp]
  Rylow -- MCP --> Tools[MCP servers]
  Rylow -- LSP JSON-RPC over stdio --> LS[Language servers]
  Rylow -- HTTPS --> LLM[Model providers]
```

---

## Part A — ACP (`rylow acp`)

### A1. Facts and references (checked 2026-11-15)

| Fact | Status | Source |
|---|---|---|
| ACP is a standard JSON-RPC protocol between code editors (clients) and AI coding agents. Its one standard transport is **stdio**: the editor launches the agent as a subprocess on demand. Custom transports are allowed. A Streamable HTTP remote transport is being drafted (RFD). | Verified 3-0 | https://agentclientprotocol.com/overview/architecture ; …/protocol/transports |
| Client→agent methods: `initialize`, `authenticate`, `session/new`, `session/prompt`, optional `session/load`, `session/set_mode`. Agent→client: `session/request_permission`, optional `fs/read_text_file`, `fs/write_text_file`, `terminal/*`, `elicitation/create`. Updates stream via `session/update` notifications. | Verified 3-0 | …/protocol/overview |
| ACP `ContentBlock` is a superset of the MCP 2025-06-18 ContentBlock, so MCP tool output can be forwarded unchanged | Verified 3-0 | …/protocol/content |
| One connection can carry several concurrent sessions. The editor can pass its configured MCP servers to the agent, or proxy MCP through itself. | Extracted | agentclientprotocol.com |
| Stable v1 schema. v2 is published as a draft with a v1→v2 migration guide. | Extracted; fast-changing | agentclientprotocol.com |
| `@agentclientprotocol/sdk@2.7.0`, **Apache-2.0**, no `engines` field. Peer `zod ^3.25.76 \|\| ^4.0.0`, optional peer `@modelcontextprotocol/server ^2.4.0`. Default entry point = stable v1, with `/unstable` and `/experimental/v2` subpaths. Builder API: `agent({name}).onRequest(methods.agent.initialize, …)` then `connect(stream)`. `ndJsonStream(output, input)` builds a stream. Older releases used `AgentSideConnection`. | Package/license/version **verified via npm registry 2026-11-15** (an earlier research claim about it was refuted 0-3 against the GitHub repo page; the registry is authoritative). API shape is medium confidence. | npm; https://github.com/agentclientprotocol/typescript-sdk |
| Zed is an ACP client. Gemini CLI's `zedIntegration.ts` is cited as a complete ACP agent implementation. The Cline CLI has an `--acp` flag. Hermes reports progress to ACP clients. | Extracted | SDK README; Cline README; Hermes docs |

### A2. Design

`rylow acp` starts a headless Rylow process that speaks ACP v1 on stdin/stdout:
- stdout carries **only** protocol messages.
- Logs go to `~/.rylow/logs/acp-<date>.log`.
- stderr carries fatal errors only.

```ts
// packages/integrations/src/acp/server.ts (sketch; pin @agentclientprotocol/sdk exactly)
import { agent, methods, ndJsonStream } from "@agentclientprotocol/sdk";
const a = agent({ name: "rylow" });
a.onRequest(methods.agent.initialize, async (req) => ({ /* protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } }, authMethods: [...] */ }));
a.onRequest(methods.agent.newSession, async ({ cwd, mcpServers }) => sessions.create({ cwd, mcpServers, origin: "acp" }));
a.onRequest(methods.agent.prompt, async ({ sessionId, prompt }, ctx) => runTurnStreamingToAcp(sessionId, prompt, ctx));
await a.connect(ndJsonStream(process.stdout, process.stdin));
```

(Method constant names are illustrative and must be confirmed against the pinned SDK's `acp.d.ts` in M5.)

**Method mapping:**

| ACP | Rylow |
|---|---|
| `initialize` | Return capabilities: `loadSession: true`, prompt capabilities (image if the main model supports vision, embedded context), `authMethods` |
| `authenticate` | Provider credential setup is **not** done via ACP. Rylow advertises methods telling the user to run `rylow auth login <provider>` in a terminal, or reads env keys. Rylow never accepts raw API keys over ACP messages (they would end up in editor logs). |
| `session/new` `{cwd, mcpServers}` | Create a session with `origin:"acp"` and project root = `cwd` (trust rules apply: an untrusted cwd forces `plan` mode until the user trusts it via the permission flow). Editor-provided `mcpServers` are treated like **user-layer** servers for that session only (the editor user configured them). |
| `session/load` | `rylow resume` semantics: replay persisted events as `session/update` notifications |
| `session/prompt` | One agent turn. Resolves with a stop reason when the loop ends (`end_turn`, `cancelled`, `max_tokens`/budget, refusal). |
| `session/cancel` (notification) | Abort the turn's `AbortController` |
| `session/set_mode` | Maps to approval modes `plan · ask · auto-edit · auto` (`yolo` is **not** offered over ACP) |
| `session/request_permission` (agent→client) | Emitted for every `tool.approval.requested`. Options map to approve once / approve for session / reject. The policy engine still decides *whether* approval is needed. |
| `fs/read_text_file`, `fs/write_text_file` | **Used if the client advertises them**, so the editor sees unsaved buffers and records edits. Rylow's path jail and checkpoints still apply: a checkpoint is created before a write and then the write is delegated. Otherwise Rylow uses the local fs. |
| `terminal/*` | Used for `shell` when the client supports it (the user sees commands in the editor terminal). Sandbox wrapping still applies to the command line. If unsupported, use the local ProcessRunner. |

**Event mapping (`@rylow/protocol` → `session/update`):**

| Rylow event | ACP update |
|---|---|
| `assistant.delta` | agent message chunk |
| `reasoning.delta` | agent thought chunk (only if `ui.showReasoning` ≠ hidden) |
| `tool.proposed` / `tool.started` | tool call (pending → in_progress) with kind (read/edit/execute/fetch/other) and locations (paths) |
| `tool.completed` / `tool.failed` / `tool.cancelled` | tool call update (completed/failed) with content (text, diff for edits) |
| `plan.updated` | plan entries (priority/status) |
| `usage.recorded`, `budget.*`, `context.*` | not mapped (logged); exposed only via a Rylow-specific extension field if ACP v1 allows `_meta` (UNVERIFIED) |

**Security:**
- The ACP peer is the editor process the user launched. It is trusted as the user interface but **not** as a source of model instructions beyond prompts.
- Content from `fs/read_text_file` is untrusted file content, like any file.
- Remote ACP transports are **not supported** before M6, pending a separate threat model.

### A3. Acceptance criteria and tests

- A **conformance test** uses the SDK's client builder plus `ndJsonStream` over in-memory streams to drive `rylow acp` with the mock provider. It covers initialize, new session, a prompt with 2 tools including one approval, cancel mid-turn, and a load session replay.
- Manual test: Zed (or another ACP client) connects and runs a fixture task (M5 exit).
- Nothing other than valid NDJSON is written to stdout (fuzzed test with forced warnings).

---

## Part B — LSP client

### B1. Facts and references

- `vscode-jsonrpc@10.0.0` (MIT, Node ≥14.17) and `vscode-languageserver-protocol@3.18.5` (MIT): npm registry, checked 2026-11-15.
- OpenCode's LSP integration: earlier research extracted that `lsp` is no longer a V2 core *permission action* in OpenCode (https://opencode.ai/v2/docs/permissions/). How OpenCode spawns servers is **UNVERIFIED** here. Rylow's design below is original.

### B2. Design

Purpose: give the agent **ground-truth feedback** after edits (diagnostics) and precise navigation (definitions/references/symbols) without the model guessing.

- **Server discovery** (`lsp.*` settings). Rylow never auto-installs language servers in M5. It uses a built-in table of language → server command, *found on PATH*, with user overrides:

```jsonc
"lsp": {
  "enabled": true,
  "servers": {
    "typescript": { "command": ["typescript-language-server", "--stdio"], "extensions": [".ts",".tsx",".js",".jsx",".mjs",".cjs"], "rootMarkers": ["tsconfig.json","package.json"] },
    "python":     { "command": ["pyright-langserver", "--stdio"], "extensions": [".py"], "rootMarkers": ["pyproject.toml","setup.py"] },
    "go":         { "command": ["gopls"], "extensions": [".go"], "rootMarkers": ["go.mod"] },
    "rust":       { "command": ["rust-analyzer"], "extensions": [".rs"], "rootMarkers": ["Cargo.toml"] }
  },
  "diagnosticsAfterEdit": true,
  "diagnosticsWaitMs": 1500,
  "maxDiagnosticsPerFile": 20,
  "idleShutdownMs": 600000
}
```

  The commands above are conventional server binaries. Whether each is installed is checked at runtime, and they are listed in `rylow doctor`. Project-layer `lsp.servers` overrides with custom commands require workspace trust (they execute binaries).

- **Lifecycle:**
  - Start lazily when the agent first touches a file with a matching extension.
  - The root comes from the nearest `rootMarkers`.
  - `initialize` with minimal client capabilities (`publishDiagnostics`, `documentSymbol`, `definition`, `references`, `workspaceSymbol`). Rylow does **not** request completion.
  - Keep alive while used. Shut down after `idleShutdownMs` or at session end (`shutdown`/`exit`, then kill after 2 s).
  - One crash → restart once, then mark the server unavailable for the session.
  - The process runs through `ProcessRunner` with the env allowlist (and inside the OS sandbox if active, with read-only workspace access).
- **Document sync:** after Rylow edits a file, send `didOpen` (first time) or `didChange` (full text). Rylow-originated changes only; Rylow does not watch the filesystem for LSP in M5.
- **Diagnostics after edit:** when `lsp.diagnosticsAfterEdit`, the tool executor waits up to `diagnosticsWaitMs` after an R1 edit for `publishDiagnostics` on the changed files. It then appends a compact block to the edit tool's result:
  `diagnostics (typescript): src/routes/users.ts:42:7 error TS2339 Property 'parse' does not exist on type …` (max `maxDiagnosticsPerFile`, errors before warnings).
  This is the main value: immediate self-correction without running the full build. It complements `run_check`, which remains the verification authority.
- **Tools exposed to the model (R0)**, registered only when at least one server is available:
  - `lsp_symbols({ path })` → document symbols, as a tree flattened to `kind name line`
  - `lsp_definition({ path, line, column })`
  - `lsp_references({ path, line, column, limit? })`
  - `lsp_workspace_symbols({ query, limit? })`

  These are additions to CANONICAL_SPEC §7, recorded in `_audit/tui-integrations-notes.md` for the canonical list owner. `repo_map` uses LSP document symbols when available, else tree-sitter.

### B3. Failure modes and security

| Failure | Mitigation |
|---|---|
| Language server not installed | Tools not registered; `doctor` hint; agent falls back to grep/repo_map |
| Slow servers (rust-analyzer indexing) | Diagnostics wait is capped; a "pending" note is returned instead of blocking |
| Server executes project code (some servers run build scripts or plugins) | Treated as R2 executable. Starting a server in an untrusted workspace is not allowed. Inside the OS sandbox when available. |
| Huge diagnostic floods | Per-file cap, dedupe, only changed files |

### B4. Acceptance criteria and tests

- Integration test with `typescript-language-server` (dev dependency in CI only): introduce a type error via `edit_file` → the tool result includes the diagnostic within 3 s. Fixing it clears the diagnostic.
- Unit tests with a fake LSP server over in-memory `vscode-jsonrpc` streams: lifecycle, crash restart, idle shutdown, the didChange sequence.
- With no servers on PATH: the tools are absent and no errors occur.

## Dependencies and licensing

`@agentclientprotocol/sdk@2.7.0` (Apache-2.0; pin exactly), `zod` (MIT, shared), `vscode-jsonrpc@10` and `vscode-languageserver-protocol@3.18` (MIT). Language servers are user-installed, and their licenses are the user's concern; Rylow does not redistribute them.

## Open questions

1. What are the exact ACP v1 method-constant names and the `_meta` extension rules in SDK 2.7.0? (M5 spike; pin and re-check.)
2. When ACP v2 leaves draft, plan a migration window.
3. Should Rylow offer an opt-in installer for common language servers (`rylow lsp install typescript`)? It is R2/network and deferred.
4. Should LSP-based "rename symbol" become an R1 tool? Deferred to post-1.0. It is powerful but multi-file and must go through `apply_patch` checkpoints.
