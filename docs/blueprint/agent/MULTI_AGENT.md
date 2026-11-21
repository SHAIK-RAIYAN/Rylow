# Multi-Agent Orchestration

**Purpose and scope.** This document specifies Rylow's orchestrator: the `delegate` tool, subagent specifications and results, built-in and user-defined personas, task DAG execution, limits, isolated context construction, git-worktree isolation for writers, conflict prevention, cancellation, verification, parallel multi-model review, and background agents. Identifiers come from [CANONICAL_SPEC.md](../CANONICAL_SPEC.md). The summary is in [ARCHITECTURE.md §7](../ARCHITECTURE.md).

**Position.** Subagents are a **tool for context isolation and genuinely parallel read-only work**, not a default architecture. Rylow is a **single-writer** system by default.

---

## 1. Facts and evidence

| # | Fact | Source (checked 2026-11-15) |
|---|---|---|
| M1 | Multi-agent systems used about **15× more tokens** than chat, and token usage explained about 80% of performance variance on BrowseComp. | https://www.anthropic.com/engineering/multi-agent-research-system |
| M2 | Multi-agent orchestration suits coding less well than research. Coding has fewer truly parallelizable subtasks, and domains needing shared context fit poorly. | same |
| M3 | Orchestrator-worker setup (Opus 4 lead + Sonnet 4 workers) beat a single Opus 4 agent by 90.2% on Anthropic's internal *research* eval. | same |
| M4 | Subagents explore in isolated contexts (tens of thousands of tokens) and return condensed summaries, often 1,000–2,000 tokens. They store work externally and pass lightweight references. | https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents ; multi-agent-research-system |
| M5 | Default to a single-threaded linear agent. Parallel subagents given only the original task make conflicting implicit decisions (the Flappy Bird example). | https://cognition.ai/blog/dont-build-multi-agents (blog) |
| M6 | In practice, multi-agent coding works best when **only one agent writes**. Read-only subagents behave like tool calls. A separate reviewer with **no shared prior context** works well (context rot). Map-reduce-and-manage is the practical shape. | https://cognition.com/blog/multi-agents-working (blog, self-reported numbers) |
| M7 | Tool-description quality and parallel tool calling had large measured effects (−40% completion time; up to −90% research time). Synchronous subagent execution is a bottleneck. | multi-agent-research-system |

**Design consequences.**
- Hard budgets are required (M1).
- Default to read-only roles (M2, M5, M6).
- Output contracts are capped near 1.5k tokens (M4).
- Writers must be isolated in worktrees, and the main agent merges and verifies (M6).
- Reviewers get fresh context (M6).
- Independent subagents run asynchronously (M7).

---

## 2. When to spawn, and when not to

The orchestrator **rejects** a `delegate` call, returning a `POLICY_DENIED` reason so the model can proceed itself, when any of these hold:

- The task is estimated at fewer than 3 tool calls (heuristic: a single file or symbol lookup).
- `agents.enabled=false`, or the depth, concurrency or budget limits in §5 are hit.
- Two writer subagents would have overlapping `files` scopes (§8).
- A writer is requested without a git repo (worktrees are impossible) and `agents.allowWritersWithoutWorktree=false` (default).

The system prompt teaches the model to delegate in these cases:
- (a) broad codebase exploration whose details the main context does not need;
- (b) independent investigations that can run in parallel, such as "how is auth done in service A, B, C";
- (c) review or verification with fresh context;
- (d) long-running test or benchmark runs;
- (e) explicitly separable implementation in different file scopes, only when the user's request is large.

---

## 3. The `delegate` tool

```ts
// tool: delegate (risk R0 to spawn; the subagent's own tool calls go through policy as usual)
export const SubagentSpec = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,32}$/).optional(),     // local handle; orchestrator assigns agt_<ulid>
  role: z.string(),                                          // built-in persona or user persona name
  task: z.string().min(20).max(4000),                        // self-contained instructions
  inputs: z.object({
    files: z.array(z.string()).default([]),                  // paths/globs to pre-load (ranges allowed: "a.ts:10-80")
    context: z.string().max(4000).optional(),                // facts the main agent passes explicitly
    ledgerSlice: z.array(z.enum(["objective","constraints","decisions","plan"])).default(["objective","constraints"]),
  }).default({}),
  dependsOn: z.array(z.string()).default([]),                // ids of other specs in this call → DAG
  scope: z.object({
    write: z.boolean().default(false),
    files: z.array(z.string()).default([]),                  // write scope globs (required if write)
    worktree: z.boolean().default(false),                    // required true if write (unless allowWritersWithoutWorktree)
    network: z.boolean().default(false),
    tools: z.array(z.string()).optional(),                   // narrows the persona's tool set; cannot widen it
  }).default({}),
  model: z.string().optional(),                              // "<provider>/<model>"; default model.subagent
  effort: z.enum(["minimal","low","medium","high","max"]).optional(),
  budget: z.object({
    maxTokens: z.number().int().positive().optional(),       // default: agents.defaultTokenShare × remaining session budget
    maxCostUsd: z.number().positive().optional(),
    maxTurns: z.number().int().positive().max(200).optional(),
    timeoutSec: z.number().int().positive().max(7200).optional(),
  }).default({}),
  successCriteria: z.string().max(1000),                     // what "done" means; used by verification
  output: z.enum(["findings","patch","report","review"]).default("findings"),
});

export const DelegateInput = z.object({
  agents: z.array(SubagentSpec).min(1).max(8),
  mode: z.enum(["wait","background"]).default("wait"),       // background → returns handles; use agent_wait
});
```

`agent_wait { ids?: string[]; timeoutSec?: number }` returns completed `SubagentResult`s. `agent_cancel { ids: string[] }` cancels.

### 3.1 Result contract

```ts
export const SubagentResult = z.object({
  id: z.string(),                       // agt_<ulid>
  role: z.string(),
  status: z.enum(["completed","partial","failed","cancelled","timeout","budget_exceeded"]),
  summary: z.string().max(6000),        // ≈ ≤1.5k tokens; enforced by truncation + flag
  findings: z.array(z.object({
    claim: z.string(),
    evidence: z.array(z.string()).min(1), // "path:line(-line)" or "evt_…" or "cmd:<digest>"
    confidence: z.enum(["high","medium","low"]),
  })).default([]),
  artifacts: z.array(z.object({         // large outputs are stored, not inlined
    kind: z.enum(["patch","log","report","file"]), ref: z.string(), bytes: z.number().int(),
  })).default([]),
  filesChanged: z.array(z.string()).default([]),   // computed by the orchestrator from the worktree, not self-reported
  checks: z.array(z.object({ command: z.string(), status: z.enum(["pass","fail","error"]), event: z.string() })).default([]),
  assumptions: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().nullable(), turns: z.number() }),
  transcript: z.string(),               // session-relative path to the subagent's events (for recall/audit)
});
```

- **Enforcement.** The subagent's *final* turn is forced into this schema, via structured output where `caps.jsonSchema` is available and otherwise JSON-in-text with repair. If it is still invalid, the orchestrator synthesizes `status:"partial"` with the last assistant text as `summary`.
- **Computed fields.** `filesChanged`, `checks` and `usage` are always computed from events, never trusted from the model.

---

## 4. Personas (roles)

### 4.1 Built-in

| Role | Purpose | Tools | Write | Default model role | Context |
|---|---|---|---|---|---|
| `explore` | Map code, answer "where/how" questions | `read_file, read_many, list_dir, glob, grep, repo_map, semantic_search, git_log, git_diff` | no | `subagent` | task + inputs |
| `review` | Find bugs, security issues, deviations from task | explore tools + `run_check` (read-only commands) | no | `review` | **fresh**: diff + task + constraints only, with no main transcript (M6) |
| `test` | Run and diagnose tests, propose fixes as findings | explore tools + `run_check`, `shell` (classified ≤R2) | no | `subagent` | task + failing check output |
| `implement` | Make changes in an isolated worktree | full R0/R1 set + `run_check`, `shell` | **worktree only** | `subagent` | task + inputs + ledger slice |
| `docs` | Update docs to match code changes | explore tools + `write_file, edit_file` limited to `**/*.md, docs/**` | worktree only | `subagent` | diff + task |
| `security` | Threat-focused review (injection, secrets, authz, deps) | explore tools + `run_check` | no | `review` | fresh, like `review` |

### 4.2 User-defined personas
User-defined personas live in `.rylow/agents/<name>.md` (project) and `~/.rylow/agents/<name>.md` (user). They use Markdown with YAML frontmatter:

```markdown
---
name: frontend
description: React/Tailwind UI specialist for components under web/
tools: [read_file, read_many, glob, grep, edit_file, write_file, apply_patch, run_check]
write: worktree            # none | worktree
model: google/gemini-3.8-flash   # optional; must be in routing.allowedProviders
effort: medium
maxTurns: 40
---
You implement UI components following web/STYLEGUIDE.md. Prefer existing components in web/ui/.
Always run `npm run lint --workspace web` before finishing.
```

- **Trust.** Project personas are honored only in a trusted workspace. The `tools` list is **intersected** with the policy allowlist, so a persona can narrow tools but never widen them. The persona body is rendered at `project` trust (instructions), never `trusted`.
- **Model choice.** A persona `model` outside `routing.allowedProviders` is rejected with a visible warning.

---

## 5. Limits and budgets

| Setting | Default | Meaning |
|---|---|---|
| `agents.enabled` | `true` | Master switch |
| `agents.maxConcurrent` | `3` | Running subagents at once (queue beyond) |
| `agents.maxDepth` | `1` | Subagents cannot delegate (depth 2 allowed only if raised; hard cap 3) |
| `agents.maxPerTask` | `6` | Subagents spawned per user turn |
| `agents.maxPerSession` | `30` | Lifetime cap |
| `agents.defaultTokenShare` | `0.2` | Fraction of *remaining* session token budget per subagent if `budget.maxTokens` not given |
| `agents.defaultTimeoutSec` | `900` | Wall clock per subagent |
| `agents.defaultMaxTurns` | `40` | |
| `agents.allowWritersWithoutWorktree` | `false` | |
| `agents.worktreeDir` | `../.rylow-worktrees` | Relative to repo root's parent (CANONICAL_SPEC §3) |
| `agents.keepWorktrees` | `"on-failure"` | `never` / `on-failure` / `always` |
| `agents.background` | `false` | Allow `mode:"background"` and `rylow run --background` |

**Budget accounting.**
- A **reservation** is made at spawn (`maxTokens`, `maxCostUsd`) from `budget.session*`. If the reservation fails, the spawn is denied.
- Usage streams into the parent's `/cost` live.
- At 80% of the reservation, the subagent receives a "wrap up and return your result now" notice. At 100%, its current model call finishes, no new tool calls are started, and the result is forced (`budget_exceeded`).
- **Cost estimate before spawn.** The estimate is `tokens × model price` and is shown in the approval card when the total exceeds `agents.confirmAboveUsd` (default `0.50`) or when any persona uses a different paid provider than the main agent.

---

## 6. DAG execution

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> Ready: all dependsOn completed
  Pending --> Skipped: a dependency failed or was cancelled
  Ready --> Running: concurrency slot + budget reservation OK
  Running --> Completed
  Running --> Failed
  Running --> TimedOut
  Running --> Cancelled
  Running --> BudgetExceeded
  Completed --> [*]
  Failed --> [*]
  TimedOut --> [*]
  Cancelled --> [*]
  BudgetExceeded --> [*]
  Skipped --> [*]
```

- **Validation.** `dependsOn` must reference specs in the same `delegate` call, and cycles are rejected. A dependent spec receives its dependencies' `SubagentResult.summary` and `findings` in `inputs.context`, not full transcripts.
- **Scheduling.** Topological order with a FIFO ready queue. Each subagent is an `AgentRunner` in-process (ARCHITECTURE §3) with its own `AbortController` linked to the parent's.
- **Result ordering.** Results come back to the main agent as the `delegate` tool result, ordered as specified, in `wait` mode. In `background` mode they come back as `agent.completed` events, which are injected into the main loop at the next turn boundary as a system note.

---

## 7. Isolated context construction

Each subagent's packet is built by the same budgeter (CONTEXT_ENGINEERING §3) with its own model's window, from:

1. The Rylow subagent system prompt plus the persona body, and the role-specific tool definitions.
2. The **environment block**: cwd = worktree path or project root, mode, and that it is a subagent with depth N.
3. Project instructions (AGENTS.md chain). Skills index only if the persona allows `skill_load`.
4. The selected **ledger slice** (`inputs.ledgerSlice`).
5. `inputs.context` from the main agent, wrapped `project` if authored by the main agent, or `untrusted` if it embeds tool output.
6. Pre-loaded `inputs.files` (fresh reads).
7. The `task` and `successCriteria`.

The subagent **never** sees the main transcript, other subagents' transcripts, or secrets. For `review`/`security`, the ledger slice is limited to `objective` and `constraints`, and the diff is provided as an artifact (fresh-context principle, M6).

Subagent events go to `~/.rylow/sessions/<project-id>/<session-id>/agents/<agt-id>.jsonl`, with `agent: "agt_<ulid>"` and `parent` set to the `delegate` tool-call event. They are recallable and auditable.

---

## 8. Writers: worktrees, scopes and merge

### 8.1 Lifecycle

```mermaid
sequenceDiagram
  participant M as Main agent
  participant O as Orchestrator
  participant G as git
  participant W as Writer subagent
  M->>O: delegate(implement, scope{write, files:["web/**"], worktree:true})
  O->>O: scope lock check (no overlap with active writers / main pending edits)
  O->>G: git worktree add --detach <worktreeDir>/<repo>/<agt-id> <base>
  Note over O,G: base = HEAD + main's uncommitted changes, applied via a temp checkpoint commit in the shadow repo
  O->>W: run in worktree cwd (path jail = worktree root)
  W->>W: edits limited to scope.files (policy enforces), then run_check
  W-->>O: SubagentResult
  O->>G: git -C worktree diff <base> --binary  > artifact patch
  O->>O: verify patch touches only scope.files
  O-->>M: result + patch artifact ref
  M->>M: review patch (diff viewer / review subagent)
  M->>O: apply (user approval per mode: R1 batch)
  O->>G: checkpoint main tree, then git apply --3way patch
  O->>G: git worktree remove (per agents.keepWorktrees)
```

### 8.2 Rules
- **Base snapshot.** Writers must see the main tree's uncommitted state. The orchestrator creates a temporary commit of the working tree in the **shadow checkpoint repo** (ARCHITECTURE §9) and checks out the worktree from it, so the user's real branch and index are untouched.
- **Scope locks.** An in-memory lock table maps `agt-id → globs`. Overlap is computed by matching each glob against the current file list plus the literal glob strings. Ambiguous overlap counts as overlap. The main agent's own R1 calls to locked paths are **queued**, with a notice to the model, until the writer finishes or is cancelled.
- **Policy inside the worktree.** The path jail root is the worktree. Writes outside `scope.files` are `POLICY_DENIED`. Shell runs with the worktree as cwd and the same sandbox settings.
- **Merge.**
  - `git apply --3way` onto the main tree, after a pre-merge checkpoint.
  - On conflict, the merge is aborted cleanly (checkpoint restore), the conflict hunks are returned to the main agent as a tool error, and the main agent resolves them itself, in single-writer fashion.
  - The orchestrator never auto-merges two writer patches without the main agent seeing both.
- **Never** commits to the user's branches. Commits happen only via `git_commit` by the main agent, under `git.*` settings.
- **Cleanup.** `git worktree remove --force` plus `git worktree prune`. Orphaned worktrees from crashes are found on startup (`rylow doctor` and resume) by scanning `agents.worktreeDir` for the `.rylow-agent` marker file.

### 8.3 Without git
Writers are denied unless `agents.allowWritersWithoutWorktree=true`. In that case the writer edits the main tree under an exclusive lock, which serializes all writes, and checkpoints still apply through the shadow repo (which works on non-git dirs).

---

## 9. Cancellation, timeout and failure isolation

- **Abort links.** The parent `AbortController` is linked to each child. Ctrl+C in the TUI cancels the main turn and all `wait`-mode subagents. Background agents survive a turn cancel but not `/agents cancel` or session exit (unless detached, §11).
- **Timeouts.** A timeout triggers a graceful "return result now" notice. After 30 s more, a hard abort produces a `timeout` result with partial findings.
- **Isolation.** A subagent's provider errors use the normal retry policy. Exhausted retries produce `failed` and never crash the parent. Dependent specs are `Skipped`.
- **Crash recovery.** On resume, a subagent with `agent.spawned` but no terminal event becomes `failed{code:"INTERRUPTED"}`. Its worktree is kept for inspection (listed in `/agents`).
- **Runaway prevention.** The depth cap, per-task and per-session caps, budget reservations, and the doom-loop guard apply per subagent. A subagent at depth `maxDepth` has no `delegate` tool.

---

## 10. Verifying subagent results

The main agent's loop treats `SubagentResult` as **claims**:

| Result element | Main-agent verification |
|---|---|
| `findings[].evidence` path:line | Orchestrator auto-checks existence. Findings citing non-existent lines are flagged `unverified`. |
| `checks` "pass" | Re-run in the main tree **after merge** (verification phase). Worktree passes are not accepted as final evidence. |
| `filesChanged` | Computed by the orchestrator from the patch, never trusted from the model |
| "done" status | Never closes a ledger plan item by itself. The plan item needs main-tree evidence (LONG_SESSIONS §2). |

The rendered result for the model includes a header: *"Subagent output is unverified; verify before relying on it."*

---

## 11. Parallel multi-model code review (`/review`)

```
/review [--models anthropic/claude-sonnet-5-5,google/gemini-3.8-flash] [--base main] [--focus security]
```

1. Collect the diff: `git diff <base>...` plus uncommitted changes. The `/review` command accepts the same options.
2. Spawn N `review` subagents (or `security` with `--focus security`), one per model, with **fresh context** (diff, task objective, constraints) and `output:"review"`.
3. Each returns findings with `severity: critical|high|medium|low|nit`, `path:line`, rationale and a suggested fix.
4. **Aggregation.** This is deterministic, not an LLM.
   - Cluster findings by `(path, overlapping line range, normalized title tokens)`.
   - Score = max severity × agreement count.
   - Findings reported by ≥ 2 models are marked **corroborated**.
5. Show a merged table in the TUI. Optionally an `explore` subagent validates the top-K findings (`agents.reviewValidateTop`, default 0 = off).
6. Cost guard: the estimated cost is shown before running. Models outside `routing.allowedProviders` are rejected.

Default models: `model.review` only (one reviewer). Multi-model review is opt-in.

---

## 12. Background agents

- `rylow run --background "task"` (requires `agents.background=true`) forks a detached headless process (`child_process.spawn` with `detached:true`, stdio to a log file) that runs a full session. It writes `events.jsonl` like any session.
- **Monitoring.** `rylow sessions list` shows status. `rylow resume <id>` attaches the TUI by tailing events, and attach is read-only until the background run ends or is paused.
- **Approvals.** Background runs can never block on approval prompts. They run with the configured mode, but any action requiring `ask` becomes a **pending approval** event. The run pauses (status `waiting_approval`), and an OS notification fires if `ui.notifications=true`. Resuming and approving continues it.
- **Lifetime.** Background runs are not services. They end on completion, budget or timeout (`agents.backgroundTimeoutSec`, default 7200), and there is no auto-restart.

---

## 13. TUI surfaces
- **`/agents` monitor.** One row per subagent with role, model, status, turns, tokens/cost versus budget, elapsed time, and current tool. Keys: `Enter` opens the transcript, `c` cancels, `d` shows the diff (writers), `a` approves the merge.
- **Statusline.** Active agents count (e.g. `⚙ 2/3`).

## 14. Failure modes and security

| Risk | Mitigation |
|---|---|
| Token/cost blow-up (M1) | Reservations, caps, approval above threshold, no recursion by default |
| Conflicting implicit decisions (M5) | Single writer, scope locks, main-agent merge, dependency results passed explicitly |
| Subagent prompt-injected by repo content | Same policy engine; subagents have narrower tools; results are untrusted to the main agent |
| Worktree escape (symlinks) | Path jail on worktree realpath; symlink resolution (security/PERMISSIONS_AND_APPROVALS.md) |
| Data to unintended provider | Persona/model must be in `routing.allowedProviders`; cost card names provider |
| Orphaned worktrees fill disk | Marker scan on startup + `rylow doctor`; `agents.keepWorktrees` |

## 15. Dependencies and licensing
No new runtime dependencies. Uses the `git` binary (≥ 2.25 for stable `worktree` behavior; checked by `rylow doctor`) plus zod.

## 16. Acceptance criteria and tests

| ID | Test | Pass |
|---|---|---|
| MA-1 | DAG with diamond deps (mock provider) | Correct order; dependents get summaries only |
| MA-2 | Cycle in `dependsOn` | Rejected with clear error |
| MA-3 | Concurrency 3 with 6 specs | Never more than 3 running |
| MA-4 | Budget reservation failure | Spawn denied; model receives reason |
| MA-5 | Writer edits outside scope | `POLICY_DENIED` inside worktree |
| MA-6 | Two writers overlapping globs | Second denied |
| MA-7 | Merge conflict fixture | Clean abort, main tree restored, conflict returned |
| MA-8 | Cancel during parallel run | All children `cancelled` within 2 s; no orphan processes |
| MA-9 | Kill -9 with active worktree | Resume flags interrupted agent; worktree listed; `doctor` can clean |
| MA-10 | Review aggregation | Deterministic clustering on fixture findings; corroboration correct |
| MA-11 | Result schema violation by subagent | `partial` result synthesized |
| MA-12 | Benchmark: multi-agent vs single-agent on 10 seeded tasks (mock + local) | Report completion, conflict rate, merge correctness, token overhead (quality/BENCHMARKS.md) |

## 17. Open questions
1. Should `explore` default to a cheaper model automatically when one is configured? Proposed: yes, via `model.subagent`, with the cost shown.
2. Should worker threads be used for subagents to isolate CPU-heavy indexing? Defer; see ARCHITECTURE §13.
3. Is `git apply --3way` sufficient for binary files and renames across all git versions in the support matrix? Verify at M4.
