# Performance Budgets

**Purpose.** Give numeric targets for responsiveness and resource use, define how each is measured, and say how CI prevents regressions.
**Measured by:** `rylow bench startup|render|memory` (see [BENCHMARKS.md](BENCHMARKS.md)) plus the micro-benchmarks in `packages/bench/micro/`.
**Reference machine (for absolute numbers):** a GitHub-hosted `ubuntu-latest` runner. Windows and macOS runners are reported but gated at 1.5× the Linux budget, because their runner performance varies.

---

## 1. Budgets

| # | Metric | Budget (p95 unless noted) | Hard fail | How measured |
|---|---|---|---|---|
| P1 | `rylow --version` | ≤ 150 ms | > 250 ms | 30 spawns, wall clock; the `--version` path must not import the TUI, providers, or sqlite |
| P2 | Cold start to first interactive frame | ≤ 300 ms | > 500 ms | spawn → first `CSI ?2026l` on TTY pipe |
| P3 | Warm start (second run) to first frame | ≤ 200 ms | > 350 ms | same |
| P4 | Keypress → echo in composer | ≤ 16 ms | > 33 ms | scripted keystrokes, timestamped output |
| P5 | Frame time during streaming (400 deltas/s) | p95 ≤ 16 ms, p99 ≤ 33 ms | p95 > 25 ms | `render` suite |
| P6 | Bytes written per streamed token (amortized) | ≤ 200 B | > 500 B | `render` suite |
| P7 | Idle CPU (no streaming, cursor blink off) | ≤ 0.5% of one core | > 2% | 60 s sample |
| P8 | Memory at 10k-event session | RSS ≤ 250 MB | > 400 MB | `memory` suite |
| P9 | Heap growth slope after GC | ≤ 1 KB/event | > 5 KB/event | `memory` suite |
| P10 | Session resume (10k events) to interactive | ≤ 1.5 s | > 3 s | fold `events.jsonl` + render last screen |
| P11 | Repo map, 5k-file repo (tree-sitter, first build) | ≤ 10 s | > 20 s | `polyglot` large-synthetic 5k |
| P12 | Repo map incremental refresh (10 changed files) | ≤ 300 ms | > 1 s | |
| P13 | `grep` over 5k-file repo (ripgrep present) | ≤ 300 ms | > 1 s | literal pattern |
| P14 | `grep` JS fallback over 5k files | ≤ 2 s | > 5 s | |
| P15 | Context packet assembly (128k budget) | ≤ 50 ms | > 150 ms | excludes tokenization of new files |
| P16 | Token estimate for 100k chars | ≤ 10 ms | > 30 ms | heuristic estimator; exact tokenizers only where shipped |
| P17 | FTS5 `recall` over 1M-token session | ≤ 100 ms | > 500 ms | top-10 query |
| P18 | Tool dispatch overhead (validate + policy + audit) | ≤ 5 ms | > 20 ms | excludes tool runtime |
| P19 | Published package unpacked size (excluding optional deps) | ≤ 10 MB | > 15 MB | `npm pack --dry-run --json` |
| P20 | Install time `npm i -g` (warm npm cache) | ≤ 15 s | > 30 s | platform workflow |
| P21 | Event append latency (buffered) | ≤ 1 ms | > 5 ms | |
| P22 | fsync'd event append (turn/tool completion) | ≤ 20 ms on SSD | > 100 ms | |

The model's own latency (time to first token) is **not** part of Rylow's budget. It is reported separately by provider in `/cost` and in the benchmarks.

## 2. Design rules that make the budgets achievable

1. **Lazy imports.** `cli.ts` parses arguments first and dynamically imports only what the command needs. Shiki, tree-sitter, sqlite, the MCP SDK, the LSP client and provider codecs all load on first use.
2. **Shiki lazy:** highlighting starts after the first frame. Until it finishes, code blocks render unhighlighted and are re-rendered in place.
3. **Render loop:** coalesce updates to ≤ 60 fps, use a single write per frame wrapped in synchronized output, and redraw only lines that changed (see [../tui/TUI_ARCHITECTURE.md](../tui/TUI_ARCHITECTURE.md)).
4. **No synchronous filesystem walks on the main path.** The repo-map build runs in the background in chunks and yields every 8 ms. Moving it to a worker thread is an M6 option if P4/P5 regress.
5. **Streaming deltas are not persisted** (`assistant.delta`, `tool.output.delta`). Only the final messages are persisted.
6. **Event fold caching:** the session store keeps a snapshot (`state.json`) every 500 events, so resume folds only the tail.
7. **Bounded buffers:** cap captured process output in memory at 1 MB per process (ring buffer). Spill the rest to an artifact file and keep a reference. What reaches the model is separately capped by `tools.maxOutputBytes` (default 30 000 bytes, overridable via `shell.maxOutputBytes` / `mcp.maxOutputBytes`).

## 3. CI regression gates

- **Per PR (Linux):** P1, P2 and P19 are checked by `npm run perf:quick` (≈ 60 s). The check fails at the **hard-fail** threshold, or on a regression of more than 20% from `bench-baselines/main.json` even when still within budget, unless the PR carries the `perf-accepted` label with a justification.
- **Nightly, all OS:** the full `startup`, `render` and `memory` suites run. Windows and macOS are gated at 1.5× the budgets. Results are appended to the `bench-history` branch (JSON only) for trend charts.
- **Release:** every P-metric must be within budget on Linux, and within 1.5× on Windows and macOS.

## 4. Measurement hygiene
- Run benchmarks with `NODE_ENV=production` on the built `dist/` bundle, never through `tsx`/ts-node.
- Discard the first run as warm-up, except for the cold-start metric.
- Report the CPU model and core count. Never compare numbers across different runner types.
- A budget change is an ADR-level decision: update this file and add a note to `DECISIONS.md` in the implementation repo.

## 5. Open questions
- What startup cost Bun adds or saves compared with Node. It will be measured in S2, and Bun is not gated before 1.0.
- How large the WASM grammar files are. If they push the package past P19, grammars should be fetched on demand into `~/.rylow/cache/grammars/` (default plan) rather than bundled.
