# Architecture & Subsystems — Rylow

Detailed breakdown of Rylow's process model, agent loop, provider abstraction, context engine, subagent orchestration, and terminal UI.

---

## 1. Process Model

- **Single Node.js Process:** Interactive session and in-process subagents (`AgentRunner` instances with isolated contexts and budgets).
- **Subprocesses:** Dedicated child processes for `shell`, background processes (`process_*`), MCP stdio servers, and LSP servers.
- **Crash Safety:** Events are fsynced at `turn.completed`, `tool.completed`, and `checkpoint.created`. On resume, incomplete tool calls are marked `INTERRUPTED` with `tool.failed` so the agent re-checks state rather than blindly repeating actions.

---

## 2. Agent Loop State Machine

1. **Prepare:** Read instructions (`AGENTS.md`), load settings, project memory, and task ledger.
2. **Build Context:** Budgeter slices prompt into cache-stable prefix, semi-stable ledger/summaries, and volatile trailing reminder.
3. **Stream:** Call provider model; stream tokens to TUI/NDJSON; collect tool proposals.
4. **Authorize & Partition:** Schema validation; policy engine assigns R0–R3; ask approval if needed. Partition calls: consecutive R0 run in parallel (up to 8); R1+ act as sequential barriers.
5. **Execute & Record:** Run tools; cap output (default 8,000 tokens / 30,000 bytes with artifact overflow); record results into `events.jsonl` and ledger.
6. **Guards:** Doom-loop guard (exact repeats, A/B cycles over last 10 call hashes, no-progress); budget limits check.
7. **Compaction Gate:** If projected tokens exceed `context.compactAt` (default 0.75 / 0.80) × effective window, execute compaction (T0 → T1 → T2).
8. **Verify & Finalize:** If files changed, execute configured checks (`run_check`). If checks fail and retries remain, self-correct; if checks pass or no edits, emit final answer.

---

## 3. Provider Abstraction (`@rylow/ai`)

Rylow supports 5 wire protocol families via native `fetch` codecs:
1. `openai-chat`: OpenAI chat completions, DeepSeek (with mandatory `reasoning_content` replay), Mistral, Qwen, Moonshot/Kimi, Z.ai, Groq, OpenRouter, Ollama, local servers.
2. `openai-responses`: OpenAI Responses API, xAI (encrypted reasoning replay).
3. `anthropic-messages`: Anthropic Claude (cache_control breakpoints, thinking blocks). API key only.
4. `google-genai`: Gemini API via Developer Studio and Vertex. Mandatory data-policy consent gate for free tier.
5. `bedrock-converse`: AWS Bedrock converse API (M5).

### Model Switching Mid-Session
- Canonical content-block format internally converts transparently between wire schemas.
- Tool-call ID mappings are maintained.
- Reasoning blocks are replayed ONLY within the same provider/family; when switching providers, opaque reasoning is dropped and replaced with a plain-text notice.
- Tool-call / result pairings are always preserved intact.

---

## 4. Context Engineering & Memory (`@rylow/core`)

### Context Packet Ordering (Strict Cache-First Layout)
```
1. [Static Prefix]     System prompt + constant tool definitions
2. [Project Context]   AGENTS.md / RYLOW.md + skill index (name + description only)
3. [Compaction]        Latest structured compaction summary (T1)
4. [Transcript]        Append-only message transcript (repo map & files enter as tool results only)
5. [Trailing Reminder] Ledger delta, active todo items, env facts, changed-files notice, queued user input
```
*Rule: Only compaction may rewrite items 3–4. The stable prefix never mutates mid-session.*

### Tiered Compaction
- **T0:** Clear stale tool outputs and substitute artifact stubs: `⟦elided tool output evt_... — use recall⟧`.
- **T1:** Generate schema-validated structured summary cross-checked against deterministic ledger. Mismatches favor the ledger.
- **T2:** Re-attach fresh reads of the current working set.

### "Lose Nothing" Principle
- Raw `events.jsonl` is NEVER pruned or deleted.
- Full-text SQLite FTS5 index indexes events and artifact content (64 KB chunks).
- The `recall` tool pages verbatim through raw history by query, event ID, or cursor.

---

## 5. Multi-Agent Orchestration

- **Role:** Orchestrator-worker with `delegate` tool. Max 6 specs per call, max 3 concurrent, max depth 1 (no recursive subagents).
- **Concurrency & Worktrees:**
  - Read-only subagents (`explore`, `review`, `security`) run in-process with isolated context slices.
  - Writer subagents (`implement`) require `worktree: true` and declared `files` scopes. Worktrees are spawned from shadow-git snapshots outside the repo. Merges are verified by the main agent via 3-way merge and user approval.
- **Budgeting:** Subagents are reserved an even share of `budget.subagentShare` (default 50% of remaining session budget).

---

## 6. Terminal UI (`@rylow/tui`)

- **Rendering Philosophy:** Inline rendering that preserves native scrollback and terminal selection. Committed markdown blocks scroll up while the live bottom region paints current streaming text and tool cards.
- **Renderer Interface:** Decoupled `Renderer` abstraction. M0 spike S1 evaluates `@earendil-works/pi-tui` vs Ink 8.
- **Themes & Colors:** Full token-based theme engine (~20 bundled themes). Synchronized updates (`CSI ?2026h/l`), truecolor downsampled gracefully to 256, 16, or NO_COLOR/ASCII.
- **OSC 11 Terminal Background:** Changing host terminal background is opt-in, probe-gated, and guaranteed to restore via `OSC 111` on exit.
