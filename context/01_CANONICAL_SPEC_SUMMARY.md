# Canonical Specification Summary — Rylow

Source of truth for all identifiers across Rylow.

---

## 1. Product Identifiers

- **Product Name:** Rylow
- **Published Package:** `@rylow/cli` (only package published to npm)
- **Binary / Command:** `rylow`
- **Install Commands:**
  - `npm install -g @rylow/cli && rylow`
  - `npx -y @rylow/cli`
  - `bunx @rylow/cli`
  - `pnpm dlx @rylow/cli`
- **Never Document:** `npx install ...` or `bunx install ...` (invalid npm syntax)
- **Runtime Requirement:** Node.js ≥ 22.19.0 (`engines.node: ">=22.19.0"`). Bun ≥ 1.3 supported best-effort.
- **License:** Apache-2.0
- **Repository:** `rylow` (monorepo via npm workspaces)

---

## 2. Monorepo Packages (npm workspaces)

Only `@rylow/cli` is published; all other packages are `"private": true` and bundled by `tsdown`.

| Package | Directory | Responsibility | Allowed Dependencies |
|---|---|---|---|
| `@rylow/protocol` | `packages/protocol` | Shared types, zod schemas, event contracts, error codes, settings schemas. **No runtime deps except zod.** | zod |
| `@rylow/ai` | `packages/ai` | Provider layer: 5 protocol codecs, provider registry, model catalog, streaming, token/cost meter. | protocol |
| `@rylow/core` | `packages/core` | Agent loop, tool registry & executor, policy engine, context engine, session store, orchestrator (subagents), skills loader. | protocol, ai, sandbox |
| `@rylow/tools` | `packages/tools` | Built-in tools (fs, search, shell, git, checks, web, todo, memory). | protocol, sandbox |
| `@rylow/sandbox` | `packages/sandbox` | Path jail, command classifier (bash/pwsh/cmd), process runner, OS sandbox adapters. | protocol |
| `@rylow/integrations`| `packages/integrations` | MCP client, ACP server mode, LSP client, GitHub/Vercel/web adapters. | protocol, core |
| `@rylow/tui` | `packages/tui` | Renderer adapter, components, theme engine, terminal capability detection, keymaps. | protocol |
| `@rylow/cli` | `packages/cli` | Published entry point, args, command router, interactive TUI, headless modes. | all |
| `@rylow/testkit` | `packages/testkit` | Mock provider (scripted), fixture repos, fake clock, seeded ULID, golden helpers. | protocol, ai, core |
| `@rylow/bench` | `packages/bench` | Offline benchmark harness (long-context, edit accuracy, security, perf). | testkit, core |

**Layering Invariant:** Dependencies point strictly downward. `@rylow/protocol` imports nothing from Rylow. `@rylow/tui` consumes events via `@rylow/protocol` and never imports `@rylow/core`.

---

## 3. Filesystem Layout on User Systems

- **Rylow Home:** `~/.rylow/` (override with `RYLOW_HOME`; Windows: `%USERPROFILE%\.rylow\`)
- **User Settings:** `~/.rylow/settings.json` (JSONC with `$schema`)
- **Credentials Fallback:** `~/.rylow/credentials.json` (only when OS keychain fails; mode `0600` POSIX / restricted ACL Windows)
- **Sessions:** `~/.rylow/sessions/<project-id>/<session-id>/events.jsonl` (`project-id` = sha256(realpath(root))[0..16])
- **Session Index:** `~/.rylow/index.sqlite` (derived, rebuildable FTS5 index)
- **Audit Log:** `~/.rylow/audit/<yyyy-mm>.jsonl` (append-only, redacted)
- **Checkpoints:** `~/.rylow/checkpoints/<project-id>.git` (shadow git repo, never touches user repo)
- **Workspace Trust:** `~/.rylow/trust.json`
- **Project Settings:** `<root>/.rylow/settings.json` (committed)
- **Project Local Settings:** `<root>/.rylow/settings.local.json` (git-ignored via `.git/info/exclude`)
- **Project Memory:** `<root>/.rylow/memory/` (`decisions.md`, `facts.jsonl`)
- **Project Instructions:** `<root>/AGENTS.md` (primary), `<root>/RYLOW.md` (optional)
- **Ignore File:** `<root>/.rylowignore` (gitignore syntax)

---

## 4. Top-Level CLI Commands & Headless Exit Codes

```bash
rylow                      # interactive TUI in current directory
rylow "prompt"             # interactive TUI with initial prompt
rylow run "prompt"         # headless: run to completion (alias: rylow -p "prompt")
rylow run --json "prompt"  # headless NDJSON event stream (@rylow/protocol schemas)
rylow resume [session-id]  # resume session (picker if omitted)
rylow sessions [list|show|delete|export|reindex]
rylow auth [login|logout|status] [provider]
rylow provider [list|add|remove|test|show] [id]
rylow model [list|set|info|refresh] [model-ref]
rylow config [get|set|unset|edit|path|validate] [key] [value]
rylow theme [list|set|import|export|preview] [name]
rylow skills [list|search|install|remove|update|trust|block|validate] [source]
rylow mcp [list|add|remove|import|enable|disable|test|login|logout] [name]
rylow doctor [--reset-terminal]
rylow completion <bash|zsh|fish|powershell>
rylow audit [--session <id>] [--since <date>] [--kind <k>] [--json]
rylow uninstall [--purge] [--purge-sandbox]
rylow update
rylow acp                  # ACP agent over stdio
rylow bench [suite]        # offline benchmarks
```

**Headless Exit Codes:**
- `0`: OK / success
- `1`: Error (unrecoverable execution/runtime error)
- `2`: Usage / CLI argument syntax error
- `3`: Needs input / approval / consent (emits `tool.approval.requested`)
- `4`: Blocked (doom-loop guard or verification check failure)
- `5`: Budget exceeded (`max_cost`, `max_turns`, `max_tokens`)
- `6`: Policy denied by configured rules
- `130` / `143`: Terminated by SIGINT / SIGTERM

---

## 5. Interactive Slash Commands

- **Providers & Models:** `/platform` (alias `/provider`), `/model`, `/effort`, `/login`, `/logout`, `/compare`
- **Modes & Safety:** `/mode` (`plan · ask · auto-edit · auto · yolo`), `/plan`, `/permissions [explain <command>]`
- **Context & Memory:** `/context` (manifest & compaction inspector), `/compact [focus]`, `/recall <query>`, `/memory`
- **Tasks & Agents:** `/tasks` (ledger), `/agents` (subagents monitor), `/review`, `/skills`, `/mcp`, `/hooks`
- **Git & History:** `/diff`, `/git`, `/undo`, `/checkpoint`, `/rewind`
- **Appearance & Setup:** `/theme`, `/color <token> <hex>`, `/settings`, `/alias`
- **Sessions & Utilities:** `/cost`, `/sessions`, `/resume`, `/new`, `/fork`, `/export`, `/copy [code|message]`, `/init`, `/doctor`, `/bug`, `/help`, `/quit` (`/exit`)

---

## 6. Risk Levels & Approval Modes

### Risk Levels
- **`R0` (Read):** read_file, list_dir, glob, grep, git status/diff/log, repo_map, recall, todo_write, ask_user, delegate (spawn).
- **`R1` (Write-Reversible):** write_file, edit_file, apply_patch, move_path, git_commit, git_worktree, checkpoint, memory_write.
- **`R2` (Execute):** non-destructive shell commands, network fetch, test/build checks, MCP tool calls.
- **`R3` (Dangerous):** delete_path, writes outside workspace, git push/reset --hard/force, deploy, DB mutations, secret files read/write, unclassifiable shell commands.

### Approval Modes
- **`plan`:** R0 auto; R1 denied; R2 denied (except allowlisted read-only); R3 denied.
- **`ask`:** R0 auto; R1 ask; R2 ask; R3 ask.
- **`auto-edit` (default in trusted workspace):** R0 auto; R1 auto (shadow checkpoint taken); R2 ask unless allowlisted; R3 ask.
- **`auto`:** R0 auto; R1 auto; R2 auto **only if OS sandbox is active** (otherwise asks); R3 ask.
- **`yolo`:** R0 auto; R1 auto; R2 auto; R3 auto (still logged; requires explicit opt-in).

*Untrusted workspace defaults to `plan` mode until trusted.*

---

## 7. Canonical Built-in Tools

`read_file`, `read_many`, `list_dir`, `glob`, `grep`, `repo_map`, `semantic_search`, `write_file`, `edit_file`, `apply_patch`, `move_path`, `delete_path`, `shell`, `process_start`, `process_status`, `process_wait`, `process_stop`, `git_status`, `git_diff`, `git_log`, `git_branch`, `git_commit`, `git_worktree`, `checkpoint`, `run_check`, `web_search`, `web_fetch`, `todo_write`, `ask_user`, `delegate`, `agent_wait`, `agent_send`, `agent_cancel`, `skill_load`, `recall`, `memory_write`, `batch`, `file_outline`, `find_references`, `diagnostics`, `view_image`, `notebook_edit`, `http_request`, `lsp_*`, `mcp_*`, `gh_*`.

---

## 8. Event Types (`@rylow/protocol`)

All events share the envelope: `{ v: 1, id: "evt_<ulid>", ts: ISO-8601, session: "ses_<ulid>", agent: "main" | "agt_<ulid>", parent?: id, type, data }`.
Core event types include `session.*`, `turn.*`, `user.message`, `assistant.*`, `reasoning.*`, `tool.*`, `plan.updated`, `task.updated`, `context.*`, `checkpoint.*`, `agent.*`, `model.switched`, `provider.fallback`, `usage.recorded`, `budget.*`, `error.raised`, `memory.*`, `hook.*`.

---

## 9. Effort Levels & Negotiation

Rylow standard effort levels: `minimal · low · medium · high · xhigh · max`.
- Unsupported levels are hidden from the user.
- Negotiation rule: nearest supported level downward. The UI displays the level actually negotiated and sent to the provider.
