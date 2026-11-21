# Rylow Prompt v2

This file has three parts:

- **Part A.** The improved master prompt. It replaces the original request. Use it if you ever regenerate the blueprint from scratch.
- **Part B.** The blueprint revision, as 17 small steps (R0–R15, with R13 split into a and b) sized for Gemini Flash. It applies [REVIEW_2026-11-16.md](REVIEW_2026-11-16.md) to this folder.
- **Part C.** The improved implementation handoff. It replaces §A and adds to §B of `handoff/GEMINI_IMPLEMENTATION_PROMPT.md`, and adds the three-session protocol for hard tasks plus an adversarial review prompt.

---

## Part A — Master prompt (improved original request)

```text
Build "Rylow": an open-source, cross-platform AI coding agent that runs in the terminal.
npm package @rylow/cli, executable `rylow`.
Install:
  - npm i -g @rylow/cli && rylow
  - npx -y @rylow/cli
  - bunx @rylow/cli
  - optional standalone binaries via curl/irm
On first npx/bunx run, offer to install globally so `rylow` is on PATH.

References to study and combine:
  - pi (github.com/earendil-works/pi): minimal fast TUI, extensibility
  - opencode: TUI polish, models.dev catalog, providers
  - openai/codex: sandboxing, apply_patch, AGENTS.md, Responses API
  - hermes-agent (NousResearch)
  - OpenHands: agent/runtime separation, event stream
  - cline: approvals, checkpoints
  - claw-code: treat as unverified
Record the commit SHA of each reference you study.

POSITIONING
Do not compete on the number of models. Compete on:
  - verified task completion
  - context quality over very long sessions
  - execution safety
  - cost efficiency (prompt caching first)
  - developer experience
Still support every provider listed below properly.

1. PROVIDERS AND MODELS (P0)
- Providers:
  - OpenAI: GPT and codex models, Responses API, Codex-compatible workflows (AGENTS.md, V4A apply_patch, freeform apply_patch tool)
  - Anthropic Claude
  - Google Gemini: AI Studio free tier, and Vertex
  - xAI Grok
  - DeepSeek
  - Mistral
  - Alibaba Qwen (DashScope)
  - Moonshot Kimi, and Kimi Code as its own provider
  - Z.ai GLM
  - OpenRouter, including :free models
  - Groq, Cerebras, Together, Fireworks
  - Azure, Bedrock
  - GitHub Models
  - Local servers: Ollama, llama.cpp, vLLM, LM Studio
  - Any OpenAI- or Anthropic-compatible custom endpoint
  - Presets for other free or gateway platforms, such as NVIDIA NIM, Hugging Face, Cloudflare Workers AI and LiteLLM. Advertise a free tier only after verifying it.
- Bring your own key: /login → paste key → validate against the provider →
  store in the OS keychain → refresh the catalog → open the /model picker. Env vars also work.
  Never auto-load project .env files. Never send keys to non-TLS custom endpoints.
- Auth rules: API keys, plus only officially permitted OAuth. Never reuse another tool's tokens or client IDs.
- Free-tier honesty: if a provider may train on free-tier prompts, the user must acknowledge it before the first request.
- Model catalog:
  - Seed context window, max output, pricing (input / cached / cache-write / output), reasoning and effort support, and tool/vision/JSON capabilities from models.dev or LiteLLM data, refreshed in CI.
  - Discover models from each provider's list-models endpoint, using a per-provider mapper.
  - Unknown metadata = "unknown", never a silent 32k.
- Model switching mid-conversation without losing context:
  - Convert message formats per provider family, including tool-call id formats and thinking signatures.
  - Replay reasoning only within the same provider.
- Effort levels: minimal, low, medium, high, xhigh, max. Show only the levels the model supports. Use one negotiation rule everywhere.
- Routing: off, suggest or auto. Default is suggest: Rylow proposes a model per task and the user approves.
- Fallback chains on 5xx and overload. Never retry quota-exhaustion 429s.
- /compare: same prompt to N models, side by side, with cost and latency.
- Token and cost tracking from M1:
  - Normalize usage into disjoint buckets (uncached input, cache read, cache write, output, reasoning).
  - Per-turn, per-session and per-subagent cost.
  - Budgets with hard stops.
- Context-window awareness. Streaming everywhere.

2. AGENT HARNESS (P0, this is the product)
- Agent loop:
  - plan → act (tool calls, parallel where independent) → observe → verify → self-correct → finish
  - Explicit stop conditions.
  - Doom-loop detection: repeats, A/B cycles, no-progress.
  - Interruption with Esc. Queued user messages are injected at the next tool boundary.
- Cache-first context layout:
  - Stable prefix: system prompt, constant tool list, project instructions. Append-only transcript.
  - Volatile state (todo, ledger delta, environment, changed files) goes in a trailing reminder message, never the prefix.
  - Only compaction may rewrite history.
  - Use Anthropic cache_control breakpoints, OpenAI prompt_cache_key, and DeepSeek/Gemini caching.
  - Target ≥85% cache-read share on long sessions, enforced by a byte-prefix contract test.
- "Lose nothing" context engineering:
  - An append-only event log is the source of truth.
  - A deterministic task ledger tracks files changed, commands, checks, decisions, constraints and open questions.
  - Tiered compaction: clear stale tool output with artifact-id stubs → schema-validated summary cross-checked against the ledger → re-attach the working set.
  - A `recall` tool pages verbatim through any past event or artifact (full-text index over full artifacts).
  - Nothing is ever deleted. Everything is recallable verbatim.
- Token efficiency:
  - global per-result output caps (head+tail, spill to an artifact)
  - repo map instead of whole files
  - lazy MCP tool exposure
  - token estimates anchored on the last exact usage
  - compaction to a target with hysteresis
- Subagents (very important):
  - delegate(tasks[]) runs independent tasks in parallel, each in an isolated context.
  - Each subagent returns a bounded structured result (summary, findings, files, evidence, risks; about 2k tokens rendered, the rest spilled to an artifact).
  - The main agent re-verifies every result.
  - agent_wait, agent_cancel and agent_send (continue a finished subagent).
  - Even budget reservation per fan-out.
  - Read-only by default. Writers get their own git worktree (created from the shadow repo, with a setup step for node_modules) and merge back through a 3-way merge the user approves.
  - Background agents with completion notifications.
  - Personas in .rylow/agents/*.md, with built-ins: explore, plan, frontend, backend, security, reviewer, tester.
  - Ship a minimal read-only explore subagent early (M2), not last.
- Verification:
  - run_check (test, lint, typecheck, build) with a baseline taken at session start.
  - Gate only on NEW failures. Re-run flaky tests once.
  - LSP diagnostics are returned automatically after edits.
- Hooks: PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart. They are shell commands, run through policy, and emit events.
- Project memory (decisions, facts), AGENTS.md / RYLOW.md, /init, and session resume and fork.

3. TOOLS (big set; every schema defined once in TOOLS.md)
- Files and search:
  - read_file, read_many, list_dir, glob, grep
  - write_file, edit_file (multi-edit), apply_patch
  - move_path, delete_path (to trash)
  - notebook_edit, view_image
- Code intelligence:
  - repo_map, file_outline and find_references (tree-sitter)
  - semantic_search (optional local embeddings; BM25 fallback)
  - lsp_* tools, diagnostics
  - dependency graph
- Execution:
  - shell (bash, PowerShell, cmd, Git Bash on Windows)
  - process_start, process_status, process_wait, process_stop
  - http_request (localhost opt-in)
- Git:
  - git_status, git_diff, git_log
  - git_branch, git_commit, git_worktree
  - checkpoint, rollback through a shadow repo that never touches user history
- Web: web_search (Brave, Tavily, Exa, SearXNG), web_fetch
- Agent: todo_write, ask_user (with options), delegate, agent_wait, agent_send, agent_cancel, skill_load, recall, memory_write
- batch: run several independent read calls concurrently.
- Integrations:
  - Native for git, filesystem and GitHub basics (gh_*).
  - Everything else through MCP presets: GitHub, Vercel, Docker, PostgreSQL, Redis (read-only by default), browser.
  - MCP over stdio and streamable HTTP, with OAuth.
  - ACP server mode (Zed and other editors). LSP client.
- Robustness:
  - Repair malformed tool-call JSON locally.
  - Text-protocol tool fallback for local models without native tool calling.

4. SECURITY (P0)
- Risk levels R0-R3 are assigned by code, never by the model.
- Modes: plan, ask, auto-edit, auto (sandbox only), yolo. Deny rules always win. Untrusted workspaces start in plan mode, with a trust dialog.
- Path jail:
  - realpath plus TOCTOU check (Linux: /proc/self/fd; other OSes: dev+ino compare)
  - Windows path quirks: 8.3 names, UNC, junctions, ADS, reserved names
  - The secret-path denylist applies to EVERY read tool and to shell arguments.
- Command classifiers for bash and PowerShell (use the pwsh AST parser), and cmd.
- On Windows, resolve .cmd/.bat shims safely (no shell:true). Match the env allowlist case-insensitively.
- Hardened git:
  - Pass -c core.fsmonitor=false, core.hooksPath=<empty>, core.pager=cat, --no-ext-diff, --no-textconv.
  - Use --end-of-options and reject refs starting with "-".
  - Shadow-repo commits use gpgsign=false and --no-verify.
- Secrets:
  - Never in prompts, events, logs or fixtures.
  - Exact-value redaction first.
  - Reject writes that contain redaction markers.
- Prompt injection:
  - Wrap all file, tool, web, MCP and skill text as untrusted.
  - Strip BiDi, zero-width and Unicode tag characters.
  - MCP rug-pull detection hashes the full tool definition.
- Exfiltration controls:
  - SSRF with pinned DNS resolution.
  - Neutralize remote images and links in output.
  - Confirm outbound git push.
- Sandbox: Seatbelt on macOS, bubblewrap on Linux. Windows is approval-gated, with WSL2 documented as the sandboxed option.
- Audit log of every R1+ action, plus `rylow audit`.

5. TERMINAL UX (P1, must feel fast and beautiful)
- Inline TUI that keeps scrollback.
  - Commit finished markdown blocks to scrollback while streaming.
  - Synchronized output, line-diff rendering.
  - Optional fullscreen mode.
- Works in:
  - Windows Terminal, conhost, PowerShell, cmd
  - macOS Terminal and iTerm2
  - kitty, WezTerm, Ghostty, Alacritty
  - VS Code terminal, tmux, SSH
- Graceful degradation from truecolor to 256, 16 and NO_COLOR, with an ASCII mode.
- Full color customization:
  - Every UI token (text, muted, accent, borders, panel backgrounds, diff, syntax, status) is themeable.
  - /theme picker with live preview. /theme edit with swatches and hex input.
  - /color text|bg|accent <hex>.
  - Setting a background auto-enables background painting. Fullscreen gives a full-bleed background on every terminal. Optional OSC 11 terminal background change, always restored on exit.
  - About 20 bundled themes. Import from VS Code, base16, iTerm, Windows Terminal, Alacritty and Ghostty.
  - Light/dark auto-detection. Hot reload.
- Markdown and incremental syntax highlighting (lazy-loaded grammars). Diffs: unified and side-by-side.
- Live tool cards: status, spinners, elapsed time, collapsible output, a pager for long output.
- Composer:
  - @file fuzzy mentions, !shell passthrough, image paste (Ctrl+V) and drag-drop
  - multiline input, $EDITOR
  - Ctrl+R history search, vim mode
  - burst-paste detection
- Keys:
  - Shift+Tab cycles modes
  - Esc interrupts; Esc Esc rewinds
  - one documented keymap; remappable
- Status line template. Completion notifications, focus-aware. OSC 8 links. OSC 52 copy. OSC 9;4 progress.
- First-run wizard: pick a provider, paste a key or pick local Ollama, pick a model, pick a theme, trust the workspace.
- Slash commands:
  - Providers and models: /platform, /model, /effort, /login, /logout, /compare
  - Modes and planning: /mode, /plan, /permissions
  - Context: /context, /compact, /recall, /memory
  - Agents and tasks: /tasks, /agents, /review, /skills, /mcp
  - Git and history: /diff, /git, /undo, /rewind, /checkpoint
  - Look and settings: /theme, /color, /settings, /alias
  - Sessions: /cost, /sessions, /resume, /new, /fork, /export, /copy
  - Utility: /init, /doctor, /bug, /help, /quit
  - Custom commands from .rylow/commands/*.md
- Headless mode:
  - `rylow run "..."`, `--json` NDJSON events, stable exit codes
  - a GitHub Action wrapper
  - `rylow serve` (decide on this by M5)
- Shell completion for bash, zsh, fish and PowerShell. `rylow doctor`. Auto-update notice.
- Performance targets, measured in CI:
  - cold start ≤300 ms to first frame (excluding npx resolution)
  - keystroke echo ≤16 ms
  - stream render ≥60 lines/s without flicker
  - Lazy-load heavy modules. Use the Node compile cache.

6. SKILLS MARKETPLACE (P1)
- Agent Skills format (SKILL.md). Only the name and description are in context; the body is loaded on demand.
- `rylow skills search|install|update|remove|trust|block` from git URLs or an official index repo.
- Lockfile with hashes. Untrusted skill text is wrapped as untrusted.

7. DIFFERENTIATORS (P1/P2)
- multi-agent collaboration and parallel multi-model code review
- automatic model selection with approval
- model benchmarking (`rylow bench`)
- automatic doc sync
- long-running tasks with progress.md and `--profile long`
- background agents
- worktree management
- personas

8. ACCEPTANCE BENCHMARK (must pass before 1.0)
- `longhorizon` suite: a live agent on a seeded multi-feature repo (about 30 features, hidden tests, planted constraints).
- The run continues until cumulative unique input is ≥3.5× the model's window, which means 3-4 full 1M-token windows, or the 200k-cap equivalent.
- Run on a named "decent model" tier: one Sonnet-class, one Flash-class and one open-weight model.
- Gates:
  - hidden-test pass rate ≥ the target
  - zero constraint violations
  - cache-read share ≥85%
- Publish the cost per run.

9. ENGINEERING
- TypeScript on Node ≥22.19. Bun best-effort.
- Monorepo, with only @rylow/cli published.
- Typed event protocol shared by the TUI, persistence, headless output, ACP and audit.
- Tests are offline (scripted mock provider, golden frames).
- CI on Windows, macOS and Linux × Node 22/24/26.
- npm trusted publishing with provenance. No telemetry unless the user opts in.
- Ship a walking skeleton early. Every milestone leaves a working, installable `rylow`.
```

---

## Part B — Blueprint revision, sequenced for Gemini Flash

### Why it is split this way

Flash is weakest at three things:
- choosing between conflicting values
- keeping about 90 files consistent at once
- noticing what it forgot

Each step below therefore:
1. Gets all of its decisions **pre-made** in R0. Flash copies values; it never chooses them.
2. Touches **1-4 files**.
3. Ends with a **grep check** that you run. A non-empty result means the step is not done.

Rules for running the steps:
- Once, before R0, run this in the blueprint folder (it is not a git repo yet): `git init; git add -A; git commit -m "baseline"`.
- Run each step in a **fresh chat**. Long chats degrade Flash.
- Paste the shared preamble first, then the step.
- Commit after each step: `git add -A; git commit -m "docs(blueprint): step R<n>"`. A bad step can then be reverted with `git revert`.

### Shared preamble (paste before every step)

```text
You are editing the Rylow design blueprint (Markdown only, no code). Folder: the one containing
CANONICAL_SPEC.md. You are applying ONE step of a review.

Hard rules:
1. Edit ONLY the files this step lists. If another file needs a change, write it under
   "Out of scope" in your final report. Do not edit it.
2. Read each listed file fully before editing it. Read the review section the step cites in
   REVIEW_2026-11-16.md.
3. Where this step or RESOLVED VALUES (step R0, now in CANONICAL_SPEC.md §14) gives a value, use it
   exactly. Never pick a different value. Never "improve" it.
4. Change only what the step asks. Do not reword, reformat or shorten unrelated text. Do not
   delete content unless the step says to replace it.
5. Never invent facts: no prices, model IDs, API fields, rate limits or URLs from memory.
   If one is needed, write `TO VERIFY` and mark it ⚡ (fast-changing) or 🧠 (background
   knowledge), using the README legend.
6. Keep the existing writing style: tables, short sentences, evidence marks.

When finished, output exactly:
- A table: File | Section | Change (one row per change)
- Out of scope: (list, or "none")
- Unresolved: (anything you could not do, and why, or "none")
Then stop. Do not continue to another step.
```

### R0 — Resolved values (do this step yourself, or paste it to Flash verbatim)

**Files:** `CANONICAL_SPEC.md` only.

Add a new section `## 14. Resolved values (2026-11-16 review)` containing the table below. Also update the existing CANONICAL_SPEC sections it contradicts: §4 (bin), §5 (`/color`, `/compare`), §7 (new tools), §9 (new keys), §11 (effort) and §12 (env vars).

```text
| Topic | Value |
|---|---|
| Tool schema source | agent/TOOLS.md is the ONLY place tool schemas are defined. Other docs link to it. |
| Effort levels | minimal · low · medium · high · xhigh · max. Unsupported levels are hidden. Negotiation: nearest supported level DOWNWARD, and the UI shows the level actually used. No Rylow-invented mappings. |
| CLI entry / bin | packages/cli/dist/cli.js (tiny, import-free version guard, then `await import('./main.js')`) |
| Render fps | ui.maxFps default 30, allowed 10–60 |
| Approval keys | y = once · s = this session · a = always (writes a rule to settings.local.json) · n = deny · e = edit/explain |
| External editor | Ctrl+G (Ctrl+X Ctrl+E is an alias) |
| `#` prefix | memory note. Skills are invoked as /<skill-name>. |
| `?` overlay | only when the composer is empty |
| Redaction | module packages/sandbox/src/redact.ts; marker ⟦redacted:<kind>⟧; writes containing the marker are rejected with REDACTION_MARKER_IN_WRITE |
| MCP keychain account | mcp:<server>:<issuer> |
| MCP rug-pull store | ~/.rylow/trust.json → mcpToolHashes; hash = sha256 of the full tool definition (name, description, inputSchema incl. param descriptions, annotations) |
| Vercel | MCP preset only. No native adapter. M5-T04 becomes "Vercel MCP preset + docs". |
| delegate | { agents: [{ id?, persona?, task, scope?: string[], dependsOn?: string[], mode?: "read"\|"write", budget?: { tokens?, usd?, turns? } }], wait?: boolean }. Max 6 per call, max 3 concurrent, depth 1. |
| agent_wait | { ids?: string[], timeoutMs?: number }. ids omitted = any |
| agent_send | { id, message }. Continues a finished subagent with its context. R0 |
| Subagent result | { status, summary, findings[], filesChanged[], evidence[] (event ids), risks[], artifact? }. Rendered result ≤ 2,000 tokens; overflow spills to artifact://. |
| Subagent budget | Reserve evenly: each agent in a fan-out gets (remaining run budget × budget.subagentShare) ÷ N. Key budget.subagentShare = 0.5. agents.defaultTokenShare is removed. |
| Async settings | agents.asyncDelegate = true (delegate may return before completion); agents.detached = false (background agents survive the TUI exiting) |
| Main finishes with agents running | finalize is blocked until agents finish or are cancelled. Headless: wait. TUI: ask. |
| Locked path | the main agent's write to a path locked by a subagent fails immediately with LOCKED |
| recall | { query, kinds?: string[], around?: eventId, cursor?: string, limit?: number (default 20) }. Returns verbatim text, paged by cursor. No 4k cap. |
| todo_write | merge by item id. Statuses: pending · in_progress · done · blocked · dropped. evidence: string[] of event ids |
| memory_write | { scope: "session"\|"project", kind: decision\|fact\|constraint\|assumption\|open_question\|preference, text, evidence?: string[] } |
| New tools | process_wait (R0), file_outline (R0), find_references (R0), diagnostics (R0), view_image (R0), notebook_edit (R1), http_request (R2; localhost requires web.allowLocalhost=true), agent_send (R0) |
| Global output cap | every tool result incl. MCP: tools.maxOutputTokens = 8,000. Head 60% + tail 40%, the full text spilled to artifact://<id> |
| Token estimate | exact usage of the last request + (bytes of appended delta ÷ 3.6, EMA-corrected). Exact count endpoints near thresholds. |
| Compaction | trigger at 0.80 × effective window, compact down to 0.45 × effective window |
| Price staleness | 90 days |
| Retries | providers.<id>.maxRetries overrides routing.maxRetries. 429 with insufficient_quota / daily RESOURCE_EXHAUSTED → PROVIDER_QUOTA, no retry. |
| Mid-stream failure | discard the partial turn (text, partial reasoning and partial tool calls) and re-issue it once. Then fall back. |
| Data-use acknowledgement | per (provider, tier, project), persisted at privacy.acknowledged.<provider>.<tier>.<projectId> |
| ui.hyperlinks / ui.screenReader | "auto" \| "on" \| "off" |
| ui.terminalBackground | "off" \| "set" \| "force" (force = set even when the probe says unsupported) |
| Setting a theme bg | auto-enables ui.paintBackground |
| Env allowlist | single list in security/SANDBOXING.md. Windows adds SystemRoot, SystemDrive, ComSpec, PATHEXT, ProgramFiles, ProgramFiles(x86), ProgramData, PSModulePath, USERNAME, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP, TMP. Matched case-insensitively on win32. |
| Profiles | --profile long: context.maxTokens = full window, budget.maxTurns = 1000, budget.maxCostUsd = 50, budget.maxWallClockMs = 8h |
| Windows shells | shell.windowsShell: "pwsh" \| "powershell" \| "cmd" \| "gitbash" (default: pwsh if installed, else powershell) |
| New env vars | RYLOW_EFFORT, RYLOW_PROFILE, RYLOW_SCREEN_READER, RYLOW_ALLOW_PAID, RYLOW_TEST_TTY, RYLOW_TUI_DEBUG, KIMI_CODE_API_KEY, GITHUB_MODELS_TOKEN, AZURE_OPENAI_API_KEY, AZURE_OPENAI_ENDPOINT, GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION, AWS_PROFILE, AWS_REGION |
| New provider ids | kimi-code, github-models (plus presets, step R6) |
| New slash commands | /color <token> <hex>, /compare, /hooks |
| Hooks | hooks.PreToolUse, hooks.PostToolUse, hooks.UserPromptSubmit, hooks.Stop, hooks.SessionStart. Each hook is a shell command that goes through policy. Events: hook.started, hook.completed |
| Owner priorities restored | routing (suggest) P1/M3 · /compare P1/M3 · Docker/Postgres/Redis MCP presets P1/M5 · minimal explore subagent P0/M2 · usage/cost meter P0/M1 |
```

**Check:** `grep -n "## 14. Resolved values" CANONICAL_SPEC.md` must print one line.

### Steps R1–R14

Paste the preamble, then the step text. Run your **check** after each step. Every check is a grep: a non-empty result means the step is not done, so ask Flash to fix those lines in the same chat.

**R1 — Tools.**
- Files: `agent/TOOLS.md`.
- Apply CANONICAL_SPEC §14: the delegate, agent_wait, agent_send, recall, todo_write and memory_write schemas; the new tools with full zod-style schemas; and the global output cap.
- From review §6, add:
  - git hardening flags to every git tool: `-c core.fsmonitor=false -c core.hooksPath=<empty> -c core.pager=cat --no-ext-diff --no-textconv --end-of-options`; refs starting with `-` are rejected; paths go after `--`.
  - the secret-path denylist applied to every read tool.
  - rejection of writes that contain the redaction marker.
- Check: `grep -n "timeoutSec\|cancelled\b" agent/TOOLS.md`

**R2 — Multi-agent.**
- Files: `agent/MULTI_AGENT.md`, `ADR/ADR-0006-multi-agent-orchestration.md`.
- Replace the inline schemas with links to TOOLS.md.
- Apply from §14: result cap, even budget, async settings, finalize rule, LOCKED, agent_send.
- Rewrite the writer-worktree section per review §3 H2:
  - worktree created from the shadow repo
  - merge using a temporary `GIT_INDEX_FILE`
  - `agents.worktreeSetup` (node_modules junction or install command)
  - branch `rylow/<agent-id>`, not `--detach`
- Add "stagger parallel spawns until the first response arrives (cache warm-up)".
- Add a minimal read-only `explore` subagent in M2.
- Check: `grep -n "defaultTokenShare\|agents.background\|timeoutSec\|--detach" agent/MULTI_AGENT.md ADR/ADR-0006*`

**R3 — Agent loop.**
- Files: `agent/AGENT_LOOP.md`.
- Per review §3:
  - move the environment block and nested AGENTS.md out of the system prompt into the trailing reminder
  - inject queued user messages with the next tool results
  - doom-loop detection: exact repeats + A/B cycles over the last 10 call hashes + no-progress (N turns with no new diff hash and no new output hash); exempt `process_wait` and `process_status` from the identical-args rule
  - hooks (from §14)
  - mid-stream failure (from §14)
- Check: `grep -n "process_status.*identical\|environment block.*system prompt" agent/AGENT_LOOP.md`

**R4 — Context (the most important step).**
- Files: `agent/CONTEXT_ENGINEERING.md`, `agent/LONG_SESSIONS_AND_COMPACTION.md`, `ADR/ADR-0005-context-and-memory.md`.
- Replace the packet layout with exactly this order:
  1. system prompt (static)
  2. tool definitions (constant across modes and personas; restrictions enforced by policy deny, never by removing tools)
  3. project instructions (root AGENTS.md / RYLOW.md)
  4. latest compaction summary
  5. append-only transcript (the repo map and files enter ONLY as tool results)
  6. trailing reminder message: ledger delta, todo, environment, changed-file notices, nested AGENTS.md, queued user input
- Add the rule: only compaction may rewrite items 4–5.
- Remove "append a line to the system prompt after T1".
- Fix the "lose nothing" holes from review §3 H1:
  - never drop turns outside compaction
  - T0 stubs include `artifact://<id>`
  - T1 summarizes raw spans, not stubbed ones
  - recall pages verbatim, with no 4k cap
  - FTS indexes full artifacts in 64 KB chunks
  - the FTS5 table uses `contentless_delete=1`
- Apply the compaction trigger/target and the token estimate from §14.
- Check: `grep -n "sliding\|256 KB\|4k tokens\|4,000 tokens" agent/CONTEXT_ENGINEERING.md agent/LONG_SESSIONS_AND_COMPACTION.md`

**R5 — Caching and budgets.**
- Files: `agent/ROUTING_AND_BUDGETS.md`, `providers/PROVIDER_ADAPTERS.md` (only its caching and usage sections).
- Use one Anthropic breakpoint plan: (1) last tool definition, (2) end of the system prompt, (3) last compaction summary, (4) rolling breakpoint on the last message. Offer `ttl: "1h"` when `--profile long` is set or background agents are running.
- Send OpenAI `prompt_cache_key` = session id (subagents use their own id).
- DeepSeek and Gemini: implicit prefix caching, same ordering rules.
- Contract test: request N is a byte prefix of request N+1, except on compaction turns. Cache-read target ≥ 85%.
- Usage normalization into disjoint buckets: `uncachedInput`, `cacheRead`, `cacheWrite5m`, `cacheWrite1h`, `output`, and the flag `reasoningIncludedInOutput`. Note per family which raw fields already include cached tokens.
- Apply `--profile long`, retries and price staleness from §14.
- Delete the sentence saying pricing needs a Rylow release.
- Check: `grep -n "rotating\|45 days\|120 days\|chars/4\|chars / 4" agent/ROUTING_AND_BUDGETS.md providers/PROVIDER_ADAPTERS.md`

**R6 — Providers.**
- Files: `providers/MODEL_CATALOG.md`, `providers/PROVIDER_MATRIX.md`, `providers/PROVIDER_NOTES.md`, `providers/AUTH_AND_CREDENTIALS.md`.
- Review §4, all items:
  - Seed fields that are unknown become `"unknown"` + `TO VERIFY`, never `null` → 32k.
  - Anthropic seeds: write `TO VERIFY via GET /v1/models` and do not keep the current prices.
  - Ollama: `inferenceBaseUrl` = `http://localhost:11434/v1`, `discoveryBaseUrl` = `http://localhost:11434`. Normalize `OLLAMA_HOST` when it has no scheme.
  - Per-provider discovery mapper table.
  - Seed metadata from models.dev / LiteLLM in CI (licences TO VERIFY).
  - Tool-call ID map table.
  - The `/login` → validate → keychain → catalog refresh → `/model` picker flow.
  - Remove the `--api-key` + `CI=true` exception; use `--with-key-stdin`.
  - Never auto-load project `.env`.
  - Kimi Code becomes its own provider id.
  - Preset rows, every one marked TO VERIFY: GitHub Models, NVIDIA NIM, Hugging Face, Cloudflare Workers AI, SambaNova, Chutes, Vercel AI Gateway, LiteLLM proxy, Ollama Cloud, MiniMax, Zhipu China, Baidu Qianfan.
  - Codex parity notes: freeform `apply_patch`, Responses-only check, `AGENTS.override.md`.
- Check: `grep -n "fable-5-2\|contextWindow: *null\|CI=true" providers/*.md`

**R7 — Verification and recovery.**
- Files: `agent/VERIFICATION_AND_RECOVERY.md`, `agent/PROJECT_MEMORY_AND_SESSIONS.md`.
- Baseline checks at the session-base checkpoint, cached by tree hash. Gate on NEW failures only. Re-run once to detect flaky tests.
- Local JSON repair before bouncing a call: trailing commas, truncated JSON, stringified arrays and numbers.
- Text-protocol tool fallback for models without native tools (opt-in, strict parser).
- Diagnostics returned automatically after edits when an LSP server is running.
- Fix `memory_write` and FTS per §14 and R4.
- Check: `grep -n "contentless_delete" agent/PROJECT_MEMORY_AND_SESSIONS.md` must print a line.

**R8 — TUI.**
- Files: `tui/TUI_ARCHITECTURE.md`, `tui/DESIGN_SYSTEM_AND_THEMES.md`, `tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md`.
- Review §5, all items:
  - commit closed markdown blocks to scrollback while streaming
  - resize re-anchor after reflow
  - paint background with SGR bg + `CSI K`
  - full-bleed background in fullscreen
  - theme importers
  - about 20 bundled themes (attribution TO VERIFY)
  - `/theme edit`
  - `/color`
  - hot reload
  - contrast checked against the detected background
  - burst-paste heuristic
  - image paste
  - adaptive Esc timeout
  - focus reporting `?1004h`
  - notifications per terminal
  - OSC 9;4 progress
  - window title
  - `Ctrl+O` pager
  - queued-message UI
  - one keymap table per §14, including Shift+Tab, Esc Esc, Ctrl+D, `@`, `!`
  - Shiki: `@shikijs/core` + JS engine + about 25 lazy grammars, incremental highlighting
- Check: `grep -n "Ctrl+X Ctrl+E\b" tui/*.md` (allowed only where it says "alias")

**R9 — Security.**
- Files: `security/THREAT_MODEL.md`, `security/PERMISSIONS_AND_APPROVALS.md`, `security/SANDBOXING.md`, `security/SECRETS_PRIVACY_AUDIT.md`.
- Review §6, all items:
  - git config execution
  - git argument injection
  - redaction write-back
  - Windows `.cmd` shim resolver (`cmd.exe /d /s /c` with escaping, never `shell:true`)
  - secret paths in every read tool and in shell arguments (`cat .env` → R3)
  - TOCTOU: `/proc/self/fd` on Linux, dev+ino compare elsewhere, hardlink note
  - Windows path quirks
  - MCP full-definition hash
  - Unicode tag and zero-width stripping
  - exfiltration: remote images, DNS, `git push`, SSRF with a pinned `lookup` and the extra blocked ranges
  - shadow-git config flags
  - pwsh AST classifier from M1
  - PowerShell 5.1
  - `-EncodedCommand`
  - WSL2 as the sandboxed option on Windows
  - Ubuntu 24.04 AppArmor sysctl
  - single env allowlist (§14)
- Give each new threat a T-id and a SEC test id.
- Check: `grep -c "core.fsmonitor" security/THREAT_MODEL.md` must be ≥ 1.

**R10 — Integrations.**
- Files: `integrations/MCP.md`, `integrations/ACP_AND_LSP.md`, `integrations/SKILLS.md`, `integrations/GITHUB_VERCEL_WEB.md`, `integrations/OPTIONAL_DEV_TOOLS.md`.
- MCP:
  - accept any protocol version the SDK negotiates
  - tools added after `list_changed` stay hidden until approved
  - dedupe names truncated to 64 characters
  - lazy tools must not change the tool list mid-session (use `mcp_search_tools` + `mcp_call`)
- ACP: a trust dialog for an untrusted `cwd`; editor-terminal delegation off by default.
- Skills: untrusted skill descriptions are wrapped or omitted; `skills search` + `install index:<name>` + an official index repo.
- Vercel: MCP preset only.
- Docker, Postgres and Redis become P1 MCP presets, read-only by default, with `rylow mcp add docker|postgres|redis`.
- Lists to add:
  - GitHub Action wrapper (`rylow run --json`).
  - Hooks section.
  - Explicit non-goals: plugin API (after 1.0), output styles, cron, voice, session sharing, i18n, Copilot/ChatGPT OAuth.
- Check: `grep -n "native adapter" integrations/GITHUB_VERCEL_WEB.md` (must not describe a native Vercel adapter)

**R11 — Requirements and quality.**
- Files: `PRODUCT_REQUIREMENTS.md`, `quality/BENCHMARKS.md`, `quality/TEST_STRATEGY.md`, `quality/PERFORMANCE_BUDGETS.md`.
- Restore owner priorities from §14.
- Rewrite the "lose nothing" line: "Nothing is deleted; every event and artifact is recallable verbatim."
- Add the `longhorizon` suite, review §3 C3:
  - a live agent on a seeded repo with about 30 features, hidden tests and planted constraints
  - stop when cumulative unique input is ≥ 3.5 × the window
  - variants: `maxTokens` = full window and 200k
  - model tiers: one Sonnet-class, one Flash-class, one open-weight
  - gates: hidden-test pass rate ≥ 80%, zero constraint violations, cache-read ≥ 85%
  - report cost
  - opt-in, paid
- Add SEC/golden test ids for every R8/R9 item.
- fps per §14.
- Scenario 13 exit codes 0–6.
- Replace `tool_call.start` with canonical event names.
- Check: `grep -n "does \*\*not\*\* promise\|tool_call.start\|≤60 fps" PRODUCT_REQUIREMENTS.md quality/*.md`

**R12 — Product docs.**
- Files: `product/COMMANDS.md`, `product/SETTINGS.md`, `product/INSTALLATION_AND_RELEASE.md`, `product/ERROR_TAXONOMY.md`.
- Apply every §14 key, command and value.
- Install: the first npx/bunx run offers a global install; document `npx -y @rylow/cli@latest`; remove "re-resolves daily"; add the import-free version-guard entry; `bin` = `dist/cli.js`; optional `bun build --compile` binaries + `curl`/`irm` scripts (post-1.0 decision).
- Add error codes: `REDACTION_MARKER_IN_WRITE`, `LOCKED`, `PROVIDER_QUOTA`, `CONFIG_THEME_INVALID`, `HOOK_FAILED`.
- Add `doctor --reset-terminal`.
- Check: `grep -n "dist/rylow.js\|re-resolves\|defaultTokenShare\|agents.background\"" product/*.md`

**R13a — Tasks M0–M2.** Files: `implementation/TASK_BREAKDOWN.md` (M0–M2 sections only), `implementation/ROADMAP.md`.

Reorder:
- Spikes S3–S5 move to the start of M2.
- M1-T23 (settings merge) moves right after M1-T04.
- M1-T04 gets a redaction hook.
- New M1-T05b: `rylow run` against Ollama / openai-compatible, plus a plain readline REPL, before any TUI task.

Split:
- M1-T11 into 3 tasks.
- M1-T12 into one task per dialect (≥ 300 cases each).
- M1-T17 into 2 tasks.
- M0-T12 into 2 tasks.

Add tasks for every item in review §2 that belongs in M0–M2:
- git_commit/git_branch
- audit log + `rylow audit`
- untrusted wrapper + injection corpus gate
- `/permissions`
- provider add/remove
- trust dialog
- `/login` `/logout` slash commands
- model list in M1-T03
- usage/cost meter
- `@` and `!`
- background paint + themes
- `/fork` `/export` `/diff` `/checkpoint` `/copy`
- import graph, architecture analysis, test generation
- minimal explore subagent
- verification baseline
- JSON repair

Every task must have **Files**, **Depends** and **Done-when**. Done-when is exact commands with expected output. Remove "reviewed in PR" and "measured" (with no threshold).

Check: `grep -n "reviewed in the PR\|P2[12] measured\|kill -9" implementation/TASK_BREAKDOWN.md`

**R13b — Tasks M3–M6.**
- Files: `implementation/TASK_BREAKDOWN.md` (M3–M6 sections only).
- Expand every one-line row into a full task spec: Files, Depends, Done-when.
- Add tasks: routing (suggest) + `/compare` in M3; text-protocol tool fallback; providers bedrock/vertex/azure/cohere/kimi-code/github-models + presets; hooks; personas; skills marketplace search/index; single-model `/review`; Docker/Postgres/Redis MCP presets; GitHub Action; `longhorizon` benchmark; `rylow serve` decision; `bun --compile` decision.
- Check: count tasks without Done-when: `grep -c "Done-when" implementation/TASK_BREAKDOWN.md` should equal the number of task headings.

**R14 — Handoff.**
- Files: `handoff/GEMINI_IMPLEMENTATION_PROMPT.md`, `handoff/ANTIGRAVITY_WORKFLOW.md`, `handoff/AGENT_RULES.md`, `implementation/REPOSITORY_STRUCTURE.md`, `implementation/DEV_WORKFLOW.md`.
- Replace §A with RYLOW_PROMPT_V2.md C1. Add C2 to §B.
- Fix the copy path; exclude `research/raw/`, the PDF and `_audit/`.
- Use `vitest.config.ts` with `test.projects` instead of `vitest.workspace.ts`.
- Add PowerShell forms of every command.
- Add the `scripts/smoke.ps1` spec, C3.
- Note that a lockfile generated on Windows must be regenerated in CI.
- Skills `license:` becomes "owner decision pending".
- Check: `grep -rn "build/rylow-blueprint\|vitest.workspace" handoff implementation`

### R15 — Final consistency sweep (fresh chat)

Paste this to Flash. Run it twice if the first pass finds anything.

```text
Run these searches across all .md files except research/raw/ and _audit/. For every hit, fix it to
match CANONICAL_SPEC.md §14, or report why it is correct as written:
  timeoutSec | defaultTokenShare | agents.background" | dist/rylow.js | build/rylow-blueprint |
  vitest.workspace | fable-5-2 | "rotating" | 45 days | 120 days | chars/4 | Ctrl+X Ctrl+E |
  [REDACTED: | @rylow/core/redact | mcp:<issuer> | approvedProjectServers | tool_call.start |
  does **not** promise | --api-key
Then check that every relative Markdown link resolves. Update GAP_ANALYSIS.md with the list of
changes from steps R0–R15 and the decisions still left to the owner.
```

### If a Flash step goes wrong

Use `git diff` to see what changed. If Flash rewrote text it was told not to touch, run `git checkout -- <file>`, then rerun the step in a new chat, adding: "Previous attempt reworded unrelated text. Make minimal edits only."

---

## Part C — Improved implementation handoff

### C1. First message (replaces `GEMINI_IMPLEMENTATION_PROMPT.md` §A)

```text
You are implementing "Rylow", a cross-platform terminal AI coding agent CLI (npm @rylow/cli,
command `rylow`), from the blueprint in docs/blueprint/ (the folder containing CANONICAL_SPEC.md).
Follow docs/blueprint/handoff/GEMINI_IMPLEMENTATION_PROMPT.md section B and AGENTS.md.

This session: Milestone M0, task M0-T01 from docs/blueprint/implementation/TASK_BREAKDOWN.md.
ONE task per PR. Stop after the task. Do not start the next one.

Before writing code:
1. Read: AGENTS.md, docs/blueprint/CANONICAL_SPEC.md, IMPLEMENTATION_STATUS.md (create it if missing),
   the task entry, its linked skill in .agents/skills/, and the subsystem docs the task names.
   (Full blueprint read happens only at milestone kick-off.)
2. Inspect the repo as it is: git status, list files, package.json, git log. Do not assume it is empty.
3. Check every dependency and API you will use against `npm view <pkg>` and the installed .d.ts.
   Your training data may be older than the pinned versions (Vitest 5, TypeScript 7, Biome 2, tsdown).
4. Reply with:
   (a) a 10-line summary
   (b) the plan: files, tests, and the task's Done-when rewritten as exact commands with expected output
   (c) any conflicts between the blueprint and the repo, or inside the blueprint
Then wait for my "go".
```

### C2. Add these to §B (standing instructions)

```text
B12. Quality guardrails
- No TODO, stub or "not implemented" code merged outside the task's stated scope.
- No it.skip, .only, @ts-ignore, `as any`, or biome-ignore without a DECISIONS.md entry.
- Never mock the unit under test. Integration tests use real temp dirs, real git and real child
  processes. Only the network and the model are mocked.
- Never edit existing tests, goldens, fixtures, coverage thresholds or the CI matrix to make a run
  pass, unless the task says so and you justify it in the PR.
- At most 3 attempts at a failing test. Then stop and write it up in KNOWN_ISSUES.md.

B13. End-to-end proof after every task
- Run: npm run build; node packages/cli/dist/cli.js --version;
  node packages/cli/dist/cli.js run --model mock/echo "hello"
  Paste the output. (A default mock/echo scenario ships in M0.)

B14. Windows is a first-class platform
- The owner develops on Windows 11. Run tests locally on Windows when possible.
- Fixtures include paths with spaces and non-ASCII characters, and CRLF files.
- Never spawn with shell:true to fix .cmd shims. Use the shim resolver.
- Every command you give the owner has a PowerShell form. Use `;` or separate lines, not `&&`,
  because Windows PowerShell 5.1 lacks it.

B15. Hard tasks: the three-session protocol (Flash only)
The hard tasks are:
  M1-T05 (loop); M1-T06, T07, T12, T13 (policy, path jail, classifier, runner);
  M0-T12, M1-T16, T17 (renderer); M2-T02, T04 (budgeter, compaction);
  M3-T01, T03, T05 (codecs); M4-T01, T04 (orchestrator, worktrees); M4-T10, T11 (MCP OAuth);
  M5-T05 (ACP).
Each hard task runs as three separate fresh chats. A fresh context is your independent reviewer.
  Session 1 (TESTS ONLY): write the failing tests from the blueprint's tables (SEC corpus, golden
    frames, codec fixtures). No implementation code. The owner commits them.
  Session 2 (IMPLEMENT): make those tests pass without editing them. Max 300 changed lines per PR.
    If the task needs more, split it and record the split in IMPLEMENTATION_STATUS.md.
  Session 3 (ADVERSARIAL REVIEW): use the review prompt in C5. Fix only the confirmed findings.
Use maximum thinking/effort for hard tasks.
Before implementing, read how a reference project solved the same problem, and cite file + commit
SHA in DECISIONS.md:
  pi: packages/ai, packages/tui
  opencode
  openai/codex: codex-rs (sandbox, apply_patch)
Copy code only if its licence is compatible (MIT/Apache-2.0), with attribution in NOTICE.
Say when a task is on this list.

B16. Git workflow
Branch: `task/<TASK-ID>-<slug>`. Commit with Conventional Commits that include the task ID.
If you cannot push or run `gh`, stop after committing locally. Print the exact push and PR
commands for the owner.
```

### C3. Owner per-PR checklist (Windows 11, PowerShell)

```powershell
git fetch
git switch task/<TASK-ID>-<slug>
npm ci
npm run lint
npm run typecheck
npm test
npm run build
./scripts/smoke.ps1      # mock chat + one tool approval + exit code check
```

Then confirm three things:
1. CI shows all 9 cells green.
2. You have read the golden-frame diffs.
3. The session report pastes real command output.

### C4. Copying the blueprint into the repo

Copy into `docs/blueprint/`, but **exclude** `research/raw/`, `learning/LEARNING_GUIDE.pdf` and `_audit/`. Together they are about 3.5 MB of journals, a PDF and pre-resolution conflicts that would mislead the implementer.

### C5. Adversarial review prompt (fresh chat, after every hard task)

```text
You are reviewing a pull request for Rylow. You did NOT write it. Assume it has bugs.
Read: AGENTS.md, docs/blueprint/CANONICAL_SPEC.md, the task entry <TASK-ID> in
docs/blueprint/implementation/TASK_BREAKDOWN.md, its subsystem docs, and the diff
(git diff main...HEAD).

Find, in this order:
1. Spec violations: names, schemas, defaults or risk levels that differ from CANONICAL_SPEC/TOOLS.md.
2. Correctness bugs: give concrete input → wrong output. Check edge cases: empty, huge, unicode,
   CRLF, Windows paths with spaces, symlinks, concurrent calls, cancellation mid-operation.
3. Security: anything that weakens the policy engine, path jail, classifier, redaction or untrusted
   wrapping. Any spawn with shell:true. Any secret reaching an event, log or prompt.
4. Tests that pass without testing anything: mocks of the unit under test, assertions on mocks,
   skipped tests, snapshot updates with no reason.
5. Done-when: run each Done-when command and paste the real output.

For each finding, give: file:line | severity | concrete failure scenario | fix.
Report ONLY findings you can demonstrate. If there are none, say "no findings". Do not edit files.
```

### C6. Why this works with a free model

- Pre-made decisions: §14 removes judgment calls.
- Tests written before code, in a separate session: Flash cannot quietly lower the bar.
- A fresh-context reviewer: catches what the author session was blind to.
- Mechanical checks (grep, test runs, smoke.ps1): replace trust in the model's own "done".
- Small diffs: ≤300 lines on hard tasks and ≤600 elsewhere keep each change inside Flash's reliable range.
