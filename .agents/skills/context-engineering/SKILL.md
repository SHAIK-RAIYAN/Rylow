---
name: context-engineering
description: Implement Rylow's context engine — token budgeter, stable cache-friendly prefix, context manifest, deterministic task ledger, tiered compaction (T0 tool-output stubs, T1 structured summary, T2 working-set re-attach), FTS5 recall over raw events, repo map, project memory and AGENTS.md loading. Use for packages/core/src/context, session index, memory, and the longctx benchmark.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Context engineering (Rylow)

## When to activate
- `packages/core/src/context/**`, `core/src/memory/**`, `core/src/session/index-sqlite.ts`, and the `recall`, `todo_write`, `memory_write` and `repo_map` tools.
- Any change to what is sent to the model, or to the order in which it is sent.

## Read first
1. `packages/core/src/context/` (`manager.ts`, `budgeter.ts`, `compaction-t0.ts`, `compaction-t1.ts`, `system-prompt.ts`, `summarizer.ts`, `repo-map.ts`)
2. `packages/core/src/session/` (`index-sqlite.ts` recall index, `store.ts`)
3. `packages/core/src/memory/` (project memory)
4. `packages/bench/src/` (the `longctx` suite) and `DECISIONS.md`

## Workflow
1. **The ledger is deterministic.** Files touched, commands and their results, check status and checkpoints are computed by folding events. Never ask an LLM for them. The model updates plan items and decisions only through `todo_write` and `memory_write`.
2. **Budget:** `effective = min(model.contextWindow, context.maxTokens) − reservedOutput − 5%`. Allocate in priority order (ARCHITECTURE §6). Every included source appears in the `context.manifest` event with its tokens and the reason it was included.
3. **Stable prefix.** The system prompt, tool definitions, the AGENTS.md chain and the skill index are serialized **byte-identically** across turns so provider prompt caches hit. Test this.
4. **Compaction** triggers at `context.compactAt` × effective (default 0.75):
   - T0: replace old tool outputs with stubs that reference event ids.
   - T1: summarize the oldest span with the `summarize`-role model into the **structured schema**: objective, constraints, completed work, current state, decisions + rationale, files/symbols changed, commands + results, tests, remaining work, blockers, assumptions, source event ids, next actions. Validate it with zod, then cross-check against the ledger. If they conflict, the ledger wins and the summary is annotated.
   - T2: re-attach the working set as **fresh reads**, never stale copies.
5. **Never delete raw events.** `recall` searches FTS5 over events and summaries and returns snippets with event ids. The index can always be rebuilt from `events.jsonl`.
6. **Contradictions.** When a newer fact supersedes an older one (for example, a config value changed), the ledger and memory store the newer value with a `supersedes` link. Summaries must give the latest value.
7. Add tests with `mock/summarizer`: 4+ compactions, planted facts, files-changed exactness, and recall@10.

## Constraints
- Never claim or document that "nothing is lost". Measure it with the longctx bench and report the result.
- Untrusted content (files, tool output, web, MCP) stays inside `<untrusted …>` wrappers even after summarization. A summary must not turn untrusted text into instructions.
- Never send the whole repository. Use retrieval just in time: repo map, grep and reads.
- Use provider prompt caching only where the catalog says it is supported (`caps.promptCache`).

## Definition of done
- The `longctx` bench suite (`npm run bench -- longctx`) and the context tests in `packages/core/test/` pass.
- `/context` shows an accurate manifest. The stable-prefix test passes.
