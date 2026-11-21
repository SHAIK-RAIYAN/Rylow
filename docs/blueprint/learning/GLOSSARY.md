# Glossary

Alphabetical definitions of the terms used across the Rylow blueprint. Numbers in brackets point to topics in [LEARNING_GUIDE.md](LEARNING_GUIDE.md). Identifiers in `code` font are defined in [CANONICAL_SPEC.md](../CANONICAL_SPEC.md).

| Term | Definition |
|---|---|
| **AbortController / AbortSignal** | Built-in JavaScript objects for cancelling async work. Rylow creates one per turn and passes it to model calls, tools and subagents. [11] |
| **ACP (Agent Client Protocol)** | A JSON-RPC protocol between code editors (clients) and coding agents. The editor launches the agent over stdio. Rylow exposes it through `rylow acp`. [46] |
| **ADR (Architecture Decision Record)** | A short document that records one architectural decision, its context and its consequences. |
| **Agent loop** | The repeating cycle: build context → call model → run tools → record results → decide whether to continue. [28] |
| **AGENTS.md** | A cross-tool convention for project instruction files, read by Rylow as semi-trusted instructions. [40] |
| **Agent Skills** | An open format for reusable instructions: a folder with a `SKILL.md` file (YAML frontmatter + Markdown), loaded progressively. [47] |
| **Allowlist** | An explicit list of permitted items, such as commands, domains or environment variables. Anything not on it is excluded. |
| **Alternate screen** | A separate terminal buffer (DEC mode 1049) that full-screen apps draw into. Leaving it restores the previous screen, but the alternate screen has no scrollback. [6] |
| **ANSI escape sequence** | Bytes beginning with ESC that control the terminal instead of printing. [3] |
| **API key** | A secret string that authenticates you to a provider. Whoever holds it can spend your credit. [24] |
| **Approval mode** | Rylow's policy preset: `plan`, `ask`, `auto-edit`, `auto` or `yolo`. It maps risk levels to auto, ask or deny. [33] |
| **Artifact reference** | A pointer to large tool output stored outside the context, which can be fetched by ID. |
| **AST (Abstract Syntax Tree)** | A tree representation of parsed source code. [37] |
| **Audit log** | An append-only record of security-relevant actions (`~/.rylow/audit/`). [68] |
| **Backoff (exponential)** | Waiting progressively longer between retries. [14] |
| **Barrier (tool)** | A tool call that must run alone and in order, such as any R1+ call, as opposed to parallel-safe reads. |
| **Batch tool** | `batch`: runs several independent read-only calls concurrently for models that lack parallel tool calls. |
| **BM25** | A ranking function for keyword search. SQLite FTS5 implements it. [36] |
| **Bracketed paste** | Terminal mode 2004, which wraps pasted text in markers so it isn't treated as typed keys. [7] |
| **bubblewrap (bwrap)** | A Linux sandboxing tool built on namespaces. Codex and srt use it on Linux. [34] |
| **Budget** | A hard cap on tokens, cost, turns or time, set per task, session, agent or day. [44] |
| **Bun** | A fast JavaScript runtime. Best-effort supported via `bunx`. [10] |
| **bunx** | Bun's command for running a package's bin without installing it globally. [57] |
| **Capability detection** | Discovering at runtime what the terminal or model supports, instead of assuming. [4, 21] |
| **Capability metadata** | Catalog fields describing what a model supports: tools, vision, caching, reasoning, windows. [21] |
| **Catalog (model)** | Rylow's refreshable, dated data about providers and models. [21] |
| **Cell** | One character position in the terminal grid. Some characters occupy 2 cells. [5] |
| **Checkpoint** | A snapshot of workspace files (in a shadow git repo) taken before edits, so they can be undone. [41] |
| **CIMD (Client ID Metadata Document)** | An HTTPS URL that serves as an OAuth client ID and points to a metadata document. It is MCP's preferred registration method. [25, 45] |
| **CLI** | Command-line interface. [1] |
| **Codec** | Code that converts Rylow's normalized messages to and from one protocol family's wire format. [22] |
| **Cold start** | Time from launching `rylow` to the first useful frame. Target ≤ 300 ms. [61] |
| **Compaction** | Shrinking active context by clearing tool outputs and summarizing old spans. Raw events are kept. [39] |
| **ConPTY** | The Windows pseudo-console API that terminal emulators use. [2] |
| **Context manifest** | The `context.manifest` event, listing which sources were included in a request and why. [35] |
| **Context packet** | The assembled input for one model request. [35] |
| **Context rot** | Recall quality falls as context length grows. [16] |
| **Context window** | The maximum number of tokens a model can process per request. [16] |
| **Contract test** | A test checking that an adapter handles a provider's recorded wire format correctly. [60] |
| **Cosine similarity** | A measure of how close two embedding vectors are in direction. [20] |
| **CSI** | Control Sequence Introducer (`ESC [`). [3] |
| **DA1** | Primary Device Attributes query (`CSI c`). Used as a sentinel during probing. [4] |
| **DAG (Directed Acyclic Graph)** | A graph of tasks and dependencies with no cycles. [42] |
| **DCR (Dynamic Client Registration)** | An OAuth method (RFC 7591) for registering clients at runtime. Deprecated in MCP 2026-07-28. [45] |
| **DEC 2026 (synchronized output)** | Terminal mode that buffers an update and shows it atomically, preventing flicker. [6] |
| **Delegate** | `delegate` tool: starts one or more subagents. [42] |
| **Deny rule** | A permission rule that blocks an action. Deny always wins over allow and over saved approvals. [33] |
| **Differential rendering** | Writing only the changed parts of the screen. [6] |
| **Doom-loop guard** | Detects repeated identical tool calls or repeated failures and intervenes. [28] |
| **Effective budget** | `min(contextWindow, maxTokens) − reservedOutput − safety margin`. [16] |
| **Effort** | Rylow's reasoning level (`minimal…max`), mapped to each model's native parameter. [19] |
| **Embedding** | A vector representing the meaning of a piece of text. [20] |
| **Event** | A typed record in Rylow's log (`tool.completed`, `context.compacted`, …). [53] |
| **Event sourcing** | Storing changes as events and deriving state by replaying them. [53] |
| **Exfiltration** | Unauthorized transfer of data, such as secrets, out of the system. [64] |
| **Fallback (provider)** | Switching to another allowed provider or model after retryable failures. [14] |
| **Free tier** | Limited free usage on a provider, often with data-use or rate conditions. [27] |
| **FTS5** | SQLite's full-text search extension. [54] |
| **fsync** | An OS call that forces written data to disk. Used on key events for crash safety. [53] |
| **Golden test (snapshot)** | Comparing output against a stored reference file. [60] |
| **Grapheme cluster** | What a user perceives as one character. It may be several code points. [5] |
| **Headless mode** | Running without a TUI (`rylow run`, `--json`). [1] |
| **Idempotent** | Safe to repeat: doing it twice has the same effect as doing it once. [32] |
| **Ink** | A React-based terminal UI library. Candidate B in spike S1. [6] |
| **Inline rendering** | Drawing in the main screen buffer so scrollback is preserved. [6] |
| **Issuer (OAuth)** | The authorization server's identifier. MCP 2026-07-28 keys stored credentials by issuer. [25] |
| **Jitter** | Random variation added to retry delays. [14] |
| **JSON-RPC** | A lightweight RPC protocol using JSON. MCP, ACP and LSP all use it. [38, 45, 46] |
| **JSON Schema** | A standard for describing the shape of JSON data. [18] |
| **JSONL** | JSON Lines: one JSON object per line. [53] |
| **Just-in-time retrieval** | Loading data when needed rather than preloading everything. [35] |
| **Keychain** | An OS-provided encrypted secret store. [26] |
| **Kitty keyboard protocol** | An opt-in terminal protocol for unambiguous key events. [7] |
| **Ledger (task ledger)** | Rylow's structured task state. Its files, commands and checks fields are derived deterministically from events. [29] |
| **llama.cpp** | A C/C++ inference engine with an HTTP server (`llama-server`). [51] |
| **LM Studio** | A desktop app for running local models with an API server. [51] |
| **LSP (Language Server Protocol)** | The protocol for language intelligence: diagnostics, definitions, references. [38] |
| **LTS (Long-Term Support)** | A Node.js release line with extended maintenance. [10] |
| **Managed policy** | Organization-level settings that lock keys and override user and project settings. [56] |
| **MCP (Model Context Protocol)** | The protocol connecting AI apps to tool and data servers. [45] |
| **Migration (config)** | Automatic upgrade of old configuration formats. [56] |
| **Mock provider** | `mock/scripted`: a fake model that replays scripted responses for zero-cost testing. [60] |
| **Model reference** | `<provider-id>/<model-id>`, for example `ollama/qwen3-coder`. |
| **Model routing** | Choosing a model per role or task, with user approval. [44] |
| **MRTR (Multi Round-Trip Requests)** | The MCP 2026-07-28 mechanism replacing server-initiated requests: a result of `input_required` is answered by the client retrying the request. [45] |
| **Multiplexer** | tmux or screen. They sit between program and terminal and can alter capabilities. [2] |
| **NDJSON** | Newline-delimited JSON. Same as JSONL. Used by `rylow run --json`. |
| **NO_COLOR** | Environment variable convention: when set, programs should not emit color. [4] |
| **node:sqlite** | Node's built-in SQLite module. [54] |
| **npm org / scope** | The `@rylow` namespace on npm, owned by an organization. [57] |
| **npx** | npm's command for running a package's bin without a global install. [57] |
| **OAuth** | A delegated-authorization framework. [25] |
| **OIDC** | OpenID Connect: an identity layer on OAuth, also used by CI for trusted publishing. [58] |
| **Ollama** | A local model runner with native and compatible APIs. [51] |
| **OpenTUI** | A TUI library with a Zig native core, used by OpenCode. Deferred for Rylow. [10] |
| **Opaque reasoning** | Provider-specific reasoning payloads (encrypted or signed) that must be replayed unchanged to the same provider. [19] |
| **OSC** | Operating System Command escape (`ESC ]`): titles, hyperlinks, colors. [3] |
| **OSC 8** | The hyperlink escape sequence. [3] |
| **OSC 10/11** | Query or set the terminal's default foreground/background color. OSC 110/111 reset it. [8] |
| **Output contract** | The schema a subagent's result must match (`SubagentResult`). [42] |
| **Parallel tool calls** | Several tool calls proposed in one model turn. [17] |
| **Path jail** | Restricting file access to allowed roots after resolving real paths. [66] |
| **PKCE** | Proof Key for Code Exchange. Protects OAuth for public clients such as CLIs. [25] |
| **Plan mode** | Read-only mode for planning without edits (`/plan`). [33] |
| **Policy engine** | Code that assigns risk levels and decides allow, ask or deny. The model can't override it. [33] |
| **Progressive disclosure** | Loading skill metadata first, the body on activation, and resources on demand. [47] |
| **Prompt caching** | Provider reuse of computation for identical request prefixes. [23] |
| **Prompt injection** | Untrusted content that tries to steer the model. [63] |
| **Protected Resource Metadata (RFC 9728)** | The document an MCP server uses to tell clients its authorization server. [25] |
| **Protocol family** | One of Rylow's 5 wire formats: `openai-chat`, `openai-responses`, `anthropic-messages`, `google-genai`, `bedrock-converse`. [22] |
| **Provenance (npm)** | A signed statement linking a published package to its source and build. [58] |
| **Provider** | An LLM service or local server Rylow can call. [22] |
| **PTY** | Pseudo-terminal connecting a terminal emulator to programs. [2] |
| **Quirks** | Provider-specific adjustments on top of a protocol family codec. [22] |
| **Raw mode** | Terminal input mode delivering every keystroke immediately. [1, 7] |
| **Ratatui** | A Rust TUI library (used by Codex). Considered and rejected for Rylow's core. [10] |
| **realpath** | Resolved absolute path with symlinks followed. [66] |
| **Recall** | `recall` tool: FTS5 search over raw session events and summaries after compaction. [36] |
| **Redaction** | Masking secrets in text before storage or display. [64] |
| **Refresh token** | A long-lived OAuth token used to obtain new access tokens. [25] |
| **Repo map** | A ranked overview of a repository's structure and symbols. [37] |
| **Reserved output** | Tokens kept free in the window for the model's answer. [16] |
| **Resource indicator (RFC 8707)** | The OAuth `resource` parameter naming the target server. Required by MCP. [25] |
| **Risk level** | R0 read, R1 reversible write, R2 execute or network, R3 dangerous. [33] |
| **Role (model role)** | `main`, `plan`, `subagent`, `review`, `summarize`: each can use a different model. [44] |
| **Sandbox** | OS-level restriction on what a process can access. [34] |
| **sandbox-runtime (srt)** | Anthropic's Apache-2.0 OS sandbox library (Seatbelt/bubblewrap, alpha on Windows). [34] |
| **Scrollback** | Terminal history above the visible screen. Rylow preserves it. [6] |
| **Seatbelt** | The macOS sandbox (`sandbox-exec` with SBPL profiles). [34] |
| **Semaphore** | A concurrency limiter allowing N tasks at once. [44] |
| **Server-Sent Events (SSE)** | A streaming HTTP format of `data:` lines. [13] |
| **SGR** | Select Graphic Rendition: escape codes for colors and styles. [3] |
| **Shadow git** | A separate git repository used only for Rylow's checkpoints. [41] |
| **Shebang** | A first-line `#!/usr/bin/env node` telling POSIX systems how to run a script. [57] |
| **Shim (Windows)** | `.cmd` and `.ps1` launcher scripts npm creates for package bins. [57] |
| **SKILL.md** | The required file of an Agent Skill. [47] |
| **SSRF** | Server-Side Request Forgery: tricking a fetcher into requesting internal addresses. [52] |
| **stdio transport** | Communication over a child process's stdin/stdout (MCP, ACP, LSP). [45] |
| **Streamable HTTP** | MCP's HTTP transport for remote servers. [45] |
| **Structured output** | A model response constrained or validated against a schema. [18] |
| **Subagent** | A separate agent instance with isolated context, started by the main agent. [42] |
| **Summarize role** | The model role used for compaction summaries, often a cheaper model. [39] |
| **Supply chain** | Dependencies, build and distribution path of software. [67] |
| **Threat model** | A structured list of threats, mitigations and tests. [62] |
| **Token** | The unit a model reads and writes. [15] |
| **Tool call** | A model's structured request to run a tool. [17] |
| **Tool result clearing** | Replacing old tool outputs with stubs. The lightest compaction tier (T0). [39] |
| **tree-sitter** | An incremental parsing library with WASM builds. [37] |
| **Trusted publishing** | Publishing to npm from CI via OIDC with no long-lived tokens. [58] |
| **Trusted workspace** | A directory the user has explicitly trusted. Untrusted directories start in plan mode. [33] |
| **TUI** | Text user interface. [1] |
| **ULID** | Sortable unique ID used for events, sessions and agents. |
| **Untrusted block** | `<untrusted …>` wrapper marking content as data, not instructions. [63] |
| **User-Agent** | HTTP header identifying the client. Rylow sends `rylow/<version>` honestly. [12] |
| **vLLM** | A high-throughput open-source inference server. [51] |
| **WAL** | SQLite write-ahead logging mode, allowing concurrent readers. [54] |
| **Working set** | Files recently read or edited, re-attached fresh after compaction. [39] |
| **Worktree (git)** | An extra working directory on its own branch sharing one repository. [43] |
| **WFP** | Windows Filtering Platform. srt uses it for network egress control on Windows. [34] |
| **Yolo mode** | Auto-approve everything. Requires explicit opt-in every launch. [33] |
| **ZDR** | Zero Data Retention: a provider mode in which request data isn't stored. [19, 39] |
| **zod** | A TypeScript schema library used for every Rylow contract. [18] |
| **ZWJ** | Zero-width joiner: combines emoji into one grapheme. [5] |
