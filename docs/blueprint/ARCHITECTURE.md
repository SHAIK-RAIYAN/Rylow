# Rylow Architecture

**Purpose.** This is the system-level design. Subsystem documents expand each section, and the identifiers used here come from [CANONICAL_SPEC.md](CANONICAL_SPEC.md).
**Scope.** Process model, layers, data flow, core interfaces, state and persistence, trust boundaries, and failure handling.
**Non-goals.** A hosted service, a proprietary cloud backend, and telemetry by default.

---

## 1. Design principles (ranked)

1. **Verified completion over claimed completion.** The loop ends only when checks pass, the user decides, or a budget or block is reached. Model claims are never treated as evidence.
2. **Deterministic state beside the LLM.** Code records task state, files changed, commands, test results and checkpoints from events. Summaries never carry them alone, so compaction cannot lose them.
3. **Policy is code, not prompt.** Permissions, risk levels, path jails and budgets are enforced outside the model, and the model cannot raise its own privileges.
4. **Everything is an event.** The UI, persistence, the headless JSON output, ACP and audit all consume the same typed event stream.
5. **Providers differ, so codecs differ.** Five protocol-family codecs carry provider-specific quirks. Rylow never assumes "OpenAI-compatible" means identical.
6. **One writer by default.** Subagents are read-only unless they work in an isolated git worktree, and the main agent merges and verifies their work.
7. **Zero-cost development path.** Everything runs against the `mock` provider and local fixtures, and paid APIs are opt-in.
8. **Inline-first terminal UI.** Scrollback is kept, capabilities are detected rather than assumed, and fallbacks always exist.

## 2. Layered view

```mermaid
flowchart TB
  subgraph CLI["@rylow/cli (published)"]
    Entry[Entry & arg parser] --> Router[Command router]
    Router --> App[Interactive app]
    Router --> Headless[Headless run / NDJSON]
    Router --> ACPMode[ACP stdio mode]
  end
  subgraph TUI["@rylow/tui"]
    Renderer[Renderer adapter] --- Components[Components]
    Components --- Theme[Theme engine]
    Caps[Terminal capability probe] --> Theme
  end
  subgraph CORE["@rylow/core"]
    Session[Session controller] --> Loop[Agent loop]
    Loop --> Ctx[Context engine]
    Loop --> Exec[Tool executor]
    Exec --> Policy[Policy engine]
    Loop --> Orch[Orchestrator / subagents]
    Ctx --> Ledger[Task ledger]
    Session --> Store[Session store]
    Skills[Skills loader] --> Ctx
  end
  subgraph AI["@rylow/ai"]
    Registry[Provider registry] --> Codecs[Protocol codecs x5]
    Catalog[Model catalog] --> Registry
    Usage[Usage & cost meter]
  end
  subgraph TOOLS["@rylow/tools + @rylow/integrations"]
    FS[fs/search/edit] --- Shell[shell/process] --- Git[git/checkpoint]
    Web[web search/fetch] --- MCP[MCP client] --- LSP[LSP client]
  end
  subgraph SBX["@rylow/sandbox"]
    Jail[Path jail] --- Classifier[Command classifier] --- Runner[Process runner] --- OSSbx[OS sandbox adapters]
  end
  App --> Session
  Headless --> Session
  ACPMode --> Session
  App --> TUI
  Loop --> AI
  Exec --> TOOLS
  TOOLS --> SBX
  Store --> Disk[("events.jsonl + index.sqlite")]
```

## 3. Process model

- **A single Node process** runs the interactive session. Subagents run **in-process** as separate `AgentRunner` instances, each with its own context and budget, sharing the provider pool. Concurrency comes from async I/O, because model calls dominate the time spent.
- **Child processes** are used for shell commands, MCP stdio servers, LSP servers, and optional OS-sandbox wrappers.
- **Background agents** (M4+): `rylow run --background` detaches a headless process that writes to the same session store. The TUI attaches with `rylow resume <id>` and tails `events.jsonl`. There is no daemon by default.
- **Crash safety.** Events are appended with `fsync` on `turn.completed`, `tool.completed` and `checkpoint.created`, and are buffered otherwise. On restart, a session whose last event is not `session.ended` is offered for **resume**, and any tool call left `tool.started` with no matching completion is reported as **interrupted**. Interrupted calls are never silently re-run (see §9).

## 4. The agent loop (summary)

Full specification: [agent/AGENT_LOOP.md](agent/AGENT_LOOP.md).

```mermaid
stateDiagram-v2
  [*] --> Prepare
  Prepare --> BuildContext: load instructions, settings, ledger
  BuildContext --> CallModel: context packet within budget
  CallModel --> Streaming
  Streaming --> ToolPhase: tool calls proposed
  Streaming --> Finalize: final answer, no tool calls
  ToolPhase --> Validate: schema + policy
  Validate --> AwaitApproval: needs approval
  Validate --> Execute: auto-allowed
  Validate --> ToolError: invalid or denied
  AwaitApproval --> Execute: approved
  AwaitApproval --> ToolError: rejected (fed back to model)
  Execute --> RecordResults
  ToolError --> RecordResults
  RecordResults --> BudgetCheck
  BudgetCheck --> Compact: projected tokens over threshold
  Compact --> BuildContext
  BudgetCheck --> BuildContext: continue
  BudgetCheck --> Blocked: budget, turn, or cost cap hit
  Finalize --> Verify: edits made and checks configured
  Finalize --> Done: no edits, or verify disabled
  Verify --> BuildContext: checks failed and retry budget left (self-correct)
  Verify --> Done: checks passed
  Verify --> Blocked: retries exhausted
  Blocked --> [*]
  Done --> [*]
```

Key loop rules:
- **Stop conditions:** final answer with verification satisfied; `ask_user` pending in headless mode, which exits with code 3; budget exceeded (`max_turns`, `max_cost`, `max_tokens`, or wall clock); user cancel (Esc or Ctrl+C); or an unrecoverable error after the retry policy.
- **Cancellation:** a single `AbortController` per turn is passed down to the provider fetch, tool processes and subagents. Ctrl+C once cancels the turn and Ctrl+C twice exits. A cancelled tool records `tool.cancelled` with partial output.
- **Parallel tools:** proposed calls are partitioned. Consecutive R0 calls run concurrently (default limit 8). Any R1+ call is a barrier and runs sequentially in model order. Results are returned in the original call order.
- **Doom-loop guard:** if the same tool is called with identical arguments three times in a row, or there are five consecutive failures, inject a reflection notice. If it happens again, ask the user (interactive) or block (headless).

## 5. Provider layer (summary)

Full specification: [providers/PROVIDER_ADAPTERS.md](providers/PROVIDER_ADAPTERS.md).

```ts
// @rylow/ai — normalized surface (abridged)
type ProtocolFamily = "openai-chat" | "openai-responses" | "anthropic-messages" | "google-genai" | "bedrock-converse";

interface ProviderDef {
  id: string;                        // "deepseek"
  family: ProtocolFamily;            // "openai-chat"
  baseUrl: string;                   // overridable per user
  auth: AuthSpec;                    // api-key header name | bearer | oauth(client-id, only if officially permitted) | aws-sigv4 | none
  quirks: Quirks;                    // e.g. { replayReasoningField: "reasoning_content", stripParams: ["stop"] }
  listModels?: ListModelsSpec;       // endpoint + mapper, or null when the provider has none
  dataPolicyNote?: string;           // shown before the first send (e.g. Gemini free tier trains on data)
}

interface ModelInfo {
  ref: `${string}/${string}`;        // "google/gemini-3.8-flash"
  contextWindow: number; maxOutput: number;
  caps: { tools: boolean; parallelTools: boolean; vision: boolean; jsonSchema: boolean;
          promptCache: "none" | "implicit" | "explicit"; reasoning: EffortMapping | null; };
  pricing?: { inputPerM: number; outputPerM: number; cachedInputPerM?: number; currency: "USD"; asOf: string; source: string };
  freeTier?: { asOf: string; source: string; dataUsedForTraining: boolean; limitsNote: string };
  verifiedAt: string;                // ISO date this entry was last checked
}

interface ModelClient {
  stream(req: NormalizedRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}
// StreamEvent: text.delta | reasoning.delta | tool_call.start | tool_call.args.delta | tool_call.end
//              | usage | message.end(stopReason) | error(RylowError)
```

**Canonical message format.** Internally Rylow stores a **superset** message model, roughly content blocks à la Anthropic and MCP: `text`, `image`, `tool_call`, `tool_result`, and `reasoning { text?, opaque?, signature?, provider }`. Codecs convert to and from each wire format. Provider-opaque reasoning such as encrypted reasoning items, thinking signatures, or DeepSeek's `reasoning_content` is kept with the provider and model that produced it. The replay rules are:
- **Same provider:** replay unchanged, as the provider documents. DeepSeek *requires* this when tools are present. Anthropic accepts thinking blocks from earlier models and ignores what it cannot use.
- **Cross-provider switch:** drop the opaque reasoning. Where it helps, replace it with a short plain-text note that reasoning was omitted.
- **Compaction boundary:** reasoning blocks before a T1 compaction point are dropped. Providers such as Anthropic validate append-only thinking history, and the summary replaces that span ([providers/PROVIDER_ADAPTERS.md](providers/PROVIDER_ADAPTERS.md) §7.1).

Tool-call and result pairs are always kept intact.

## 6. Context engine (summary)

Full specification: [agent/CONTEXT_ENGINEERING.md](agent/CONTEXT_ENGINEERING.md).

Each request's context packet is assembled by a **budgeter** from ranked sources:

```
[stable prefix — cacheable]
  1. System prompt (Rylow core) + tool definitions            (fixed order for cache hits)
  2. Project instructions (AGENTS.md chain), skill index (names+descriptions only)
[semi-stable]
  3. Task ledger snapshot (objective, plan, decisions, files changed, checks, open questions)
  4. Compaction summaries (structured, oldest→newest), each with event-id provenance
  5. Repo map slice (ranked to the current task)
[volatile]
  6. Recently touched files (fresh reads, not stale copies), working set
  7. Recent turns verbatim (last K turns, tool outputs possibly pruned)
  8. Current user message
```

- **Budget.** `effective = min(model.contextWindow, settings.context.maxTokens) − reservedOutput − safetyMargin(5%)`.
- **Compaction trigger.** Compaction runs when the projected input exceeds `context.compactAt` × effective (default 0.75). It goes through tiers:
  - **T0:** clear old tool outputs and replace them with stubs `⟦elided tool output evt_… — use recall⟧`.
  - **T1:** produce a structured summary of the oldest span with the summarize-role model, validated by schema and cross-checked against the ledger.
  - **T2:** re-attach the working set.
- **Ledger.** Event projections maintain the **Task ledger** deterministically: files touched (from tool events), commands and results, check status, checkpoints. The model updates the plan and decisions only through `todo_write` and `memory_write`. The ledger is rendered into every request, so it survives any number of compactions.
- **Recall.** Raw events are never deleted by compaction. The `recall` tool runs an FTS5 search over the session's events and summaries and returns snippets with event IDs. This makes "lost" details recoverable on demand.
- **Manifest.** Each request emits `context.manifest`, which lists the included sources with token counts and reasons. `/context` displays it.

## 7. Orchestration (summary)

Full specification: [agent/MULTI_AGENT.md](agent/MULTI_AGENT.md).

```mermaid
sequenceDiagram
  participant U as User
  participant M as Main agent
  participant O as Orchestrator
  participant S1 as Subagent explore-1 (read-only)
  participant S2 as Subagent impl-1 (worktree)
  U->>M: "Add OAuth to API and UI"
  M->>O: delegate([{role:explore,...},{role:implement, files:["ui/**"], worktree:true}])
  O->>O: budget check, concurrency check (max 3), depth check (max 1)
  par
    O->>S1: isolated context: task + relevant slice
    O->>S2: isolated context + worktree ../.rylow-worktrees/x/agt_2
  end
  S1-->>O: SubagentResult {summary ≤1.5k tokens, findings with path:line}
  S2-->>O: SubagentResult {diff ref, checks run, risks}
  O-->>M: results (as tool_result of delegate)
  M->>M: verify: re-run checks on merged diff, review
  M->>U: report with evidence
```

Defaults: `agents.enabled=true`, `agents.maxConcurrent=3`, `agents.maxDepth=1`, `agents.maxPerTask=6`. Each subagent gets 20% of the remaining session token budget unless specified. Writers require `worktree:true` and a declared `files` scope. The main agent never trusts `status: "done"` without its own verification.

## 8. Security architecture (summary)

Full specification: [security/](security/).

```mermaid
flowchart LR
  Model[Model output: tool call] --> V[Schema validation]
  V --> P{Policy engine}
  P -->|deny rules| Deny[Denied: reason returned to model]
  P -->|risk R0-R3 + mode| A{Approval needed?}
  A -->|yes| Human[Approval UI: shows exact command, diff, paths]
  A -->|no| J[Path jail + command classifier]
  Human -->|approve once, session, or always-for-pattern| J
  J --> S[Process runner / OS sandbox]
  S --> R[Result: size cap, secret redaction, untrusted wrapper]
  R --> Audit[(audit.jsonl)]
  R --> Model
```

Trust boundaries:
- **Trusted:** the user, the Rylow binary, user settings, and managed policy.
- **Semi-trusted, after user approval:** project settings, project skills, and MCP server configs. They are honored only after the workspace is trusted.
- **Untrusted data, never instructions:** file contents, tool output, web pages, MCP results, issue and PR text, and skill bodies from unverified sources. These are wrapped in delimited `<untrusted source="…">` blocks, and the system prompt states that instructions inside them are data.
- **Secrets** never enter the model context. Environment variables passed to child processes are allowlisted. Known key patterns are redacted from tool output and logs, and secret files (`.env*`, `*.pem`, `id_*`, keychain files) are R3 to read.

## 9. Persistence and recovery

- **`events.jsonl`** per session is append-only and is the source of truth. Line-level corruption is handled by skipping lines that fail JSON parsing, with a warning.
- **`index.sqlite`** is derived. It holds the session list, an FTS5 index over messages, summaries and tool outputs, and memory. It can be rebuilt with `rylow sessions reindex`.
- **Checkpoints** are a *shadow git repository* in `~/.rylow/checkpoints/<project-id>.git`, using `GIT_DIR` and `GIT_WORK_TREE` against the project. One commit is made before each R1 batch and stamped with the event ID. This captures untracked files too, except ignored ones, which are tracked by explicit path when Rylow edits them. The user's repository history is never touched. `/rewind` restores files and truncates the conversation at that event in a forked session, and the original remains intact.
- **Resume semantics.** Rebuild the session state by folding events. A trailing `tool.started` with no completion becomes `tool.failed{code:"INTERRUPTED"}`, and the model is told it was interrupted and must re-check state before retrying.

## 10. Error handling (summary)

Full taxonomy: [product/ERROR_TAXONOMY.md](product/ERROR_TAXONOMY.md).

| Class | Example | Behavior |
|---|---|---|
| `PROVIDER_RETRYABLE` | 429, 5xx, network reset, overloaded | Exponential backoff with jitter (0.5 s → 30 s, max 5). Honor `retry-after`. Then fall back per `routing.fallback` if allowed. |
| `PROVIDER_AUTH` | 401/403 | No retry. Prompt `/login`. |
| `PROVIDER_REQUEST` | 400 schema or param errors | One automatic repair attempt via codec quirks (e.g. strip an unsupported param). Otherwise surface the error. |
| `CONTEXT_OVERFLOW` | provider reports too many tokens | Force compaction tier T1 and retry once. Then shrink the working set. |
| `TOOL_*` | non-zero exit, timeout, patch conflict | Returned to the model as a structured tool error so it can self-correct. Counted toward the doom-loop guard. |
| `POLICY_DENIED` | denied by rules or user | Returned to the model with the reason. Never retried with the same args. |
| `INTERNAL` | bug | Log with redaction, keep the session alive, and offer `/bug` to create a local report bundle. |

## 11. Observability

Everything is local:
- the event log
- `~/.rylow/logs` (redacted)
- `/cost`
- `/context`
- `rylow doctor`

Telemetry is **off** by default (`telemetry.enabled=false`). If it is ever added, it must be opt-in, and the payload must be printable with `rylow config get telemetry.preview`.

## 12. Cross-cutting acceptance criteria

- The whole loop runs offline with `--model mock/scripted` and fixture repos, which is how CI runs.
- Kill -9 at any point leaves no data loss beyond the in-flight streaming deltas, and `rylow resume` restores a consistent session.
- No secret from env or keychain appears in any `events.jsonl`, log, or provider request body (a canary test plants fake keys).
- The ledger lists exactly the files changed, matching `git diff --name-only` against the checkpoint base after 4 forced compactions.
- `rylow run --json` output validates against `@rylow/protocol` event schemas.

## 13. Open questions
- Should subagents eventually run in **worker threads** for CPU isolation of tree-sitter indexing? (Default: no; revisit after profiling.)
- Should the shadow-git checkpoint store live outside `~/.rylow` for very large repos (size control)? Proposed answer: `checkpoints.maxSizeMB` with pruning of the oldest checkpoints.
- Should a remote ACP or HTTP transport ever be exposed? Not before M6, and only under a separate threat model.
