# Rylow — Canonical Spec (single source of truth for names and identifiers)

> **Status:** Normative. Every other document in this blueprint MUST use the names defined here.
> If a document disagrees with this file, this file wins. Change this file first, then propagate.
> Research date for all facts: **2026-11-15**.

This file is deliberately terse. It defines *identifiers*; the reasoning lives in
[ARCHITECTURE.md](ARCHITECTURE.md), [TECH_STACK_DECISION.md](TECH_STACK_DECISION.md) and the [ADRs](ADR/).

---

## 1. Product identifiers

| Item | Value |
|---|---|
| Product name | **Rylow** |
| npm package (only published package until v1.0) | **`@rylow/cli`** (npm org scope `@rylow` must be created by the owner — free for public packages; name verified unclaimed on 2026-11-15) |
| Executable | **`rylow`** |
| Install / run | `npm install -g @rylow/cli` → `rylow` · `npx -y @rylow/cli` · `bunx @rylow/cli` · `pnpm dlx @rylow/cli` |
| **Never** document | `npx install …` / `bunx install …` (wrong syntax) |
| Runtime minimum | **Node.js ≥ 22.19.0** (`engines.node: ">=22.19.0"`); tested on Node 22, 24, 26 LTS lines. Bun ≥ 1.3 is *best-effort supported* via `bunx` |
| License (recommended) | Apache-2.0 (patent grant; compatible with all chosen deps) — owner decision |
| Repo name | `rylow` (monorepo) |

## 2. Monorepo packages (npm workspaces)

Only `@rylow/cli` is published; all others are `"private": true` and bundled into the CLI by `tsdown` until a public SDK is intentionally released.

| Path | Package | Responsibility | May depend on |
|---|---|---|---|
| `packages/protocol` | `@rylow/protocol` | Shared types + zod schemas: events, messages, tool contracts, settings schema, error codes. **No runtime deps except zod.** | zod |
| `packages/ai` | `@rylow/ai` | Provider layer: protocol codecs, provider registry, model catalog, streaming, usage/cost. | protocol |
| `packages/core` | `@rylow/core` | Agent loop, tool registry & executor, policy engine, context engine, session store, orchestrator (subagents), skills loader. | protocol, ai, sandbox |
| `packages/tools` | `@rylow/tools` | Built-in tool implementations (fs, search, shell, git, checks, web, todo). | protocol, sandbox |
| `packages/sandbox` | `@rylow/sandbox` | Path jail, command classifier, process runner, OS sandbox adapters. | protocol |
| `packages/integrations` | `@rylow/integrations` | MCP client, ACP server mode, LSP client, GitHub/Vercel/web-search adapters. | protocol, core |
| `packages/tui` | `@rylow/tui` | Renderer adapter, components, theme engine, terminal capability detection, keymaps. | protocol |
| `packages/cli` | `@rylow/cli` | Entry point, argument parsing, command router, interactive app, headless modes. **Published.** | all |
| `packages/testkit` | `@rylow/testkit` | Mock provider (scripted), fixture repos, golden-frame helpers, fake clock. | protocol, ai, core |
| `packages/bench` | `@rylow/bench` | Offline benchmark harness (long-context, edit accuracy, security, perf). | testkit, core |

Dependency rule: arrows only point "down" this list's *May depend on* column. `protocol` never imports anything from Rylow. `tui` never imports `core` (it consumes events via `@rylow/protocol` types only).

## 3. Filesystem layout on user machines

| Purpose | Path | Notes |
|---|---|---|
| Rylow home | `~/.rylow/` | Override with `RYLOW_HOME`. Same on all OSes (Windows: `%USERPROFILE%\.rylow\`). |
| User settings | `~/.rylow/settings.json` | JSON with `$schema`; comments allowed (JSONC parser). |
| Credentials fallback file | `~/.rylow/credentials.json` | Only when OS keychain unavailable; mode `0600` (POSIX) / user-only ACL (Windows). Never in project. |
| Themes | `~/.rylow/themes/*.json` | |
| User skills | `~/.rylow/skills/<skill-name>/SKILL.md` | Also reads `~/.agents/skills/` (cross-tool convention) read-only. |
| Sessions | `~/.rylow/sessions/<project-id>/<session-id>/events.jsonl` | `project-id` = sha256(realpath of project root)[0..16]. |
| Session index | `~/.rylow/index.sqlite` | Derived, rebuildable (FTS5). Deleting it loses nothing. |
| Audit log | `~/.rylow/audit/<yyyy-mm>.jsonl` | Append-only, redacted. |
| Model catalog cache | `~/.rylow/cache/catalog.json` | Refreshable; seed catalog ships in the package. |
| Logs | `~/.rylow/logs/rylow-<date>.log` | Redacted; rotated, 14-day default retention. |
| Project config | `<root>/.rylow/settings.json` | Committed. |
| Project local config | `<root>/.rylow/settings.local.json` | Git-ignored (Rylow adds to `.git/info/exclude`, never edits `.gitignore` unasked). |
| Project skills | `<root>/.rylow/skills/<name>/SKILL.md` and `<root>/.agents/skills/<name>/SKILL.md` | |
| Project memory | `<root>/.rylow/memory/` (`decisions.md`, `facts.jsonl`) | Committed only if user opts in. |
| Project instructions | `<root>/AGENTS.md` (primary), `<root>/RYLOW.md` (optional, Rylow-specific), nested `AGENTS.md` in subdirs | |
| Workspace trust store | `~/.rylow/trust.json` | Trusted project roots (user-level only). |
| Composer history | `~/.rylow/sessions/<project-id>/history.jsonl` | Prompt history for Ctrl+R / arrows. |
| Skills lockfiles | `~/.rylow/skills/skills-lock.json`, `<root>/.rylow/skills-lock.json` | Pinned skill sources + hashes. |
| Checkpoint store | `~/.rylow/checkpoints/<project-id>.git` | Shadow git repo (never the user's repo). |
| Crash reports | `~/.rylow/logs/crash-<ts>.json` | Local only, redacted. |
| Trash | `<root>/.rylow/trash/<ts>/` | `delete_path` target when possible. |
| Progress file | `<root>/.rylow/progress.md` | Long-task progress notes (ledger export). |
| Personas | `<root>/.rylow/agents/*.md`, `~/.rylow/agents/*.md` | Custom subagent personas. |
| Custom commands | `<root>/.rylow/commands/*.md`, `~/.rylow/commands/*.md` | |
| Ignore file | `<root>/.rylowignore` | Extra context/tool exclusions (gitignore syntax). |
| Managed policy | `/etc/rylow/managed-settings.json` · `/Library/Application Support/Rylow/managed-settings.json` · `%ProgramData%\Rylow\managed-settings.json` | Admin-enforced settings and `locks`. |
| Worktrees for subagents | `<root>/../.rylow-worktrees/<repo>/<agent-id>/` | Outside the repo to avoid nested-repo confusion; configurable. |

## 4. CLI commands (top level)

```
rylow                      # interactive TUI in current directory
rylow "prompt"             # interactive TUI with initial prompt
rylow run "prompt"         # headless: run to completion, print final answer (alias: rylow -p "prompt")
rylow run --json "prompt"  # headless NDJSON event stream (stable schema = @rylow/protocol events)
rylow resume [session-id]  # resume a session (picker if omitted)
rylow sessions [list|show|delete|export|reindex]
rylow auth [login|logout|status] [provider]
rylow provider [list|add|remove|test|show] [id]
rylow model [list|set|info|refresh] [model-ref]
rylow config [get|set|unset|edit|path|validate] [key] [value]
rylow theme [list|set|import|export|preview] [name]
rylow skills [list|search|install|remove|update|trust|block|validate] [source]
rylow mcp [list|add|remove|import|enable|disable|test|login|logout] [name]
rylow doctor [--reset-terminal]  # environment + terminal capability + provider connectivity report
rylow completion <bash|zsh|fish|powershell>   # print shell completion script
rylow audit [--session <id>] [--since <date>] [--kind <k>] [--json]
rylow uninstall [--purge] [--purge-sandbox]   # remove Rylow data; prints the npm uninstall command
rylow update               # check/apply update (prints the right command for the install method)
rylow acp                  # run as an ACP agent over stdio (for Zed and other ACP clients)
rylow bench [suite]        # offline benchmarks (no paid APIs unless --allow-paid)
rylow --version | --help
```

Global flags: `--cwd <dir>`, `--model <provider/model>`, `--effort <level>`, `--mode <approval-mode>`, `--profile <name>`, `--no-color`, `--ascii`, `--plain`, `--theme <name>`, `--config <path>`, `--yes` (headless auto-approve within the mode only), `--trust` (trust the workspace for this run), `--accept-free-tier-terms`, `--max-cost <usd>`, `--max-turns <n>`, `--offline`.

`config migrate` is a subcommand of `rylow config`. Dev-only (hidden in release builds): `rylow dev record-fixture`. Headless exit codes are `0` ok, `1` error, `2` usage, `3` needs input/approval/consent, `4` blocked (loop/checks), `5` budget exceeded, `6` policy denied, as defined in [agent/AGENT_LOOP.md](agent/AGENT_LOOP.md) §8, `130`/`143` signals.

## 5. Slash commands (interactive)

| Command | Purpose |
|---|---|
| `/help` | Commands + key bindings |
| `/platform` (alias `/provider`) | Pick/add/configure provider |
| `/model` | Pick model for a role (`/model`, `/model review`, `/model summarize`) |
| `/effort` | `minimal · low · medium · high · max` (only levels the model supports are shown) |
| `/login` · `/logout` | Credential flows for the current/named provider (API key or officially permitted OAuth only) |
| `/mode` | Approval mode: `plan · ask · auto-edit · auto · yolo` |
| `/plan` | Toggle plan mode (read-only planning) |
| `/context` | Context inspector (manifest, token breakdown, what was compacted) |
| `/compact [focus]` | Force compaction, optional focus hint |
| `/recall <query>` | Search compacted/raw session history |
| `/memory` | View/edit project memory & decisions |
| `/tasks` | Task ledger (plan items, statuses) |
| `/agents` | Subagent monitor (status, budget, cancel) |
| `/diff` | Session diff viewer |
| `/undo` · `/checkpoint` · `/rewind` | Restore to checkpoint (files + conversation) |
| `/git` | Git status panel |
| `/review` | Review current changes (optionally with multiple models) |
| `/skills` | List/activate/trust skills |
| `/mcp` | MCP server manager |
| `/settings` | Settings UI |
| `/theme` | Theme picker with live preview |
| `/cost` | Token + cost breakdown, budgets |
| `/sessions` · `/resume` · `/new` · `/fork` | Session management |
| `/init` | Generate/refresh `AGENTS.md` for the repo |
| `/doctor` | Diagnostics |
| `/alias` | Define custom command aliases |
| `/export` | Export session (markdown/JSON) |
| `/bug` | Create a redacted bug-report bundle locally (no upload) |
| `/permissions [explain <command>]` | Show active rules; explain how a command would be classified |
| `/copy [code\|message]` | Copy last code block / message (OSC 52 or native clipboard, opt-in) |
| `/quit` (`/exit`) | Exit |

Custom commands: Markdown prompt templates in `.rylow/commands/*.md` and `~/.rylow/commands/*.md` become `/name`.

## 6. Approval modes and risk levels

**Risk levels** (assigned by the policy engine, never by the model):

| Level | Name | Examples |
|---|---|---|
| `R0` | read | read/list/grep inside workspace; git status/diff/log |
| `R1` | write-reversible | write/edit/patch inside workspace (checkpointed) |
| `R2` | execute | shell commands classified non-destructive; network fetch; MCP tool calls; tests/builds |
| `R3` | dangerous | delete, writes outside workspace, git push/reset --hard/force, package publish, deploy, DB writes, secrets files, unclassifiable commands |

**Approval modes:**

| Mode | R0 | R1 | R2 | R3 |
|---|---|---|---|---|
| `plan` | auto | **deny** | deny (except allowlisted read-only commands) | deny |
| `ask` | auto | ask | ask | ask |
| `auto-edit` (**default in trusted workspace**) | auto | auto (+checkpoint) | ask unless allowlisted | ask |
| `auto` | auto | auto | auto **only if OS sandbox active**, else ask | ask |
| `yolo` | auto | auto | auto | auto (still logged; requires `--mode yolo` explicitly each launch or `allowYolo: true` in user settings) |

Untrusted workspace (first launch in a directory) → forced `plan` until the user trusts it. Hard denies from settings (`permissions.deny`) always win over any mode.

## 7. Built-in tools (canonical names)

| Tool | Risk | Notes |
|---|---|---|
| `read_file` | R0 | line ranges; image support if model supports vision |
| `read_many` | R0 | batch read up to N files/ranges in one call |
| `list_dir` | R0 | depth-limited tree, respects ignore rules |
| `glob` | R0 | |
| `grep` | R0 | ripgrep if available, JS fallback |
| `repo_map` | R0 | ranked symbol map for a path/query |
| `semantic_search` | R0 | only when an index exists; falls back to `grep`+BM25 |
| `write_file` | R1 | create/overwrite; requires prior read for overwrite |
| `edit_file` | R1 | exact string replacement(s), uniqueness enforced |
| `apply_patch` | R1 | multi-file unified/V4A-style patch, atomic |
| `move_path` | R1 (in workspace) | |
| `delete_path` | R3 | moves to `.rylow/trash` when possible |
| `shell` | R2/R3 by classifier | foreground command with timeout & output cap |
| `process_start` / `process_status` / `process_stop` | R2 | background processes (dev servers, watchers) |
| `git_status` / `git_diff` / `git_log` | R0 | |
| `git_branch` / `git_commit` | R1 (`commit` asks unless `git.autoCommit`) | |
| `git_worktree` | R1 | create/list/remove subagent worktrees |
| `checkpoint` | R1 | create/restore Rylow checkpoints (shadow git) |
| `run_check` | R2 | runs configured `test` / `lint` / `typecheck` / `build` / `format` commands; structured result |
| `web_search` | R2 (network) | provider-agnostic adapter |
| `web_fetch` | R2 (network) | HTML→markdown, size-capped, untrusted-wrapped |
| `todo_write` | R0 | updates the task ledger |
| `ask_user` | R0 | structured question to the human |
| `delegate` | R0 (spawn) | start subagent(s); budget-checked |
| `agent_wait` / `agent_cancel` | R0 | |
| `skill_load` | R0 | load full body of an available skill |
| `recall` | R0 | search compacted/raw session history (FTS5) |
| `memory_write` | R1 | propose a project memory entry (user-confirmed unless `memory.autoAccept`) |
| `batch` | inherits max risk of inner calls | run several independent R0 calls concurrently |
| `lsp_symbols` / `lsp_definition` / `lsp_references` / `lsp_workspace_symbols` | R0 | only when an LSP server is running for the language (M5) |
| `mcp_search_tools` | R0 | lazy MCP tool exposure: search tool descriptions across connected servers |
| `mcp_resource_read` | R2 | read an MCP resource |
| `gh_pr_view` / `gh_checks` / `gh_issue_view` | R2 | native GitHub minimal adapter (M5) |
| `gh_pr_create` | R3 | always asks (outward-facing) |
| MCP tools | R2 default | exposed as `mcp__<server>__<tool>` |

## 8. Event types (`@rylow/protocol` → `events.jsonl`, NDJSON output, ACP mapping)

Every event: `{ v: 1, id: "evt_<ulid>", ts: ISO-8601, session: "ses_<ulid>", agent: "main" | "agt_<ulid>", parent?: id, type, data }`.

```
run.result (headless NDJSON only: final line with status, exit code, summary, usage — not persisted)
session.started | session.resumed | session.ended
turn.started | turn.completed
user.message
assistant.delta (not persisted; streaming only) | assistant.message
reasoning.delta (not persisted) | reasoning.message (persisted with provider-opaque payload)
tool.proposed | tool.approval.requested | tool.approval.resolved
tool.started | tool.output.delta (not persisted) | tool.completed | tool.failed | tool.cancelled
plan.updated | task.updated
context.manifest | context.compacted | context.recalled
checkpoint.created | checkpoint.restored
agent.spawned | agent.progress | agent.completed | agent.failed | agent.cancelled
model.switched | provider.fallback
usage.recorded | budget.warning | budget.exceeded
error.raised
memory.proposed | memory.accepted
```

## 9. Settings key namespaces

`model.*` · `catalog.*` · `providers.*` · `effort` · `permissions.*` · `sandbox.*` · `shell.*` · `tools.*` · `context.*` · `session.*` · `checkpoints.*` · `memory.*` · `agents.*` · `routing.*` · `budget.*` · `checks.*` · `git.*` · `web.*` · `mcp.*` · `skills.*` · `lsp.*` · `ui.*` · `theme.*` · `keybindings.*` · `aliases.*` · `telemetry.*` · `privacy.*` · `update.*` · `locks` (managed scope only). Full schema and the authoritative key list: [product/SETTINGS.md](product/SETTINGS.md).

Canonical key choices (resolved during the consistency audit):
- Model roles: `model.main|plan|subagent|review|summarize|title`. **Not** `model.roles.*`.
- Approval mode: `permissions.mode`. Yolo opt-in: `permissions.allowYolo`.
- Context cap: `context.maxTokens` = `200000` by default. `null` means the full model window.
- Model-facing tool output cap: `tools.maxOutputBytes` = 30000. Per-tool overrides are `shell.maxOutputBytes` and `mcp.maxOutputBytes`.
- Checkpoint storage limits: `checkpoints.maxSizeMB`, `checkpoints.maxFileMB`.
- Worktree retention: `agents.keepWorktrees`.
- Web blocklist: `web.deniedDomains`.
- Data-use consent record: `privacy.acknowledged.<provider>.<projectId>`.
- Hosted-API kill switch: `budget.hostedApisEnabled`.
- Routing: `routing.mode` = `off|suggest|auto`.

## 10. Model reference format

`<provider-id>/<model-id>` e.g. `openai/gpt-5.3-codex`, `anthropic/claude-sonnet-5-5`, `google/gemini-3.8-flash`, `ollama/qwen3-coder`, `openrouter/<vendor>/<model>`. Provider ids: `openai, anthropic, google, vertex, xai, deepseek, mistral, qwen, moonshot, zai, cohere, groq, together, fireworks, cerebras, openrouter, bedrock, azure, ollama, llamacpp, vllm, lmstudio, custom-<name>, mock`.

Model IDs are **examples dated 2026-11-15**; the catalog is refreshed from each provider's list-models endpoint. Never hard-code a "latest" list.

## 11. Effort levels

Rylow levels: `minimal · low · medium · high · max`. Each model's catalog entry maps these to its native parameter (e.g. OpenAI `reasoning.effort`, Anthropic thinking budget / effort, DeepSeek `reasoning_effort` low/high/max, xAI `reasoning_effort` low/medium/high/xhigh, Gemini thinking budget/level). Unsupported levels are hidden, not silently mapped, unless the provider documents a mapping.

## 12. Environment variables

`RYLOW_HOME`, `RYLOW_CONFIG`, `RYLOW_MODEL`, `RYLOW_MODE`, `RYLOW_THEME`, `RYLOW_LOG_LEVEL`, `RYLOW_OFFLINE`, `NO_COLOR`, `FORCE_COLOR`, plus provider keys: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` (also `GOOGLE_API_KEY`), `XAI_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `DASHSCOPE_API_KEY`, `MOONSHOT_API_KEY`, `ZAI_API_KEY`, `COHERE_API_KEY`, `GROQ_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `CEREBRAS_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_HOST`, `OLLAMA_API_KEY`, `GITHUB_TOKEN`, `VERCEL_TOKEN`, `BRAVE_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`.

Credential resolution order: CLI flag (never logged) → env var → OS keychain → credentials fallback file.

## 13. Milestones (names used everywhere)

`M0 Foundations & spikes` → `M1 Usable local agent` → `M2 Reliable harness & context` → `M3 Provider expansion` → `M4 Subagents, skills, MCP` → `M5 Ecosystem integrations` → `M6 Hardening & 1.0 release`. Details: [implementation/ROADMAP.md](implementation/ROADMAP.md).
