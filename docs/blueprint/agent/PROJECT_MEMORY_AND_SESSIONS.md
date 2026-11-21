# Project Memory and Sessions

**Purpose and scope.** This document specifies:

- the **session store**: the `events.jsonl` format, how events are folded into state, and the `index.sqlite` schema with FTS5;
- the session operations resume, fork, export and delete;
- **project memory**: decisions, facts with provenance and staleness, and the progress file;
- user preferences, which are stored only with the user's consent;
- retention.

Paths follow [CANONICAL_SPEC.md §3](../CANONICAL_SPEC.md), and the event types follow §8.

**Principle.** The JSONL event log is the source of truth. Everything else (the ledger, the index, the session list) is a projection that can be rebuilt from it. **The repository source is ground truth for code.** Memory records claims about the code, each anchored so it can be re-checked.

---

## 1. Facts and references

| # | Fact | Source (checked 2026-11-15) |
|---|---|---|
| P1 | `node:sqlite` `DatabaseSync` with an FTS5 virtual table works without flags on Node v24.22.0 / Windows. | Local test run 2026-11-15 (see TECH_STACK_DECISION spike S4 for Node 22.19 / Bun verification) |
| P2 | Hermes Agent saves sessions to SQLite after each turn and keeps memory in MEMORY.md/USER.md. This was extracted from its docs and was **not adversarially verified**. | https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop |
| P3 | Anthropic's long-running harness keeps durable progress in a progress file and a JSON feature list, and commits to git after each feature. | https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents |
| P4 | Pi has a separate `pi-durable` package for durable conversation/task/document runtime state. This supports separating durable state from the loop. | https://github.com/earendil-works/pi (npm 1.5.2, 2026-11-10) |

---

## 2. Session store

### 2.1 Directory layout

```
~/.rylow/sessions/<project-id>/<session-id>/
  events.jsonl            # main agent events (source of truth)
  agents/agt_<ulid>.jsonl # subagent events
  artifacts/<sha256>.bin  # large tool outputs / patches (content-addressed)
  meta.json               # small cache: title, createdAt, lastEventId, status (rebuildable)
```

- `project-id` = first 16 hex characters of sha256(realpath(project root)). The root is the git toplevel if one exists, otherwise the cwd.
- `session-id` = `ses_<ULID>`. ULIDs sort by time.

### 2.2 `events.jsonl` format

There is one JSON object per line, UTF-8 with `\n` separators. The envelope is defined in CANONICAL_SPEC §8:

```json
{"v":1,"id":"evt_01JD3Q…","ts":"2026-11-15T10:02:11.402Z","session":"ses_01JD3P…","agent":"main","parent":"evt_01JD3Q…","type":"tool.completed","data":{"callId":"call_7","tool":"shell","exitCode":1,"durationMs":5120,"output":{"inline":"…first 8KB…","artifact":"sha256:9f2c…","bytes":184223},"risk":"R2","redactions":2}}
```

**Rules**

- Streaming types (`assistant.delta`, `reasoning.delta`, `tool.output.delta`) are **never persisted**. The final `assistant.message`, `reasoning.message` and `tool.completed` events carry the full content.
- Tool outputs larger than `session.inlineOutputBytes` (default 8 KB) go to `artifacts/` by content hash. The event stores a head and tail plus the hash.
- `reasoning.message` stores provider-opaque payloads (`opaque`, `signature`, `provider`, `model`) so they can be replayed to the same model. Encrypted reasoning content is stored exactly as received.
- **Redaction happens before writing.** Known secret patterns are replaced with `⟦REDACTED:<kind>⟧` and `redactions` records the count. A raw copy of the secret is never written.
- **Durability.** Writes are buffered. Rylow calls `fsync` after `turn.completed`, `tool.completed`, `checkpoint.created`, `agent.completed` and `session.ended`.
- **Schema versioning.** `v` is the envelope version. Each `data` schema is versioned through `@rylow/protocol`, and readers migrate old shapes when they load them.
- **Corruption tolerance.** A line that fails to parse is skipped and logged. Folding continues. A truncated last line (from a crash) is ignored.

### 2.3 Folding into state

```ts
// @rylow/core/session/fold.ts
type SessionState = {
  meta: { id: string; projectRoot: string; title?: string; status: "active"|"ended"|"interrupted"|"waiting_approval" };
  messages: CanonicalMessage[];          // provider-neutral (ARCHITECTURE §5)
  ledger: TaskLedger;                    // LONG_SESSIONS §2
  compactions: CompactionSummary[];
  model: { main: string; roles: Record<string,string> }; effort: string; mode: ApprovalMode;
  pendingApprovals: ApprovalRequest[];
  agents: Record<string, AgentStatus>;
  usage: UsageTotals;
};
function fold(events: Iterable<RylowEvent>): SessionState  // pure; same input → same output (test LS-1)
```

Folding 10k events must take less than 200 ms (PERF budget). For very long sessions the store also writes `snapshot.json` every 2,000 events (state + `lastEventId`). Folding then starts from the latest snapshot whose hash chain validates.

### 2.4 `index.sqlite` (derived, rebuildable)

```sql
-- ~/.rylow/index.sqlite   (node:sqlite / bun:sqlite)
PRAGMA journal_mode = WAL;
PRAGMA user_version = 1;               -- migrations keyed on user_version

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_root TEXT NOT NULL,
  title TEXT, status TEXT NOT NULL, model TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  parent_session TEXT, forked_at_event TEXT,          -- forks
  turns INTEGER DEFAULT 0, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
  cost_usd REAL, last_event_id TEXT
);
CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS events_meta (              -- lightweight row per searchable event
  rowid INTEGER PRIMARY KEY, event_id TEXT UNIQUE NOT NULL, session_id TEXT NOT NULL,
  agent TEXT NOT NULL, turn INTEGER, kind TEXT NOT NULL, ts TEXT NOT NULL, trust TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS session_events_fts USING fts5(
  body, content='', tokenize='unicode61 remove_diacritics 2'   -- contentless; body re-read from JSONL on hit
);
-- rowid of session_events_fts == events_meta.rowid

CREATE TABLE IF NOT EXISTS memory_facts (               -- mirror of .rylow/memory/facts.jsonl for search
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL, anchors TEXT NOT NULL, source TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(text, content='memory_facts', content_rowid='rowid');

CREATE TABLE IF NOT EXISTS code_files (                 -- repo map (CONTEXT_ENGINEERING §6)
  project_id TEXT, path TEXT, mtime_ms INTEGER, size INTEGER, lang TEXT, hash TEXT,
  PRIMARY KEY(project_id, path)
);
CREATE TABLE IF NOT EXISTS code_symbols (
  project_id TEXT, path TEXT, name TEXT, kind TEXT, line INTEGER, signature TEXT
);
CREATE INDEX IF NOT EXISTS code_symbols_name ON code_symbols(project_id, name);
CREATE TABLE IF NOT EXISTS code_edges (project_id TEXT, src TEXT, dst TEXT, kind TEXT, weight REAL);
CREATE VIRTUAL TABLE IF NOT EXISTS code_fts USING fts5(path UNINDEXED, start_line UNINDEXED, body, tokenize='unicode61');
CREATE TABLE IF NOT EXISTS code_vectors (               -- optional semantic index
  project_id TEXT, chunk_id TEXT PRIMARY KEY, path TEXT, start_line INTEGER, dim INTEGER, vec BLOB, model TEXT
);
```

- **Indexing.** A background task tails new events after `turn.completed`, so indexing is not on the hot path. Indexed bodies are user messages, assistant messages, summaries, tool outputs (inline + artifact text up to 256 KB) and ledger decisions.
- **Contentless FTS.** `session_events_fts` stores no content. A hit is resolved through `events_meta` to `(session, event_id)`, and the snippet is re-read from JSONL. This keeps the index small and means deleting a session's JSONL really deletes its content.
- **Rebuild.** `rylow sessions reindex [--project]` drops and rebuilds the tables from JSONL. If the DB is corrupt at startup, Rylow moves it aside (`index.sqlite.corrupt-<ts>`) and rebuilds lazily.
- **Runtime selection.** On Node, use `node:sqlite`. On Bun, use `bun:sqlite`. Both sit behind `@rylow/core/store/sql.ts` (a ~6-method interface: `exec`, `prepare`, `run`, `all`, `get`, `transaction`). If neither is available (spike S4 failure), search degrades to a linear JSONL scan with a warning.

---

## 3. Session operations

| Operation | Command | Semantics |
|---|---|---|
| New | `rylow`, `/new` | New `ses_` in the current project |
| Resume | `rylow resume [id]`, `/resume` | Fold events. Unfinished tool calls are marked `INTERRUPTED` (ARCHITECTURE §9). Re-validate model availability: if the model is missing, prompt to pick another, which triggers the model-switch path (LONG_SESSIONS §9). Re-check workspace trust. |
| Continue last | `rylow resume --last` | Most recent session for this project |
| Fork | `/fork [at-event]`, `/rewind` | New session with `parent_session` and `forked_at_event`. Events up to the fork point are **referenced, not copied**: the new JSONL begins with `session.started{forkOf, atEvent}`. `/rewind` = fork + checkpoint restore of files. The original session is unchanged. |
| List | `rylow sessions list [--all-projects]`, `/sessions` | From the index (falls back to scanning `meta.json`) |
| Show | `rylow sessions show <id>` | Title, ledger, usage, compactions |
| Export | `rylow sessions export <id> --format md\|json [--include-tool-output] [--redact-paths]` | Markdown transcript or JSON events. Secrets are already redacted. `--redact-paths` replaces home directory paths with `~`. |
| Delete | `rylow sessions delete <id>` | Removes the directory and the index rows. Checkpoints referencing it remain until pruned (asks). |
| Title | Automatic | `model.title` (cheapest model) after the first turn. Falls back to the first 60 characters of the user message. |

**Resume across machines.** This is not supported in 1.0, because absolute paths are recorded. Export/import is the path.

---

## 4. Project memory

Project memory holds **durable facts and decisions about this repository** that should persist across sessions. It is stored in the repo so that it can be reviewed and versioned:

```
<root>/.rylow/memory/
  decisions.md     # human-readable ADR-lite log (append-only by Rylow; user may edit)
  facts.jsonl      # machine-readable facts with provenance and anchors
```

Whether the memory directory is committed is the user's choice (`memory.commit`, default `false`). When it is `false`, Rylow adds `.rylow/memory/` to `.git/info/exclude`, never to `.gitignore`.

### 4.1 Fact schema

```ts
export const MemoryFact = z.object({
  id: z.string(),                          // "mf_<ulid>"
  kind: z.enum(["architecture","convention","command","gotcha","dependency","decision","preference"]),
  text: z.string().max(500),               // "Tests run with `pnpm vitest run`; e2e needs DOCKER=1"
  anchors: z.array(z.object({              // what this fact depends on → staleness detection
    path: z.string(), lines: z.tuple([z.number(), z.number()]).optional(), hash: z.string(), // sha256 of anchored content
  })).default([]),
  source: z.object({ session: z.string(), event: z.string(), by: z.enum(["user","model","import"]) }),
  status: z.enum(["active","stale","superseded","rejected"]),
  supersedes: z.string().optional(),
  createdAt: z.string(), verifiedAt: z.string(),
});
```

### 4.2 Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Proposed: memory_write(scope project) or /memory add
  Proposed --> Active: user accepts (or memory.autoAccept and by=user)
  Proposed --> Rejected: user rejects
  Active --> Stale: anchor hash mismatch at load
  Stale --> Active: re-verified (model re-reads anchors and confirms, user accepts)
  Stale --> Superseded: replaced by a new fact
  Active --> Superseded: new fact with supersedes
  Superseded --> [*]
  Rejected --> [*]
```

- **Proposals.** `memory_write` with `scope:"project"` emits `memory.proposed`. The TUI shows an inline accept/edit/reject card. In headless mode, proposals are queued and are not accepted unless `memory.autoAccept=true`. Facts the model proposes from untrusted sources (web, MCP) are **never** auto-accepted.
- **Loading.** At session start, active facts relevant to the task are included in the packet under the `ledger` section's "Project memory" sub-block. Relevance = FTS5 match against the objective + repo-map overlap, capped at `memory.maxTokens` (default 1500).
- **Staleness.** Anchors are re-hashed lazily when a fact is about to be included. On a mismatch the fact becomes `stale`, is rendered with a warning or dropped (`memory.staleFacts`), and is listed in `/memory` for review.
- **`decisions.md`.** Each accepted `decision` fact appends an entry with `## D-<n>: <title>`, date, context, decision, rationale, source session/event. Rylow never rewrites past entries. Supersession is recorded as a new entry that references the old one.
- **Import.** `/memory import` reads existing `AGENTS.md` sections, `.rylow/progress.md` (if `memory.progressFile` was used), and other tools' memory files (`CLAUDE.md`, `GEMINI.md`) **read-only**, and proposes facts. Nothing is auto-accepted.

### 4.3 What memory is not
- It is not a place for secrets. The redaction pass runs on fact text, and `memory_write` rejects text that matches secret patterns.
- It is not a cache of file contents. Facts are claims with anchors, not copies.

---

## 5. User preferences (with consent)

- **Storage.** `~/.rylow/memory/user.jsonl` (same schema, `kind:"preference"`). Examples: "prefers pnpm", "explain diffs briefly", "British English in docs".
- **Consent.**
  - `memory.userPreferences` defaults to `"ask"`. The first time the model proposes a user-level preference, Rylow asks whether to remember preferences across projects (`always` / `this one` / `never`).
  - `never` disables proposals.
  - Preferences are never inferred silently. They come only from explicit user statements, which the model proposes and the user accepts.
- **Scope.** Preferences are rendered in every session (≤ 300 tokens) at `trusted` level because the user accepted them, but they cannot change policy (permissions, modes).
- **Management.** `/memory` lists them, and `rylow config` can wipe them (`rylow sessions delete --user-memory`).

---

## 6. Retention

| Data | Default retention | Setting |
|---|---|---|
| Sessions (`events.jsonl`, artifacts) | 90 days since last update, then deleted at startup sweep (with a one-time notice before the first deletion) | `session.retentionDays` (0 = forever) |
| `index.sqlite` rows | Follow sessions | – |
| Checkpoints (shadow git) | 30 days or `checkpoints.maxSizeMB` (default 2048), whichever first; oldest pruned | `checkpoints.retentionDays`, `checkpoints.maxSizeMB` |
| Audit log | 365 days | `privacy.auditRetentionDays` |
| Logs | 14 days | `privacy.logRetentionDays` |
| Project memory | Forever (user-owned files in repo) | – |
| User preferences | Forever until deleted | – |

All data is local. Nothing is uploaded. `rylow doctor` reports disk usage for each category.

Settings keys `session.*` and `checkpoints.*` are not in CANONICAL_SPEC §9's namespace list. This is recorded as a conflict in `_audit/context-notes.md`. The proposed resolution is to add `session.*` and `checkpoints.*` to §9 (or move them under `memory.*` / `git.*`).

---

## 7. Failure modes and security

| Failure | Mitigation |
|---|---|
| Disk full while appending | Append failure → `error.raised{code:"STORE_WRITE"}`. The turn pauses and the user is told. No partial line is written (one `write` per line, prefixed by `O_APPEND`). |
| Two Rylow processes on one session | Lockfile `session.lock` with PID + hostname. A second writer opens read-only and offers to fork. |
| Secret leaks into memory/session | Redaction before write, secret canary tests, memory rejects secret-like text |
| Malicious `facts.jsonl` committed by someone else (poisoned memory) | Project memory is `project` trust: it informs but cannot change policy. Facts with `by:"import"` or from other authors are shown as proposed when first loaded in a newly trusted workspace (hash recorded in `~/.rylow/trust.json`). |
| Index corruption | Rebuildable. Move aside and reindex. |
| Very large sessions | Snapshots, artifacts, contentless FTS. Perf budgets in quality/BENCHMARKS.md. |

## 8. Dependencies and licensing
`node:sqlite` / `bun:sqlite` (built-in), zod (MIT), ULID generation (small in-house implementation, ~30 lines, to avoid a dependency), and the `git` binary for checkpoints.

## 9. Acceptance criteria and tests

| ID | Test | Pass |
|---|---|---|
| PS-1 | Kill -9 at random points over 500 scripted runs | Every session resumes. Fold succeeds. At most the in-flight turn is lost. |
| PS-2 | Truncated final line | Ignored with warning; fold succeeds |
| PS-3 | Reindex from JSONL equals incremental index | Same FTS hits for 100 queries |
| PS-4 | Delete session | No FTS hit returns its content afterwards |
| PS-5 | Fork + rewind | Original unchanged; fork has files restored to checkpoint |
| PS-6 | Fact anchor change | Fact becomes stale and is rendered per `memory.staleFacts` |
| PS-7 | Secret canary in tool output | Never present in JSONL, index, memory, export |
| PS-8 | Concurrent open | Second process read-only + fork offer |
| PS-9 | Fold 10k events | < 200 ms (with snapshot < 50 ms) |
| PS-10 | Bun runtime | Same tests pass with `bun:sqlite` (spike S4) |

## 10. Open questions
1. Should project memory default to committed (`memory.commit=true`) so teams share it? It is false by default for privacy. Revisit after user feedback.
2. Should the 90-day default retention apply to sessions with unexported project memory proposals?
3. Should sessions be exported and imported in a portable path-relative format for cross-machine resume (post-1.0)?
