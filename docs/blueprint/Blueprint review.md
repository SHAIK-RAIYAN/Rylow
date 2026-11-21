# Blueprint Review — 2026-11-16


**Scope:** every document in this folder except research/raw/ and the PDF. Five parallel reviewers covered requirements traceability, the agent harness, providers, the TUI and packaging, and handoff/security/integrations.
**Status:** findings only. No existing blueprint file was changed. Apply the fixes with the "Blueprint revision prompt" in [RYLOW_PROMPT_V2.md](RYLOW_PROMPT_V2.md) Part B.
**Verdict:** the blueprint's direction is sound. The stack, the event-sourced core, the policy engine, tiered compaction and honest auth handling are all good decisions. It is **not yet safe to hand to an implementer** for three reasons:


1. Cross-document contradictions in tool schemas, settings keys and keybindings would force the implementer to guess.
2. The context packet layout defeats prompt caching. That breaks the "cheap" goal, and the 1M×3-4 benchmark becomes unaffordable.
3. About 20 owner-requested features are designed but have no task. A task-driven implementer will never build them.


Paths below are relative to this folder. Severity: **C** critical, **H** high, **M** medium, **L** low.


---


## 1. Owner intent that was silently changed


Each of these must either be restored or recorded as an owner-approved decision.


| # | Owner asked | Blueprint does | Fix |
|---|---|---|---|
| I1 | Model routing and model comparison are **P0** | Both are P2 / M5 (PRD P6, P10) | Make both P1. Ship routing.mode=suggest in M3. Ship /compare (same prompt to N models, side by side) in M3 |
| I2 | Docker, PostgreSQL, Redis are **P1** | P2, and M5-T07 is only a doc recipe | Make them P1. Ship MCP presets with rylow mcp add docker\|postgres\|redis, read-only by default |
| I3 | Context handled "**without losing anything**" | PRD:168 explicitly refuses this | Keep the honest wording, but close the real holes in §3 H1. The guarantee becomes "nothing is deleted, and everything is recallable verbatim" |
| I4 | Benchmark: a real long task over **3-4 × 1M windows** reaches the right answer | Only a mock replay with retention metrics; real runs have no gate | Add the longhorizon suite in §3 C3 |
| I5 | Subagents are "**very important**" | P0 label, but they land in M4 (after 4 milestones) | Move a minimal read-only explore subagent (delegate plus result contract, no worktrees) to M2 |
| I6 | Token and cost tracking are P0 | PRD says M1, but the only task is M3-T12 | Add a basic usage/cost meter to M1 |
| I7 | Semantic code search | Optional, off by default (I2 P2, M5-T11) | Keep it opt-in. Ship a local embedding path (Ollama nomic-embed-text or equivalent) in M4, and fall back to BM25 plus the repo map |
| I8 | "Codex-compatible workflows" | Codex models are seeded with reasoning:null, contextWindow:null (MODEL_CATALOG.md:198-200) | See §4 P-C1, and see §4 "Codex parity" |


## 2. Features designed but never tasked (or missing entirely)


A task-driven implementer only builds what is in TASK_BREAKDOWN.md. Add a task for each item.


**Designed, no task:**
git_commit / git_branch tools and the /git commit/branch flow (CANONICAL_SPEC §7). This is core "strong git".
Audit log writer and rylow audit (PRD S7, P0).
An untrusted-content wrapper for file and tool output, and the injection corpus gate (PRD S4, P0; TEST_STRATEGY:194).
/permissions and /permissions explain (S9, P0).
provider add/remove (M1-T03 only implements list).
Custom personas loader (.rylow/agents/*.md) and the built-in frontend, backend and security personas (MULTI_AGENT.md:120-133).
skills search and install index:<name>, and an official index repo (SKILLS.md:104-115). This is the "skills marketplace".
Background paint, OSC 11 set/restore and the remaining 6 built-in themes (DESIGN_SYSTEM_AND_THEMES.md:115-131).
@ file mentions and ! shell passthrough (COMMANDS.md:204-205).
/fork, /export, /diff, /checkpoint, /copy, editable /settings, keybinding remap, vim preset, ui.statusline and ui.notifications.
Coding intelligence: dependency/import graph (I3), architecture analysis (I12), test generation (I7), single-model /review (I10).
Long-running tasks: progress.md is off by default and has no task (LONG_SESSIONS_AND_COMPACTION.md:96).
Providers bedrock, vertex, azure and cohere are canonical IDs with no task.
Workspace-trust dialog. Without it every fresh repo is forced into plan, so the M1 demo cannot edit.
**Missing from the design entirely** (all are standard in the reference tools):
**User hooks:** PreToolUse, PostToolUse, Stop, SessionStart, UserPromptSubmit. They are shell commands, they pass through policy, and they emit events.
**Image input:** clipboard image paste (Ctrl+V), drag-drop path → attachment chip, @image.png. Gated on the model's vision capability.
**A GitHub Action / CI recipe** wrapping rylow run --json.
**Plugin/extension API.** pi has extensions. At minimum, record a decision: skills, MCP, commands and hooks for v1, a TS extension API after 1.0.
**rylow serve / SDK mode** for a future web UI or IDE extension. Decide now; don't defer (COMMANDS.md:258).
**Text-protocol tool fallback** for local models without native tool calling. Many Ollama models lack it.
**Image/screenshot output inspection.** The model needs to view an image file it generated or a screenshot from a dev server.
**Record as explicit non-goals for v1:** output styles, cron/scheduled runs, voice input, session sharing, i18n, Copilot or ChatGPT OAuth (blocked by provider policy).
## 3. Agent harness


**C1. The packet layout breaks prompt caching on almost every turn.**
agent/CONTEXT_ENGINEERING.md:152-166 puts the ledger, repo-map slice and working-set files before the recent turns. All three change every turn. The budgeter also re-selects older turns on every request (:114, :123).
Other cache busters:
  - LONG_SESSIONS_AND_COMPACTION.md:229 edits the system prompt after T1.
  - AGENT_LOOP.md:158 loads nested AGENTS.md lazily into the instructions.
  - AGENT_LOOP.md:309 puts the environment block in the system prompt.
  - TOOLS.md:91 filters the tool list per mode and role.
Three different Anthropic breakpoint plans exist (CONTEXT_ENGINEERING.md:181, ROUTING_AND_BUDGETS.md:157, PROVIDER_ADAPTERS.md:190).
**Fix.** This is the single most important change for cost.
Make the transcript append-only. Only compaction may rewrite it.
Put volatile state (ledger delta, todo, environment, changed-file notices, nested AGENTS.md, queued user messages) in a trailing reminder after the last tool result.
The repo map and files enter the transcript only as tool results.
Keep the tool list constant. Enforce mode restrictions through policy denies, not by removing tools.
Use one Anthropic breakpoint plan: last tool definition, end of system prompt, last compaction summary, and a rolling breakpoint on the last message. Offer ttl: "1h" for long or background runs.
Always send OpenAI prompt_cache_key = session id (one per subagent).
Document DeepSeek's automatic disk cache and Gemini's implicit and explicit caching.
Test: request N must be a byte prefix of request N+1, except on compaction turns. Raise the cache-read target to ≥ 85%.
**C2. Tool schemas contradict across documents.**
delegate: TOOLS.md:419-431 vs MULTI_AGENT.md:53-85.
agent_wait: timeoutMs vs timeoutSec.
recall: TOOLS.md:449 vs LONG_SESSIONS:220.
memory_write: it has no scope, and nothing can write constraints, assumptions or open questions.
todo_write vs the ledger: cancelled vs dropped, string vs array evidence, merge vs replace semantics.
**Fix:** TOOLS.md becomes the single canonical schema source. Other documents link to it. Add a CI test that extracts every schema block and checks the documents agree.


**C3. The owner's benchmark is not specified, and the defaults make it impossible.**
budget.maxTurns is 80, maxCostUsd is $2 and maxWallClockMs is 1h (ROUTING_AND_BUDGETS.md:139-145). context.maxTokens is 200k.
**Fix:** add a longhorizon suite:
**Run shape:** a live agent works on a seeded multi-feature repo, for example a 30-item feature list with hidden tests and planted constraints. It stops when cumulative unique input is ≥ 3.5× the window.
**Variants:** context.maxTokens=1M and 200k.
**Model tiers:** name the "decent model" tier, for example one Sonnet-class model, one Flash-class model and one open-weight model.
**Gates:** hidden-test pass rate ≥ target, and zero constraint violations.
**Report:** cost, cache-read share and compaction count.
**Profile:** add --profile long with raised budgets.
**Cost estimate:** publish one. 300 turns × 150k input is about 45M input tokens: roughly $90 uncached vs roughly $17 at 90% cache hits, at $2/MTok. C1 decides which number you get.
**H1. Holes in "nothing lost".**
The budgeter can drop older turns without summarizing them, which is the sliding window ADR-0005 rejects.
recall around is capped at 4k, yet LS-5 expects a byte-equal reconstruction.
T0 stubs carry no artifact:// id.
FTS indexes only the first 256 KB of each artifact.
T1 summarizes spans whose outputs T0 already stubbed.
The contentless FTS5 table needs contentless_delete=1 (SQLite ≥ 3.43) and loses snippet().
**Fix:** never exclude turns outside compaction. Put artifact ids in stubs. Let recall page through full events. Index artifacts in chunks. Run T1 on raw spans.


**H2. The writer-worktree mechanics are wrong** (MULTI_AGENT.md:237-256).
git worktree add at a shadow-repo commit fails in the user repo.
git apply --3way writes the user's index.
Ignored node_modules and .env are absent, so checks fail.
--detach contradicts the rylow/<id> branch.
**Fix:** create worktrees from the shadow repo. Merge with a temporary GIT_INDEX_FILE. Add agents.worktreeSetup: link node_modules (a junction on Windows) or run the install command.


**H3. Subagent contract gaps.**
findings, assumptions and risks are unbounded. Cap the rendered result at about 2k tokens and spill the rest to an artifact.
There are two budget keys with different bases. Reserve fan-out budget evenly.
Fan-out caps disagree: 6, 8, and maxPerTask 6.
agents.background=false contradicts async delegation. Split it into agents.asyncDelegate and agents.detached.
The behavior when the main agent finishes while subagents are still running is undefined.
Locked-path writes "queue", which stalls the loop. Return LOCKED instead.
**Additions:** add agent_send to continue a finished subagent with its context. Stagger parallel spawns so the shared prefix is cached first.


**H4. Polling process_status trips the doom-loop guard.** Add process_wait {id, untilPattern?, timeoutMs} and cursor-based output. Exempt polling tools from the guard.


**H5. Output caps have gaps.** read_file (2000 lines × 2000 chars), grep content mode, git_log, list_dir and MCP output are uncapped. Apply a global per-result token cap, head+tail, spilling to an artifact.


**H6. There is no verification baseline.** Already-failing repos loop into blocked_checks. Run checks at the session-base checkpoint, cached by tree hash. Gate only on new failures. Re-run once to detect flaky tests.


**Medium:**
Repair malformed tool-call JSON locally before bouncing it to the model. Also parse tool calls that Ollama models emit as text.
Token estimates: anchor on the last request's exact usage and estimate only the delta. Use count_tokens / countTokens near thresholds.
Compaction has a trigger but no target. Compact to about 0.45 of the window, with hysteresis.
Doom-loop detection should also catch A/B cycles and no-progress runs, not just exact repeats.
Inject queued user messages with the next tool results.
Drop partial thinking blocks after a stream drop.
Define how the ReadTracker interacts with re-injection and with merged subagent patches.
LSP tools have no schemas. Return diagnostics automatically after edits; that is the cheapest self-correction signal.
**Add tools:**


| Tool | Notes |
|---|---|
| process_wait | |
| file_outline | tree-sitter |
| find_references | tree-sitter, works without LSP |
| diagnostics | |
| http_request | localhost opt-in, for dev-server testing |
| notebook_edit | |
| view_image | |
| multi_edit | several edits to one file, atomic; edit_file may already cover this, so decide explicitly |


## 4. Providers and models


**Critical:**
**P-C1.** The flagship models are crippled in the seed. openai/gpt-5.3-codex and every Gemini seed have reasoning:null and contextWindow:null, and the fallback is a 32k window (MODEL_CATALOG.md:151-200, :274). Fill them in. Treat unknown values as unknown, not 32k.
**P-C2.** Cost math double-counts (PROVIDER_ADAPTERS.md:313). OpenAI and Gemini prompt tokens already include cached tokens; Anthropic's do not. Normalize to disjoint buckets: uncachedInput, cacheRead, cacheWrite5m, cacheWrite1h, output, plus a reasoningIncludedInOutput flag. Add per-family tests.
**P-C3.** Anthropic seed data is wrong.
  - Sonnet 5.5 cache read is $0.20, not $0.10.
  - claude-fable-5-2 at $8/$40 is unverified. The verified entry is claude-fable-5-1 at $10/$50.
  - There are no cache-write prices.
  - Re-verify with GET /v1/models before seeding.
**P-C4.** The Ollama URL is broken. The base is http://localhost:11434, but the codec posts to {base}/chat/completions, which returns 404. Split inferenceBaseUrl (/v1) from discoveryBaseUrl. Normalize OLLAMA_HOST when it has no scheme.
**High:**
**Discovery.** Add a per-provider list-models mapper (OpenAI must filter out non-chat models, and so on). Seed metadata in CI from **models.dev** (/api.json, the catalog opencode uses) or LiteLLM's price JSON, after checking their licences. Fix ROUTING_AND_BUDGETS.md:174, which says "pricing needs a Rylow release".
**Effort.** Add xhigh as a sixth Rylow level, and use one negotiation rule everywhere. Remove the invented xAI max→xhigh mapping, which the spec itself forbids.
**Mid-stream failure.** Pick one rule: keep complete tool calls (ROUTING_AND_BUDGETS.md:97), or re-issue the turn (PROVIDER_ADAPTERS.md:307).
**Tool-call IDs.** Use a reversible ID map per target:
  - Mistral: 9 alphanumeric characters.
  - Anthropic: [A-Za-z0-9_-].
  - OpenAI Responses: call_id vs item id.
**Images.** Images in tool results must be hoisted into a user message for openai-chat.
**Gemini thought signatures.** Verify at M1/M3 start, because Gemini is the main free route. Mid-session switching to Gemini depends on this.
**429 handling.** Don't retry quota-exhaustion 429s (insufficient_quota, daily RESOURCE_EXHAUSTED). Map them to PROVIDER_QUOTA.
**Medium:**
Three token estimators disagree (chars/4, chars/3.5, bytes/3.6 EMA). Keep the EMA.
Three price-staleness thresholds disagree: 45, 90 and 120 days.
Two retry knobs exist with no stated precedence.
Kimi Code should be its own provider id (kimi-code), not a profile.
The data-use acknowledgement scope is per session in one document and per project in another.
The Vertex-Claude URL shape is wrong: the model goes in the path (:streamRawPredict).
Env vars are missing for Azure, Vertex, Bedrock and Kimi Code, plus RYLOW_EFFORT, RYLOW_TEST_TTY, RYLOW_ALLOW_PAID and RYLOW_SCREEN_READER.
With Ollama, "cheapest" summarizer model is always $0, so add a capability filter (≥ 64k window, JSON-schema support).
**/login flow:**
After storing a key: refresh the catalog, open the /model picker, then ask the Gemini tier and data-use questions.
Validate OpenRouter keys with /api/v1/key, not the public /models.
Provide a "no key" path for local providers.
Require TLS before sending a key to a custom endpoint.
Drop the --api-key + CI=true exception. Use --with-key-stdin.
Never auto-load a project .env for provider keys.
**Codex parity:**
Support apply_patch as an OpenAI freeform/custom tool (custom_tool_call items), and confirm the V4A grammar.
Confirm whether codex models are Responses-only. If they are, the openai-chat fallback is invalid for them.
Support AGENTS.override.md. **To verify.**
Kimi and Z.ai also offer Responses endpoints.
**Add as OpenAI-compatible presets.** Each is one ProviderDef row. Verify every free tier before advertising it.
**Free or gateway routes:**
  - GitHub Models: free, uses a PAT with models:read, needs its own env var.
  - NVIDIA NIM.
  - Hugging Face Inference Providers.
  - Cloudflare Workers AI.
  - SambaNova, Chutes.
  - Vercel AI Gateway.
  - LiteLLM proxy.
  - Ollama Cloud.
**More vendors:** MiniMax, Zhipu China and Baidu Qianfan.
**GitHub Copilot:** only if GitHub documents third-party access. Reusing Copilot's client ID would violate auth policy #2.
## 5. Terminal UI and packaging


**Critical:**
**Streaming overflow** (TUI_ARCHITECTURE.md:88, :313). A long answer outgrows the live region and forces full redraws, which flicker. Commit closed markdown blocks to scrollback incrementally while streaming. Add this to spike S1.
**npx -y @rylow/cli then rylow does not work.** npx and bunx put nothing on PATH. On the first npx run, offer "Install globally so rylow works?", and document this plainly.
**High:**
**Background color.** Setting a theme bg has no visible effect, because ui.paintBackground=false by default.
  - Auto-enable paint when the user sets a bg.
  - Paint with SGR bg + CSI K, not padded spaces.
  - Fullscreen + paint gives a full-bleed background on every terminal, including conhost and Terminal.app. That is the honest cross-terminal answer to "change the background on any terminal".
**Resize after reflow** uses the old width to find the live region. Re-anchor on a width change.
**The theme system is thin for "lots of customization".**
  - Add importers: rylow theme import --from vscode|base16|iterm|wt|alacritty|ghostty.
  - Bundle about 20 MIT-licensed community themes with attribution: Catppuccin, Tokyo Night, Gruvbox, Nord, Dracula, Solarized, Rosé Pine.
  - Add /theme edit with swatches, hex input, live preview and "save as".
  - Add quick commands /color text #hex and /color bg #hex.
  - Hot-reload themes and settings.
  - Check contrast against the detected terminal background.
**Keybinding contradictions:**
  - The approval a key means "session" in one document and "always" in another.
  - External editor is Ctrl+X Ctrl+E vs Ctrl+G.
  - # is skill autocomplete vs memory note.
  - A global ? swallows a typed ?.
  - Shift+Tab, Esc Esc and Ctrl+D are missing from the TUI keymap.
**Paste without bracketed paste** (conhost) submits at the first newline. Add a burst heuristic and a size cap.
**The Node version guard is ineffective,** because ESM imports evaluate before the module body. Use a tiny import-free entry that checks the version, then runs await import('./main.js').
**Shiki weight.** Use @shikijs/core + @shikijs/engine-javascript + about 25 lazy grammars. Highlight incrementally, not only when the fence closes.
**Medium:**
**Doc contradictions:**
  - fps cap 30 vs 60.
  - bin path dist/rylow.js vs dist/cli.js.
  - files and optional dependencies differ between documents.
  - ui.statusline, ui.hyperlinks and ui.screenReader have different shapes in different documents.
**Startup:**
  - Paint the first frame from environment capabilities, then refine after the probe.
  - Cache probe results per terminal.
  - Use module.enableCompileCache().
  - Make the Esc timeout adaptive under SSH: about 100 ms instead of 30 ms.
**Windows:**
  - Add Git Bash as a shell.windowsShell option, because models emit bash.
  - Verify conhost probe replies in S2.
**Evidence:**
  - pi-tui facts are cited from the 0.80.2 README while 1.5.2 is adopted.
  - The "Ink renders into the alt screen" claim is unverified.
  - The OpenTUI Node ≥ 26.4 floor is suspicious: re-run npm view @opentui/core engines.
  - OpenTUI remains viable for Bun-compiled binaries.
**OSC 11:** the gate rule is circular, so add a "force" value. Re-detect light/dark with DEC 2031 or on focus-in.
**Notifications** need focus reporting (?1004h), which is never enabled. OSC 9 collides with OSC 9;4 progress in Windows Terminal and ConEmu.
**npx caching.** npx does not re-resolve daily. Document npx -y @rylow/cli@latest.
**Add these:**
bun build --compile standalone binaries on GitHub Releases, with curl and irm install scripts. This gives the fastest startup.
OSC 9;4 taskbar progress and an OSC 0/2 window title.
A statusline template.
A specified vim mode.
A verbose/compact toggle.
A queued-message UI.
Ctrl+O opens a pager for committed tool cards.
## 6. Security


**Critical:**
**Git config code execution in untrusted repos.** R0 git status/diff/log run in plan mode, and a repo's .git/config can set core.fsmonitor, core.pager, diff.external, textconv or core.sshCommand, all of which git executes.
  - Run every git call with -c core.fsmonitor=false -c core.hooksPath=<empty> -c core.pager=cat --no-ext-diff --no-textconv.
  - Set GIT_CONFIG_NOSYSTEM=1 and GIT_TERMINAL_PROMPT=0.
  - Add a SEC test for each vector.
**Git argument injection.** A model-supplied base or ref such as --output=/x makes git write a file. Use --end-of-options, reject refs starting with -, and always put paths after --.
**Redaction markers can be written back into user files.** The model reads ⟦redacted:…⟧ and writes it back. Reject writes and edits containing a redaction marker (REDACTION_MARKER_IN_WRITE).
**Windows spawning.** After CVE-2024-27980, spawn("npx") returns ENOENT and spawn("npx.cmd") returns EINVAL. This breaks MCP stdio and ProcessRunner.
  - Specify a resolver that runs .cmd and .bat through cmd.exe /d /s /c with escaping.
  - Match the env allowlist case-insensitively on win32.
  - Without this, an implementer will reach for shell:true or pass the full env.


**High:**
**R0 read tools leak secrets.** grep, read_many, git_diff, git show and cat .env reach secret files. Apply the secret-path set to every read tool and to shell arguments.
**The TOCTOU fix is not buildable as written:** Node has no "realpath via fd".
  - Linux: readlink /proc/self/fd/N.
  - Other OSes: compare fstat(fd) with stat(realpath) on dev and ino.
  - Document the hardlink limitation.
**Also check Windows path quirks:** 8.3 short names, UNC, junctions, ADS file:stream, reserved names and case-insensitivity.
**MCP poisoning and rug-pull:**
  - Hash the full tool definition: name, description, inputSchema including parameter descriptions, and annotations.
  - Apply the hash check to user-layer servers too.
  - Hide tools added after list_changed until the user approves them.
  - Strip Unicode tag characters (U+E0000–E007F) and zero-width characters from all untrusted text.
**Missing exfiltration channels:**
  - Remote markdown images and OSC 8 links in ACP output.
  - DNS lookups on unsandboxed Windows.
  - git push to allowlisted github.com.
  - The SSRF check must pin the resolved IP in undici's lookup to stop DNS rebinding, and block ::ffff:127.0.0.1, 0.0.0.0, 100.64/10` and fd00:ec2::254`.
**Shadow-git checkpoints fail under user config.** Global commit.gpgsign, global hooks and LFS filters all interfere. Pass -c commit.gpgsign=false --no-verify -c core.hooksPath= and neutralize filters.
**Untrusted project-skill descriptions** (up to 1024 characters) go into the system prefix. Wrap them as untrusted or omit them until the user trusts the skill.
**Medium:**
**Environment allowlists:** three different lists exist. The Windows list lacks ProgramFiles*, SystemDrive, PSModulePath and USERNAME.
**Redaction:** the module location and marker format differ between documents.
**MCP:**
  - The keychain account format differs between documents.
  - Falling back only to MCP protocol 2025-11-25 excludes servers on older versions; accept whatever the SDK negotiates.
  - Truncating tool names to 64 characters needs collision dedupe.
**ACP:**
  - There is no trust dialog for an untrusted cwd.
  - Default editor-terminal delegation to off, because it loses the env allowlist and redaction.
**Windows without a sandbox:**
  - Use the pwsh AST parser for classification from M1, not a hand-written tokenizer.
  - Handle Windows PowerShell 5.1 (no &&).
  - Pass commands with Rylow-generated -EncodedCommand.
  - Document WSL2 as the sandboxed option.
**Ubuntu 24.04 CI** needs the AppArmor userns sysctl for bubblewrap.
**Vercel:** "no native adapter" (ADR-0008) vs native adapter M5-T04.
## 7. Roadmap and handoff


**H. No walking skeleton.** The first real chat comes after about 20 PRs, and the first TUI after about 34.
Move spikes S3-S5 to the start of M2.
After M1-T05, add rylow run against Ollama or any openai-compatible endpoint, plus a plain readline REPL, before the TUI tasks.
**H. M1 does not deliver what the roadmap promises:**
The /login and /logout slash commands are missing.
/theme is in M2.
There is no trust dialog.
The /model picker has no model list until M3. Add GET /v1/models to M1-T03.
The M1 exit scenario uses run_check, which arrives in M2.
**H. Ordering problems:**
Settings merge (M1-T23) is last but needed by T03, T06, T15 and T18. Move it after T04.
Redaction (T14) lands after the session store (T04) already persists events. Add a redaction hook to T04.
**H. Oversized tasks for a Flash-class model:**
Split M1-T11 into 3.
Split M1-T12 per shell dialect. Its "≥80 cases" also conflicts with PERMISSIONS.md's "≥300 per dialect".
Split M1-T17 and M0-T12.
Expand the M3-M6 one-line rows into full task specs.
**H. Untestable acceptance criteria:**
M1-T17 "reviewed in PR".
M1-T04/T09 "measured" with no threshold.
M1-T21 uses "kill -9", which has no stated Windows equivalent.
**H. Toolchain drift:**
vitest.workspace.ts was removed in Vitest 4; Vitest 5.1 uses test.projects.
TS 7, Biome 2.6 and tsdown 0.23 are probably newer than the implementer model's training data.
Tell the agent to read the installed .d.ts files and changelogs instead of working from memory.
**H. Model choice.** Gemini Flash is fine for scaffolding, schemas, simple tools, docs and table-driven tests. It is **not** realistic unassisted for these tasks:
policy, classifier and path jail (M1-T06, T07, T12, T13)
agent loop (M1-T05)
renderer (M0-T12, M1-T16, T17)
budgeter and compaction (M2-T02, T04)
codecs (M3-T01, T03, T05)
orchestrator and worktrees (M4-T01, T04)
MCP OAuth (M4-T10, T11)
ACP (M5-T05)
Use a Pro, Opus or GPT-5-class model for these, or at least for writing their tests and reviewing them. **Never let the same model write a security component and its tests.**


**M. Handoff hygiene:**
The copy path build/rylow-blueprint/ does not exist.
Exclude research/raw/, the PDF and _audit/ from docs/blueprint/.
Required reading is about 55-60k tokens per session. Tier it.
There is no per-PR smoke test the owner can run on Windows.
The owner commands are bash-only.
The skills declare license: Apache-2.0 before the owner has chosen a licence.
A package-lock.json generated on Windows can omit Linux optional native packages.