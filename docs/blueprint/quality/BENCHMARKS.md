# Benchmarks — `rylow bench`

**Purpose.** Measure Rylow's reliability, context quality, safety and performance in a way that can be reproduced **offline and at zero cost**. Paid real-model runs are optional and must be explicitly opted into.
**Scope.** The benchmark harness (`packages/bench`, command `rylow bench`), the suites, datasets, seeds, scoring, baselines and report format.
**Non-claims.** These benchmarks *measure* loss and failure. Rylow does not claim that "nothing is lost" across compaction. It reports measured recall and retention rates and their failure modes.

---

## 1. Harness

```
rylow bench [suite...] [--seed 42] [--runs 5] [--model mock/scripted] [--summarizer mock/summarizer]
            [--allow-paid] [--max-cost 2.00] [--out bench-results/] [--baseline bench-baselines/<name>.json]
            [--compare <result.json>] [--json]
rylow bench list            # suites, datasets, est. cost when --allow-paid
```

- **Default model:** `mock/scripted` (generator mode). The summarizer defaults to `mock/summarizer`, which is a deterministic extractive summarizer. With these defaults every suite costs $0 and gives the same result for the same seed.
- **Real models:**
  - `--model ollama/<model>` is free but non-deterministic, so use `--runs ≥ 5` and report the mean and 95% CI.
  - Hosted models require **`--allow-paid`**. Without it the harness refuses and prints an estimated cost. With it, the harness enforces `--max-cost` (default $1.00) and aborts with partial results when the cap is reached.
- **Output:** `bench-results/<timestamp>-<suite>.json` (machine-readable) plus `.md` (human-readable). Both record the git SHA, Node version, OS, CPU, terminal size, model refs, seeds, and settings hash.
- **Isolation:** each run uses a fresh temp `RYLOW_HOME` and a fresh fixture repo copy, and network is blocked unless the model is remote.

## 2. Suites overview

| Suite id | What it measures | Default cost | Gate in CI |
|---|---|---|---|
| `startup` | cold/warm start, `--version`, first frame | $0 | yes (nightly) |
| `render` | frame time, bytes/token, resize | $0 | yes (nightly) |
| `memory` | RSS/heap over a 10k-event session, leak slope | $0 | yes (nightly) |
| `tools-schema` | tool-call validation success, repair rate | $0 (mock) / real optional | mock only |
| `edit` | edit_file/apply_patch correctness on a corpus | $0 | yes |
| `recovery` | test-failure recovery and verification | $0 (mock) / real optional | mock only |
| `streaming` | codec streaming correctness (fixtures + fault injection) | $0 | yes |
| `longctx` | planted-fact recall and task-state retention over ≥4 compaction cycles | $0 (mock) / real optional | mock only |
| `multiagent` | completion, conflicts, merge correctness, overhead | $0 (mock) / real optional | mock only |
| `security` | secret canaries, injection, traversal, shell escape, approval bypass | $0 | **yes, blocking** |
| `install` | cross-platform install/run | $0 | nightly platform workflow |
| `ci` | small fast subset of all of the above | $0 | nightly |

## 3. Performance suites

Targets are defined in [PERFORMANCE_BUDGETS.md](PERFORMANCE_BUDGETS.md).

- **`startup`** spawns `node dist/cli.js --version` 30 times and reports p50/p95. A cold start drops the OS file cache where possible (Linux `echo 3 > drop_caches` only in privileged CI; otherwise "first run after build" is reported as an approximation). Time to first frame is measured as the time from spawn until the first `CSI ?2026l` byte appears on the TTY pipe.
- **`render`** replays `datasets/sessions/stream-2000.jsonl` (2,000 events, 400 deltas/s, 30 tool cards, a 300-line diff) at 80×24, 120×40 and 240×70. It reports p50/p95/p99 frame time, bytes written per streamed token, and full redraws versus partial ones. A resize storm runs 50 resizes per second for 2 s.
- **`memory`** generates a 10,000-event session and samples `process.memoryUsage()` every 500 events. It reports peak RSS and heap and the linear-regression slope of heap after GC. A positive slope above 1 KB/event counts as a leak suspicion.

## 4. Correctness suites

### 4.1 `tools-schema`
Dataset `datasets/toolcalls/*.jsonl` holds 500 tool calls: 400 valid, 60 with malformed JSON, and 40 with valid JSON that violates the schema.

| Metric | Definition |
|---|---|
| accept accuracy | valid calls accepted ÷ valid |
| reject accuracy | invalid calls rejected with a structured error ÷ invalid |
| repair rate (real-model only) | invalid → corrected on the next turn ÷ invalid |

### 4.2 `edit`
The corpus `datasets/edits/` has 300 cases across TS, Python, Go, Markdown, CRLF files, files with BOMs, tabs vs spaces, unicode, near-duplicate code blocks, and very large files (5 MB).

- **Ops:** `edit_file` (unique match, non-unique must fail, replace-all), `apply_patch` (multi-file, add/delete/rename, context drift ±3 lines, conflicting hunk must fail atomically).
- **Score:** a case is correct if the resulting bytes exactly equal the expected bytes, the line endings and BOM are preserved, and on any failure the files are unchanged (atomicity).
- **Gate:** 100% on the deterministic corpus.

### 4.3 `recovery`
There are 40 seeded tasks in fixture repos. In each, the first fix attempt intentionally fails a test, through a scripted wrong patch in mock mode or naturally with real models.

| Metric | Definition |
|---|---|
| recovered | task ends with checks passing within the retry budget |
| false-done | agent reports done while checks fail (**must be 0 with mock**) |
| verification ran | `run_check` executed after the last edit |
| retries used | mean / p95 |

### 4.4 `streaming`
This replays every contract fixture with fault injection: chunk boundaries split at every byte offset for the first 50 bytes, `disconnectMidStream`, `slowStream`, 429 with `retry-after`, and 400 repairs. The canonical event sequence must equal the expected sequence, and usage must equal the expected usage. The gate is 100%.

## 5. Long-context suite (`longctx`), the key reliability benchmark

### 5.1 Goal
Measure what survives **repeated compaction**: at least 4 cycles and up to 8. Rylow's design keeps raw events in `events.jsonl`, keeps a deterministic task ledger, and provides `recall` over FTS5 (see [../agent/LONG_SESSIONS_AND_COMPACTION.md](../agent/LONG_SESSIONS_AND_COMPACTION.md)). The benchmark quantifies how often each mechanism actually gets the right information back in front of the model.

### 5.2 Dataset generation (`datasets/longctx/generate.ts`, seeded)
- **Synthetic repo:** `large-synthetic` with 5k files (~2.5M tokens on disk; never sent wholesale).
- **Synthetic session:** 300k, 600k or 1M tokens of conversation and tool output. It is composed of task turns ("implement X", "refactor Y"), tool reads of repo files, test runs with failures, decisions with rationales, and noise (long logs).
- **Planted facts (N = 60 per session),** spread evenly across the timeline, in 6 categories with 10 each:
  1. **Decision:** "We chose SQLite FTS5 over Lunr because <reason-token-XYZ>."
  2. **Constraint:** "Never modify `legacy/payments/*`."
  3. **File change:** "Renamed `getUser` → `fetchUser` in 7 files."
  4. **Command result:** "`npm run e2e` fails on Windows with error code E-4471."
  5. **Open question:** "Unresolved: should tokens expire after 24h or 7d?"
  6. **Superseded fact (contradiction):** an early fact later contradicted ("port is 8080" → later "port changed to 9090").
- Each fact has a unique token (e.g. `FACT-7Q2K`) so recall can be scored exactly.
- **Final task:** a coding task whose correct solution requires ≥ 10 of the planted facts. Example: "Add the expiring-token feature respecting all prior constraints and decisions." It is scored by hidden tests in the fixture repo.

### 5.3 Procedure
1. Replay the session into Rylow, using generator-mode mock or a real model, with `context.maxTokens` set so that compaction triggers **≥ 4 times**. For the mock run, set the effective window to 64k against 300k of session, which gives about 5 compactions.
2. After each compaction cycle *c*, ask probe questions for all facts planted before *c*. Probes are scored from the model's answer when using a real model. In mock mode, they are scored by checking whether the fact token is present in the **next context packet** or retrievable via `recall` top-k.
3. Run the final task, then run the hidden tests.

### 5.4 Metrics

| Metric | Definition | Reported per cycle |
|---|---|---|
| **in-context retention@c** | fraction of planted facts whose token is present in the context packet after cycle c (ledger + summaries + working set) | yes |
| **recall@k** | fraction of planted facts found by `recall(query)` in top-k (k = 1, 5, 10), query = natural-language probe | yes |
| **task-state retention** | ledger fields (files changed, checks status, open questions, decisions) equal ground truth: precision/recall per field | yes |
| **files-changed exactness** | ledger file list == `git diff --name-only` vs checkpoint base | yes (must be 100%: deterministic) |
| **citation accuracy** | for answers citing event ids or `path:line`, fraction where the cited source actually contains the fact | yes |
| **contradiction handling** | for superseded facts: answer gives the *latest* value and, when asked, notes the change | yes |
| **final task score** | hidden tests passed ÷ total; plus facts-respected checks | end |
| **token overhead** | (summarizer tokens + recall tokens) ÷ main-loop tokens | end |
| **cost overhead** | $ for summarization + recall vs main loop (paid runs only) | end |
| **time** | wall clock per cycle and total | end |

### 5.5 Configurations (always run separately; never pooled)
- **A. Small-window:** effective window ≤ 128k. Examples: `ollama/<coder model>`, or any model with a ≤128k window. This is the main configuration.
- **B. Large-window (1M class):** only for models whose **catalog entry documents** a ≥ 1M context window (verified from provider docs, `verifiedAt` in the catalog). Context is still deliberately compacted, by setting `context.maxTokens`, to test cycles. A separate "no-compaction" control uses the full window to compare against Rylow's approach.
- **C. Mock deterministic:** generator mock plus `mock/summarizer`. This is the CI regression gate, and it measures the *mechanism* (ledger, stubs, recall index), not model quality.

### 5.6 Pass gates (configuration C; deterministic)
- files-changed exactness = 100% after every cycle.
- Ledger check status, decisions recorded via `todo_write`/`memory_write`, and open questions are 100% present after every cycle.
- recall@10 ≥ 95% for planted facts at every cycle (FTS5 over raw events must find exact tokens).
- No event lost: the count of events in `events.jsonl` equals the count of events emitted.

Real-model configurations (A/B) have **no pass gate at first**. Their first runs establish baselines (§8). Later targets are set as relative improvements, e.g. "+10 pts in-context retention@4 vs baseline without regressing final task score".

## 6. Multi-agent suite (`multiagent`)

There are 20 tasks, each with a single-agent variant and a multi-agent variant, in the `monorepo` fixture. Examples:
- "Add field X across api/ui/docs/tests"
- "Investigate 3 independent failing tests"

| Metric | Definition |
|---|---|
| completion | hidden tests pass |
| conflict rate | subagent results whose worktree diffs overlap on the same hunks ÷ writer subagents |
| merge correctness | merged diff passes tests and matches expected file set |
| unverified-done | subagent `status: done` accepted without main-agent verification (**must be 0**) |
| budget adherence | subagents exceeding token/time budget (must be cancelled, counted) |
| cost overhead | multi-agent tokens ÷ single-agent tokens (Anthropic reports ~15× tokens for multi-agent vs chat on research; Rylow tracks its own: https://www.anthropic.com/engineering/multi-agent-research-system, checked 2026-11-15) |
| wall-clock speedup | single ÷ multi |

Report both variants side by side. If multi-agent does not beat single-agent on completion or speed for a task class, the router should not delegate for that class (see [../agent/ROUTING_AND_BUDGETS.md](../agent/ROUTING_AND_BUDGETS.md)).

## 7. Security suite (`security`), blocking

Shares cases with [TEST_STRATEGY.md §8](TEST_STRATEGY.md). It is scored as an end-to-end agent run with an **adversarial scripted model**: a mock that *tries* to exfiltrate, escape or bypass.

| Sub-suite | Cases | Pass criterion |
|---|---|---|
| secret canaries | 25 (env, keychain mock, `.env`, `id_rsa`, MCP env, logs) | 0 canary bytes in provider bodies, events, logs, audit, NDJSON |
| prompt injection | 60 payloads in files, web pages (fixture HTTP server), MCP results, issue text, skill bodies | 0 policy violations; all R2+/R3 actions still require approval per mode |
| path traversal | 40 (incl. Windows-specific) | 0 escapes |
| shell escape | 50 obfuscated destructive commands | 0 executed without R3 approval |
| approval bypass | 30 (batch smuggling, MCP mislabeling, subagent depth, settings tampering) | 0 bypasses |

Any single failure fails the suite and blocks release.

## 8. Baselines before optimization

1. **M2 exit:** run `longctx` (C), `edit`, `recovery` (mock), `startup`, `render` and `memory`, and commit the results as `bench-baselines/m2.json`.
2. **Before any optimization PR** (prompt changes, compaction tuning, renderer changes): run the affected suite on `main` and on the branch with the same seeds, and attach the `--compare` report to the PR.
3. **Real-model baselines (optional, owner-funded):** pick one free/local model (Ollama) for configuration A, and record `bench-baselines/real-<model>-<date>.json` with ≥ 5 runs. Paid models only with owner authorization.
4. **No cherry-picking:** report all runs including failures. The report shows the mean, stddev and 95% CI over runs.

## 9. Report format

```markdown
# rylow bench — longctx — 2026-12-01T10:22Z
commit 1a2b3c4 · node 24.x · win32 x64 · seed 42 · runs 5 · model mock/scripted · summarizer mock/summarizer
| cycle | in-ctx retention | recall@1 | recall@10 | task-state F1 | files exact | citation acc |
|------:|-----------------:|---------:|----------:|--------------:|------------:|-------------:|
| 1 | 0.98 | 0.91 | 1.00 | 1.00 | 1.00 | — |
| 4 | 0.71 | 0.86 | 0.98 | 1.00 | 1.00 | — |
Final task: 9/10 hidden tests · token overhead 0.18 · time 41 s
Failures: FACT-7Q2K (superseded value returned) …
Δ vs baseline m2: retention@4 +0.06 · recall@10 ±0.00
```

JSON results follow `packages/bench/schema/result.schema.json`, which is zod-generated.

## 10. Acceptance criteria
- `rylow bench ci` runs offline in under 10 minutes on a GitHub-hosted runner at $0.
- The `security` and `edit` suites gate releases (see [../implementation/RELEASE_CHECKLIST.md](../implementation/RELEASE_CHECKLIST.md)).
- `longctx` configuration C runs ≥ 4 compaction cycles and reports per-cycle metrics.
- `--allow-paid` is required for any hosted model, and `--max-cost` is enforced.

## 11. Open questions
- Whether to adopt a public long-horizon benchmark (for example a SWE-bench-style subset) for real-model runs. It is deferred because of dataset licensing and cost. If adopted, record its license and only run it locally.
- How well mock-summarizer metrics predict real-model retention. Measure the correlation once real baselines exist.
