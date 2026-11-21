# Long Sessions and Compaction

**Purpose and scope.** This document describes how Rylow keeps a task coherent across long sessions, many compactions and model switches. It covers:

- the **Task Ledger**
- **tiered compaction** (T0/T1/T2)
- structured summaries and their validation
- the `recall` tool
- stale-memory handling
- mid-session model switching
- the long-context benchmark design

Context assembly is described in [CONTEXT_ENGINEERING.md](CONTEXT_ENGINEERING.md). Storage is described in [PROJECT_MEMORY_AND_SESSIONS.md](PROJECT_MEMORY_AND_SESSIONS.md).

**Honesty statement.** Compaction is lossy. Rylow does **not** guarantee that nothing is lost. It guarantees three things:

1. Deterministic facts (files changed, commands run, check results, checkpoints) are never summarized away, because they live in the ledger, which code maintains.
2. Raw events are never deleted by compaction, so details can be **recalled** on demand.
3. Retention of model-maintained knowledge (decisions, rationale, constraints) is **measured** by the benchmark in §10. Failure rates are reported, not hidden.

---

## 1. Facts and references

| # | Fact | Source (checked 2026-11-15) |
|---|---|---|
| L1 | Claude Code's compaction summarizes history. It keeps architectural decisions, unresolved bugs and implementation details, drops redundant tool outputs, and continues with the summary plus the 5 most recently accessed files. | https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents |
| L2 | Tool-result clearing is the safest, lightest form of compaction. | same |
| L3 | Compaction alone is insufficient for long-running agents. Explicit persisted state is also needed: an initializer writes a JSON feature list (each feature starts failing; agents may only flip `passes`), a progress log, and an init script. Committing to git after each feature and limiting each session to one feature were critical. JSON is used because models are less likely to wrongly modify it. | https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents |
| L4 | Cognition: compressing long histories into key details, events and decisions is hard to get right. Cognition fine-tuned smaller models for it. | https://cognition.ai/blog/dont-build-multi-agents (blog, secondary) |
| L5 | OpenAI Responses API server-side compaction (`context_management.compact_threshold`) and `/responses/compact` produce an **encrypted opaque** item that only OpenAI can use. Examples use model IDs like `gpt-5.3-codex` and threshold 200000. **Fast-changing.** | https://developers.openai.com/api/docs/guides/compaction |
| L6 | Anthropic's multi-agent system saves the plan to external memory because context beyond 200k tokens is truncated, and is built to resume from where it was when errors occurred. | https://www.anthropic.com/engineering/multi-agent-research-system |

---

## 2. The Task Ledger

The ledger is a **projection over session events** (`@rylow/core/context/ledger.ts`). It is rebuilt by folding `events.jsonl`, so it is always reproducible. It is rendered into every request (CONTEXT_ENGINEERING §4, section 6).

```ts
// @rylow/protocol/ledger.ts
export const LedgerItemStatus = z.enum(["pending", "in_progress", "done", "blocked", "dropped"]);

export const TaskLedger = z.object({
  // ── model-maintained (via todo_write / memory_write; validated, versioned) ──
  objective: z.string().max(2000),                         // set from first user message, refined by model; user edits win
  constraints: z.array(z.object({ text: z.string(), source: z.string() })),   // source = evt id or "AGENTS.md:12"
  plan: z.array(z.object({
    id: z.string(),                                        // "t1", "t2.3"
    title: z.string().max(200),
    status: LedgerItemStatus,
    acceptance: z.string().optional(),                     // "pnpm test passes; /login returns 302"
    evidence: z.array(z.string()).default([]),             // event ids proving 'done' (check runs, diffs)
  })),
  decisions: z.array(z.object({
    id: z.string(), text: z.string(), rationale: z.string(),
    source: z.array(z.string()),                           // event ids / path:line
    supersedes: z.string().optional(),
  })),
  openQuestions: z.array(z.object({ id: z.string(), text: z.string(), askedUser: z.boolean() })),
  assumptions: z.array(z.object({ text: z.string(), source: z.string().optional() })),
  blockers: z.array(z.object({ text: z.string(), since: z.string() })),

  // ── deterministic (computed by code from events; the model cannot write these) ──
  filesChanged: z.array(z.object({
    path: z.string(), ops: z.array(z.enum(["create","edit","patch","move","delete"])),
    lastEvent: z.string(), checkpoint: z.string(),         // checkpoint id before first change
    symbols: z.array(z.string()).default([]),              // from repo-map diff of before/after (best effort)
  })),
  commands: z.array(z.object({                             // last 50 retained; older summarized as counts
    cmd: z.string(), exitCode: z.number().nullable(), durationMs: z.number(),
    event: z.string(), outputDigest: z.string(),           // first/last lines + sha256
  })),
  checks: z.array(z.object({
    kind: z.enum(["test","lint","typecheck","build","format"]),
    command: z.string(), status: z.enum(["pass","fail","error","not_run"]),
    failing: z.array(z.string()).default([]),              // test ids / path:line
    event: z.string(), atFilesVersion: z.string(),         // hash of filesChanged set → staleness
  })),
  checkpoints: z.array(z.object({ id: z.string(), event: z.string(), label: z.string() })),
  subagents: z.array(z.object({ id: z.string(), role: z.string(), status: z.string(), resultEvent: z.string().optional() })),
  compactions: z.array(z.object({ id: z.string(), span: z.tuple([z.string(), z.string()]), tier: z.enum(["T0","T1"]) })),
  version: z.number().int(),
});
```

**Write rules.**

- `todo_write` replaces `plan` (full list, validated). A transition to `done` with empty `evidence` is accepted, but in `verify` phase the loop flags it and asks the model to attach evidence or run a check. This mirrors L3's "only flip passes with proof".
- `memory_write` with `scope:"session"` appends a decision, constraint, assumption or open question. With `scope:"project"` it proposes durable project memory (see PROJECT_MEMORY_AND_SESSIONS §4).
- Deterministic fields update on `tool.completed`, `checkpoint.created`, `agent.completed` and the `run_check` result. Model text cannot alter them.
- A check is **stale** when `atFilesVersion` differs from the current `filesChanged` hash. Stale checks render as `pass (stale)` and do not satisfy verification.

**Rendering.** The ledger is rendered as compact Markdown, typically 300–2,000 tokens. It is capped at `context.ledgerMaxTokens` (default 6000); over the cap, `done` plan items and old commands collapse into counts.

**Progress file (optional, L3 pattern).** When `memory.progressFile` is `true` (default `false`), the ledger is also written to `.rylow/progress.md` on each `turn.completed`. It is human-readable and survives even if `~/.rylow` is wiped. A future session in the same repo offers to import it.

---

## 3. Compaction triggers and math

Let `E` be the effective budget (CONTEXT_ENGINEERING §3), `P` the projected input for the next turn (current packet plus the expected next tool output, estimated as the median of the last 5 tool outputs), and `c = context.compactAt` (default 0.75).

| Condition | Action |
|---|---|
| `P > c·E` | Run **T0**. If still `P > c·E` after T0, run **T1**. |
| `P > 0.92·E` (hard) | T0 + T1 immediately, before sending |
| Provider `CONTEXT_OVERFLOW` | T1 (larger span) + retry once |
| `/compact [focus]` | T1 with the focus hint included in the summarizer prompt |
| `context.autoCompact=false` | Never automatic. At `P > 0.92·E` the user is asked (interactive) or the run blocks (headless). |

Compaction runs **between** turns, never while a tool is executing. In subagents, it runs against the subagent's own budget.

---

## 4. Compaction tiers

```mermaid
flowchart TD
  Start[Projected tokens over threshold] --> T0[T0: clear old tool outputs]
  T0 --> C0{Under threshold?}
  C0 -->|yes| Done[Continue turn]
  C0 -->|no| T1[T1: structured summary of oldest span]
  T1 --> V{Validate summary}
  V -->|valid| T2[T2: re-attach working set fresh]
  V -->|invalid, retry once| T1
  V -->|invalid twice| Fallback[Deterministic fallback summary from ledger + event digests]
  Fallback --> T2
  T2 --> Done
```

### T0: tool-output clearing (no model call)
- Applies to `tool_result` content older than the last `context.recentTurns` turns, with `tokens > 200`.
- Content is replaced by a stub that keeps tool name, args digest, exit/status and size:
  `⟦elided: grep "SessionStore" → 23 matches (1.8k tok). recall id=evt_01JD…⟧`.
- The full output stays in `events.jsonl` and the FTS index.
- Tool-call/result **pairs are never split.** Only the result body is replaced, so every provider codec still sees a valid call→result sequence.

### T1: structured summary (summarize-role model)
- **Span.** The oldest contiguous run of turns after the previous compaction boundary, up to the turn before the last `context.recentTurns` turns. The span always ends at a turn boundary.
- **Model.** `model.summarize` (default: the cheapest catalog model **of the same provider as `main`** with window ≥ span + 8k, else the main model — same-provider default keeps data with the provider the user already chose; see ROUTING_AND_BUDGETS §2).
- **Input.** Previous summaries, the span (with T0 stubs), the current ledger (read-only reference) and the summary schema. The prompt instructs: preserve exact identifiers (paths, symbols, error messages, versions, numbers), cite event IDs, never invent, and mark uncertainty.
- **Output.** A `CompactionSummary` (§5), produced as JSON via structured output where `caps.jsonSchema`, else JSON-in-text with repair.
- **Effect.** The span's messages are removed from the *packet*, not from storage, and replaced by the rendered summary. Raw messages remain recallable.
- **Hierarchy.** After `context.maxSummaries` (default 4) summaries accumulate, the two oldest are merged into one "epoch summary" by the same process. The merge input is two summaries, not raw events, which keeps cost bounded. Every summary keeps its `sourceEvents` ranges, so recall still reaches raw events.

### T2: working-set re-attach
- Re-reads, fresh from disk, the files in the ledger working set: the last 5 files touched by tools, per L1, plus files named in `nextActions`.
- Capped by `context.workingSetMaxTokens`. Files appear as ranges around last-edit anchors when large.

---

## 5. Structured summary schema

```ts
// @rylow/protocol/compaction.ts
const Ref = z.string().regex(/^(evt_[0-9A-Z]{26}(\.\.evt_[0-9A-Z]{26})?|[^:\s]+:\d+(-\d+)?)$/); // event id/range or path:line(-line)

export const CompactionSummary = z.object({
  id: z.string(),                          // "cmp_<ulid>"
  span: z.object({ from: z.string(), to: z.string(), turns: z.number().int(), tokensBefore: z.number().int() }),
  objective: z.string(),
  constraints: z.array(z.object({ text: z.string(), refs: z.array(Ref) })),
  completed: z.array(z.object({ text: z.string(), refs: z.array(Ref).min(1) })),
  currentState: z.string().max(3000),
  decisions: z.array(z.object({ text: z.string(), rationale: z.string(), refs: z.array(Ref).min(1) })),
  filesAndSymbols: z.array(z.object({ path: z.string(), symbols: z.array(z.string()), change: z.string() })),
  commands: z.array(z.object({ cmd: z.string(), outcome: z.string(), refs: z.array(Ref).min(1) })),
  tests: z.array(z.object({ what: z.string(), status: z.enum(["pass","fail","error","not_run"]), refs: z.array(Ref) })),
  remaining: z.array(z.string()),
  blockers: z.array(z.string()),
  assumptions: z.array(z.string()),
  userPreferencesStated: z.array(z.object({ text: z.string(), refs: z.array(Ref).min(1) })), // e.g. "use pnpm, not npm"
  errorsSeen: z.array(z.object({ message: z.string(), resolved: z.boolean(), refs: z.array(Ref) })),
  nextActions: z.array(z.string()).max(10),
  uncertain: z.array(z.string()),          // things the summarizer could not establish
  trust: z.enum(["project","untrusted"]),  // lowest trust of inputs (CONTEXT_ENGINEERING §9)
  model: z.string(), createdAt: z.string(),
});
```

---

## 6. Summary validation

Validation is code-side. A summary that fails validation is retried once with the errors attached. If it fails a second time, the **deterministic fallback** is used (§6.4).

### 6.1 Schema and reference checks
- zod parse
- Every `refs` entry must be an event ID inside the span (or a previous summary's sources), or a `path:line` that exists, or existed at the referenced event.
- Dangling references are removed and the field is flagged in `uncertain`.

### 6.2 Cross-check against the ledger (deterministic truth)

| Check | Rule |
|---|---|
| Files | Every path in `ledger.filesChanged` whose `lastEvent` falls in the span must appear in `filesAndSymbols`. Missing paths are **auto-inserted** with `change: "(auto) modified; see refs"`. Paths not in the ledger and not read in the span are removed. |
| Commands | Each `commands[].cmd` must match a `tool.completed` (shell) in the span. Exit codes are taken from events, not from the summary text. |
| Tests | `tests[].status` must equal the corresponding ledger check status at the span end. The ledger wins on mismatch. |
| Plan | `completed` items claiming a plan item done require that item to be `done` in the ledger. Otherwise the claim moves to `remaining`. |

### 6.3 Contradiction detection
- **New summary vs existing decisions.** Compare against existing `ledger.decisions` and prior summaries' decisions using normalized-token Jaccard similarity > 0.6 on subject terms, plus negation or opposite-value heuristics (e.g. "use JWT" vs "use sessions"; differing version numbers for the same package).
- **Detected conflicts** become `context.compacted` warnings and an `openQuestions` entry: *"Possible contradiction: D3 vs new summary claim; which is current?"*
- **Who resolves.** In interactive mode the model is asked to resolve the conflict with `memory_write` (`supersedes`). In headless mode, the most recent explicit user statement wins.
- **Cheap path.** Contradiction detection is heuristic and cheap. An LLM-judge pass is available via `context.verifySummaries="llm"` (default `"heuristic"`), which costs one extra summarize-role call.

### 6.4 Deterministic fallback summary
- Built without any model call from:
  - the ledger
  - user messages in the span (verbatim, truncated to 500 chars each)
  - the first and last lines of each assistant message
  - command digests
- Lower quality, but it never hallucinates. It is marked `model: "deterministic"`.

---

## 7. The `recall` tool

```ts
// tool: recall  (risk R0)
input:  { query: string; kinds?: ("user"|"assistant"|"tool"|"summary"|"decision")[]; limit?: number /*≤20*/; around?: string /*evt id*/ }
output: { hits: { event: string; turn: number; kind: string; snippet: string /*≤600 chars, highlighted*/; score: number }[];
          note?: string }
```

- **Backend.** FTS5 over `session_events_fts` (PROJECT_MEMORY_AND_SESSIONS §2.3), scoped to the current session and its ancestors (forks).
- **`around` mode.** Returns the event plus its neighbours (±3) for exact reconstruction of an elided tool output, capped at 4k tokens.
- **Prompting.** After each T1, the system prompt gains one line: *"Earlier history was compacted; use `recall` to retrieve exact details (errors, outputs, user wording) instead of guessing."*
- **Trust.** Recall results are wrapped as `untrusted` when the underlying event was untrusted.
- **User command.** `/recall <query>` exposes the same search to the user.

---

## 8. Stale memory invalidation

| Item | Staleness rule | Effect |
|---|---|---|
| Ledger checks | `atFilesVersion` ≠ current files hash | Rendered `(stale)`. Verification re-runs. |
| Summary `filesAndSymbols` | File changed after summary `createdAt` (mtime or later ledger event) | Rendered with `⚠ changed since summary`. Model told to re-read. |
| Decisions | `supersedes` chain | Only the head of each chain is rendered |
| Project facts (`facts.jsonl`) | Each fact has `anchors` (path + content hash of anchored lines). Hash mismatch → `stale` | Stale facts are rendered with a warning or dropped from the packet (`memory.staleFacts="warn"\|"drop"`, default `warn`) |
| Repo-map slice | Rebuilt per turn from the incremental index | n/a |

---

## 9. Model switching mid-session

Triggered by `/model`, `routing` fallback (`provider.fallback`) or a role change. The session's canonical message store (ARCHITECTURE §5) is provider-neutral, so the next request is re-encoded by the new codec.

1. **Reasoning blocks.** Provider-opaque reasoning (encrypted items, signatures, `reasoning_content`) is replayed only to the same provider family + model. For a different model it is dropped and replaced with a one-line note. DeepSeek's mandatory replay rule (F6 in CONTEXT_ENGINEERING) applies only to DeepSeek-produced turns. When switching *to* DeepSeek with prior turns from other models, those turns carry no `reasoning_content`. Behaviour of the DeepSeek API in that mixed case is **[UNVERIFIED]**. Mitigation: if a 400 occurs, retry after a forced T1 compaction, so prior assistant turns are inside a summary, not raw turns.
2. **Tool-call ID formats.** IDs are re-mapped per codec (some providers require specific ID shapes). The canonical store keeps Rylow IDs and maps them at encode time.
3. **Window shrink.** If the new model's `effective` is smaller than the current packet, compaction runs *before* the first request to the new model. The user sees `model.switched` with "compacted N turns to fit 128k".
4. **Capability loss.** Without `caps.tools`, the session enters chat-only mode with a banner. Without `caps.vision`, images are replaced with `⟦image omitted: model lacks vision⟧`.
5. **Provider-native compaction state** (OpenAI opaque items) is discarded on switch. Rylow's own summaries are always present, so nothing structural depends on it (§11).

---

## 10. Behaviour over 3–4+ compaction cycles

Design properties that bound degradation across cycles:

- **No summary-of-summary drift for deterministic facts.** These are re-derived from events every time.
- **Bounded hierarchy.** At most `context.maxSummaries` summaries plus epoch merges. Each merge preserves `refs`, so the provenance chain to raw events is never broken.
- **Pinned user statements.** `userPreferencesStated` and `constraints` are carried forward verbatim (with refs) and are never re-paraphrased by later merges. The merge prompt instructs copying them exactly, and code verifies string equality.
- **Decision IDs are stable** across merges (D1…Dn), so later turns can reference them.

### Long-context benchmark (summary)

Full design: [quality/BENCHMARKS.md](../quality/BENCHMARKS.md). Suite name: `rylow bench long-context`.

- **Corpus.** A synthetic but realistic repo (~2,000 files) plus a scripted 120-turn task conversation, generated deterministically from a seed, totalling 300k–1M tokens of raw material.
- **Planted facts.** 60 facts across 6 categories:
  - user constraints ("never use lodash")
  - decisions with rationale
  - exact error strings
  - numeric config values
  - file/symbol locations
  - superseded decisions (contradiction traps)
- **Cycles.** Run with `context.maxTokens` forced low enough to cause **≥ 4 T1 compactions**. A 1M-window model is tested only where the provider documents that window; smaller-window models are tested separately.
- **Probes.** After each cycle, 20 probe questions are answered by the agent (with `recall` allowed and, as an ablation, disallowed).

| Metric | Definition | M2 target (mock + local model) | Reported, not gated, for hosted models |
|---|---|---|---|
| Planted-fact recall (with recall tool) | correct / probed | ≥ 90% after cycle 4 | yes |
| Planted-fact recall (no recall tool) | ablation | reported | yes |
| Deterministic-field accuracy | ledger `filesChanged` vs `git diff --name-only` | **100%** | yes |
| Constraint retention | verbatim constraint present in packet | 100% | yes |
| Citation accuracy | summary refs that resolve and support the claim (sampled judge + exact-match checks) | ≥ 95% | yes |
| Contradiction handling | superseded decision not presented as current | ≥ 90% | yes |
| Task success | final hidden-test pass on the seeded task | baseline vs no-compaction run, regression ≤ 10 pts | yes |
| Overhead | summarizer tokens / total tokens; wall time | ≤ 15% tokens | yes |

The mock provider uses a **scripted summarizer** that injects controlled losses, which tests the *validators*. Real model quality is measured only in user-triggered runs (`--allow-paid` or local Ollama) with the cost warning shown first.

---

## 11. Provider-native compaction (optional optimization)

The OpenAI Responses server-side compaction (L5) may be enabled with `context.providerCompaction=true` (default `false`) **for OpenAI models only**, as a *transport optimization*:

- Rylow still produces its own `CompactionSummary` and ledger at the same boundaries. The opaque item is sent *in addition* while the session stays on the same model.
- On model switch, export, fork-to-other-provider or ZDR concerns, the opaque item is discarded (§9.5).
- Requires `store=false` for ZDR-friendliness per L5.
- Rationale: opaque state cannot be validated, cited or recalled, so it can never be Rylow's only memory.

---

## 12. Failure modes and security

| Failure | Mitigation |
|---|---|
| Summarizer hallucinates a decision | Required refs. Ref validation. Contradiction check. Fallback summary. |
| Summarizer drops a constraint | Constraints are pinned in the ledger and carried verbatim. Benchmark measures retention. |
| Injection laundering via summary | Summary trust = lowest input trust. Policy is independent of model output. |
| Summarize model is a different provider (data flow) | Summaries go to `model.summarize`, which must be in `routing.allowedProviders`. The first use of a new provider for summarization is shown in `/context`. |
| Compaction cost spiral (each compaction triggers another) | Max 2 T1 runs per turn. Then degrade the working set and recent turns, and warn. |
| Crash mid-compaction | `context.compacted` is written only after validation. A partial run is discarded and resumed sessions recompute. |

## 13. Dependencies and licensing
No new runtime dependencies. Uses zod (MIT) and `node:sqlite` FTS5.

## 14. Acceptance criteria and tests

| ID | Test | Pass |
|---|---|---|
| LS-1 | Fold `events.jsonl` twice → identical ledger (property test, 1k random event streams) | Deep-equal |
| LS-2 | T0 never splits call/result pairs (codec round-trip for all 5 families after T0) | Valid requests |
| LS-3 | Summary validator auto-inserts a missing changed file | Inserted, flagged |
| LS-4 | Contradiction trap fixture (decision superseded twice) | Only head rendered; conflict surfaced |
| LS-5 | `recall around` reconstructs an elided tool output exactly | Byte-equal |
| LS-6 | Model switch DeepSeek↔OpenAI↔Anthropic mid-tool-loop (mock codecs) | No orphaned tool calls; reasoning dropped with note |
| LS-7 | Long-context bench, 4 cycles, mock scripted summarizer | Targets in §10 table |
| LS-8 | Kill -9 during T1 | Resume produces consistent session; no half summary |

## 15. Open questions
1. Is heuristic contradiction detection good enough, or does `"llm"` verification need to be the default for models ≥ 200k windows? Decide from M2 benchmark data.
2. What `context.compactAt` default is optimal per window size? 0.75 is a starting point. Benchmark 0.6/0.75/0.85.
3. Should `memory.progressFile` default to `true` for `rylow run --background` tasks?
4. How does DeepSeek behave when replaying mixed-provider history (§9.1)? Verify at M3 with a paid test (owner-authorized only).
