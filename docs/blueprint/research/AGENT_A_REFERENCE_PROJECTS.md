# Workstream A: Reference Project Architecture

**Scope.** This workstream covers seven reference projects: Pi, Hermes Agent, OpenCode, Claw Code, OpenAI Codex CLI, OpenHands and Cline. For each it asks what Rylow should adopt, avoid or improve.

**Method (honest account).** No dedicated "Agent A" ran on its own. The findings come from two `deep-research` workflow passes, reorganized here by workstream:
- **Pass 1** (`wf_f2d6ce47-dd2`) included the angle "Reference agent architectures (primary repos)".
- **Pass 2** (`wf_336ca140-557`) included the angle "Reference agent projects".
- Each pass fetched sources, extracted claims, and checked the top 25 claims with 3 voters each.
- The parent session also ran npm registry checks directly.

Source code was **not** inspected line by line beyond what the research agents fetched: READMEs, docs, `dist/tui.js` for pi-tui, and root `package.json` for OpenCode. No commit SHAs were recorded except where noted. Treat structural details below as dated **2026-11-15**.

**Evidence legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking · ❌ refuted.

---

## 1. Pi (github.com/earendil-works/pi)

| Aspect | Finding | Evidence |
|---|---|---|
| Language/runtime | TypeScript monorepo; coding agent requires Node.js ≥ 22.19 | ✅ / 🔎 (`engines.node >=22.19.0` on pi-tui, pi-ai, pi-coding-agent 1.5.2) |
| Packages | `@earendil-works/pi-ai` (multi-provider LLM API), `pi-agent-core` (runtime: tool calling and state), `pi-coding-agent` (CLI), `pi-tui` (differential-render TUI), plus newer `pi-durable` and `pi-telemetry`. Each is published separately at v1.5.2. | ✅ |
| Run modes | Interactive, print/JSON, RPC, TypeScript SDK | ✅ |
| TUI | pi-tui renders inline in the main screen and keeps scrollback. It diffs line ranges (first to last changed line), forces a full redraw on width change or a change above the viewport, and wraps every update in DEC 2026 synchronized output. Supports kitty keyboard, bracketed paste (pastes over 10 lines become a placeholder), and the kitty graphics protocol with a text fallback. Deps: `marked`, `marked-cjk-friendly`, `get-east-asian-width`. No native modules. | ✅ rendering/sync; 📄 the rest; 🔎 deps |
| Permissions/sandbox | **None built in.** Runs with the launching user's full permissions and leaves isolation to containers (Gondolin micro-VM extension, Docker, OpenShell). Approval gates exist only as opt-in extensions, e.g. an example `permission-gate.ts` hooking `tool_call`. | ✅ |
| Subagents/plan mode | Excluded by design; pushed to extensions, skills, prompt templates and themes, shared as npm or git packages | ✅ |
| Auth | `/login` connects a subscription or API key for built-in providers. Which subscriptions are supported is not stated. | 📄 |
| Distribution/license | npm (`--ignore-scripts`), curl and PowerShell scripts, Nix; MIT | 📄 |
| Listed in OpenAI's "Sign in with ChatGPT" open-source integrations | Yes; whether that includes plan usage is not stated | ✅ |

**Adopt.**
- Layered packages (provider API / runtime / CLI / TUI / durable state).
- Headless JSON and RPC modes from the start.
- The differential, inline, synchronized-output renderer model. Rylow may use `pi-tui` as an MIT dependency behind its own `Renderer` interface; see TECH_STACK_DECISION spike S1.
- Distributing extensions, themes and skills as packages.

**Improve.** Make permissions, risk classification, approvals and OS sandboxing first-class rather than optional extensions. Ship bounded subagents and a plan mode built in.

**Avoid.** A "minimal core, everything is an extension" stance for *safety-critical* behavior.

## 2. Hermes Agent (NousResearch/hermes-agent)

| Aspect | Finding | Evidence |
|---|---|---|
| Language | Python | ✅ |
| Loop | `AIAgent` class. `run_agent.py` is a thin facade (still ~1,581 lines); the loop body is `agent/conversation_loop.py` `run_conversation()`, with ~40 `agent/turn_*.py` modules for prep, API call, API error, overflow, truncation and recovery | ✅ |
| Provider modes | `chat_completions`, `codex_responses` (OpenAI Responses), `anthropic_messages` (via adapter), all normalized internally to OpenAI-style role/content/tool_calls dicts. An opt-in `codex_app_server` mode bypasses the loop. | ✅ |
| Fallback | Ordered `fallback_providers` on 429/5xx/401/403, refreshing credentials before failing over. On interrupt the in-flight thread is abandoned and no partial response is injected. | 📄 |
| Sessions/memory | SQLite after each turn; `/resume`; `MEMORY.md` and `USER.md`; Anthropic prompt-cache markers; callbacks feed CLI, gateway and ACP clients | 📄 |
| Concurrency/budgets | ThreadPoolExecutor concurrency, IterationBudget 500 and subagent cap 50 | ❌ refuted 0-3 |
| Compression thresholds | 50% preflight / 85% gateway, `protect_last_n=20`, lineage IDs | ❌ refuted 1-2 |
| Partner status | Listed by OpenAI as a coding agent with ChatGPT plan usage; listed by Z.ai as best-effort; listed in Kimi Code docs navigation | ✅ / 📄 / 📄 |

**Adopt.** Explicit per-phase turn handlers, especially for overflow, truncation and recovery. Never inject partial responses on interrupt.

**Improve.** The internal message format must be *richer* than OpenAI dicts so it can carry reasoning blocks, signatures and opaque provider items (see DeepSeek and xAI in workstream B).

**Avoid.** Relying on the refuted threshold numbers.

## 3. OpenCode (anomalyco/opencode)

| Aspect | Finding | Evidence |
|---|---|---|
| Runtime | Bun/TypeScript repo (bun.lock, bunfig.toml) | 📄 |
| TUI | OpenTUI. The root package.json pins `@opentui/core`, `@opentui/solid` and `@opentui/keymap` at 0.8.4. Registry downloads 2026-10-15 to 2026-11-13: `@opentui/core` ~6.0M, `opencode-ai` ~15.8M | ✅ |
| Distribution | v2 ships as scoped `@opencode/cli` (2.3.0); older unscoped `opencode-ai` (1.19.5) shipped native binaries with os/cpu fields. Also a curl installer to `$HOME/.opencode/bin`, a Homebrew tap and core formula, pacman/AUR, mise and Nix. | ✅ |
| Permissions (V2) | Rules are `{action, resource, effect}` with effect allow/ask/deny; the last match wins; no match means ask. Config key renamed `permission`→`permissions`; actions `bash`→`shell`, `task`→`subagent`. Built-in actions: read, edit, glob, grep, shell, subagent, skill, question, webfetch, websearch, external_directory, execute. MCP tools are named `<server>_<tool>`. | 📄 |
| Defaults | Allows everything; asks for `*.env`/`*.env.*`; allows `*.env.example`; **allows paths outside the worktree** unless a rule says otherwise, so there is no default file jail | 📄 |
| Agents | build, plan (denies edits except `~/.opencode/plan`), explore (read/search), title, summary. Per-agent rules are appended after global rules. A built-in `general` subagent is invoked by @-mention. | 📄 (the v1 Tab build/plan description was ❌ refuted 1-2, probably stale) |
| Shell analysis | Built-in command scanner for Bash/Zsh/POSIX sh/PowerShell. It refuses commands it cannot analyze. Saved "always" approvals never override a configured deny. | 📄 |
| License | MIT; ~227k GitHub stars (self-reported page count) | 📄 |

**Adopt.**
- Declarative allow/ask/deny rules with last-match-wins.
- Deny always beats a saved approval.
- Refuse to run shell commands the analyzer cannot parse.
- Per-agent permission overlays.
- A scoped npm package name chosen from day one. OpenCode's v1→v2 rename shows the churn a late rename causes.

**Improve.** Default-deny for writes outside the workspace, and secret files as R3 by default.

**Avoid.** Needing OpenTUI's Node ≥ 26.4 and native binaries for `npx` on Node LTS. Also avoid shipping a default that allows the whole filesystem.

## 4. Claw Code (ultraworkers/claw-code)

**No verified or extracted evidence was obtained in either research pass.** The owner's research prompt states that its README currently describes the project as an *exhibit/museum artifact* and points to other harnesses. That statement was **not independently confirmed** here (🧠).

**Recommendation.** Treat Claw Code as a **non-reference**. Take no architectural decisions from it. Before citing it anywhere, fetch the README at a pinned commit and record its license and maintenance status.

## 5. OpenAI Codex CLI (openai/codex)

| Aspect | Finding | Evidence |
|---|---|---|
| Implementation | Rust (`codex-rs`), Ratatui TUI, npm `@openai/codex` with native binaries, Apache-2.0 | 🧠 (not verified this pass) |
| Sandbox modes | `read-only`, `workspace-write` (default for trusted, version-controlled workspaces; network off unless `[sandbox_workspace_write] network_access = true`), `danger-full-access`. `--dangerously-bypass-approvals-and-sandbox` / `--yolo`. May start read-only until the directory is trusted. | ✅ |
| Linux | Since 0.115 uses **bubblewrap** (first `bwrap` on PATH, else a bundled helper needing unprivileged user namespaces). WSL1 is unsupported since 0.115. AppArmor on Ubuntu 24.04 can block user namespaces. | ✅ |
| macOS / Windows | Seatbelt on macOS; native Windows sandbox installing machine-wide sandbox accounts and network rules (`codex sandbox`). The "MXC" backend naming was refuted 1-2. | 📄 / ❌ |
| Protected paths | In writable roots, `.git` (directory or pointer file) stays read-only, and `.agents`, `.codex`, `.aws` are protected recursively | 📄 |
| Approvals | Policies `on-request`, `never` (plus `granular`). `untrusted` is retired. `approvals_reviewer` can route prompts to an `auto_review` agent. | 📄 |
| Headless | `codex exec` / `codex e` with `--json` NDJSON events; resume/fork | 📄 |
| MCP | Client config in `~/.codex/config.toml`, stdio and Streamable HTTP; OAuth only for HTTP servers. `codex mcp-server` removed in favor of an app server over stdio/WebSocket/Unix socket. | 📄 |
| Login | ChatGPT OAuth (browser), device auth, API key, token on stdin. `codex login status` exits 0 if credentials exist. | 📄 |
| TUI mode | Stays in the primary screen buffer (secondary blog source) | 📄 (B) |
| Compaction | Responses API server-side compaction produces an encrypted, opaque item | 📄 |

**Adopt.**
- Sandbox modes separate from approval policy.
- workspace-write plus network-off as the safe default.
- A trusted-directory gate.
- `.git` read-only inside the sandbox.
- A headless `exec --json` equivalent (`rylow run --json`).

**Improve.** Provide a cross-provider structured compaction instead of opaque server-side blobs.

**Avoid.** Building Rylow on reuse of Codex's OAuth client. Rylow must obtain its own client ID if it joins "Sign in with ChatGPT".

## 6. OpenHands (OpenHands/OpenHands)

| Aspect | Finding | Evidence |
|---|---|---|
| Sandbox | Docker is the default and recommended sandbox. The agent server runs inside a container. Some legacy setups use `RUNTIME`. | 📄 |
| Mounts | `SANDBOX_VOLUMES=host:container[:mode]` or `openhands serve --mount-cwd`. Read-write mounts are modifiable, so the boundary protects the host but **not** the mounted workspace. | 📄 |
| Runtime | An action execution server runs an ActionExecutor in the container. OpenHands builds an "OH runtime image" on top of the user image with hash-based tags. | 📄 |
| Ports | Random host ports; host-network mode fixes 8000/8001/8011/8012, so only one sandbox can run at a time | 📄 |
| License | MIT (main branch LICENSE) | 📄 |
| Event-stream architecture, condensers | Not covered this pass | 🧠 |

**Adopt.** Offer Docker/Podman as an *optional* strong-isolation backend for untrusted code (`sandbox.backend: "docker"` or `"podman"`).

**Avoid.** Making Docker a requirement, because it conflicts with the zero-install `npx` goal and with Windows users who don't have Docker.

## 7. Cline (cline/cline)

| Aspect | Finding | Evidence |
|---|---|---|
| Modes | Plan mode reads and searches but cannot edit files or run commands. Act mode edits and runs. Context carries across a switch. | 📄 |
| Per-mode models | "Use different models for Plan and Act" setting | 📄 |
| Packaging | SDK, IDE extension, and CLI. CLI is npm `cline` (`@nightly` tag) and resolves platform binaries via optionalDependencies. | 📄 |
| CLI flags | `--json` (NDJSON), `--yolo`, `-p/--plan`, `cline mcp`, `--acp` | 📄 |
| Auth | OAuth for `cline`, `openai-codex` (ChatGPT subscription) and `oca`, plus API keys for many providers. Cline is **not** on OpenAI's listed partner page (checked 2026-11-15). | 📄 / ✅ |
| Checkpoints | Changes tracked via checkpoints. Whether they use a shadow git repo was not confirmed. | 📄 / 🧠 |
| License | Apache-2.0 | 📄 |

**Adopt.**
- Plan mode is strictly read-only.
- Separate models per role (Rylow generalizes this to `main`, `plan`, `subagent`, `review`, `summarize`).
- An `--acp` mode.
- Checkpoint and undo.

**Avoid.** Offering subscription OAuth for any provider without documented permission. Rylow stays API-key-first.

---

## Cross-project synthesis (what Rylow takes)

| Rylow decision | Inspired by | Evidence basis |
|---|---|---|
| Layered packages + headless JSON/RPC | Pi | ✅ |
| Inline differential renderer with DEC 2026 | Pi (pi-tui) | ✅ |
| Rule-based allow/ask/deny, deny wins, unparseable shell refused | OpenCode V2 | 📄 |
| Sandbox modes separate from approval modes; network off by default; `.git` protected | Codex | ✅ / 📄 |
| Read-only plan mode; per-role models | Cline, OpenCode | 📄 |
| Per-phase turn handlers (overflow/truncation/recovery) | Hermes | ✅ |
| Optional container backend | OpenHands, Gemini CLI | 📄 / ✅ |
| Scoped npm name fixed from day one | OpenCode | ✅ |

## Refuted claims in this workstream
- OpenCode Tab build/plan mode description (1-2).
- Hermes concurrency and IterationBudget numbers (0-3).
- Hermes compression thresholds (1-2).
- Codex per-OS "MXC" Windows backend description (1-2).

## Gaps
- Claw Code (no data).
- Codex internals (Rust crates, Ratatui usage) only 🧠.
- OpenHands event stream and condensers.
- Cline checkpoint mechanism.
- Commit SHAs for all repos.
- Hermes subagent and skills features.

The M0 task "Reference re-check" in TASK_BREAKDOWN should fetch each README at a pinned commit.
