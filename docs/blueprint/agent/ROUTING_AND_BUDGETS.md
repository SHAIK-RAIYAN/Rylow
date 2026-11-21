# Model Routing, Fallback and Budgets

**Purpose & scope.** This document covers:
- How Rylow chooses a model for each **role**.
- When it may switch models, both automatically (only with user approval) and on failure (fallback).
- How it meters tokens and cost.
- How budgets cap spend.
- Multi-model comparison (`/review` with several models).
- The tactics that cut token spend.

Code lives in `@rylow/ai` (router, meter, catalog) and `@rylow/core` (budget enforcement in the loop).

---

## 1. Facts & references

| Fact | Source (checked 2026-11-15) | Consequence |
|---|---|---|
| Multi-agent systems use about 15× the tokens of chat. Token usage explains about 80% of performance variance on BrowseComp. | https://www.anthropic.com/engineering/multi-agent-research-system | Subagents have hard budgets and spend is shown per agent. |
| Cognition: a "smart friend" setup (cheap fast primary consulting an expensive advisor) **did not work** with SWE-1.5 as the primary, and was more useful as routing between frontier models. | https://cognition.com/blog/multi-agents-working (secondary/vendor blog; extracted, not adversarially verified) | Rylow does **not** default to a cheap primary with an expensive advisor. Cheap models get *bounded side roles* (summarize, title, explore), not the main coding loop. |
| Prompt caching depends on a stable prefix. Gemini 4 Carbon supports **implicit caching only**. ⚡ | https://aistudio.google.com/docs/pricing (extracted) | Catalog field `promptCache: none\|implicit\|explicit`. Context ordering keeps the prefix stable. |
| OpenRouter `:free` models: 20 req/min; 50 req/day if the account has bought fewer than 10 credits, 1,000/day if it has bought at least 10. `GET /api/v1/key` returns `limit_remaining` and `free_model_daily_requests`. No `X-RateLimit-*` headers on success. ⚡ | https://openrouter.ai/docs/api/reference/limits (extracted) | The quota meter polls `/api/v1/key` for OpenRouter. Backoff is header-less. |
| Gemini rate limits are per Google Cloud project, not per key, and RPD resets at midnight Pacific. ⚡ | https://aistudio.google.com/docs/pricing (extracted) | Quota display labels "per project". The daily counter resets at 00:00 America/Los_Angeles. |
| xAI reasoning models reject `presencePenalty`, `frequencyPenalty`, `stop`. ⚡ | https://docs.x.ai/developers/model-capabilities/text/reasoning (extracted) | The router never sends sampling params a model rejects (codec quirks). |
| DeepSeek thinking mode ignores temperature and penalties. ⚡ | https://api-docs.deepseek.com/guides/thinking_mode/ (verified 3-0) | Cost and quality comparisons must not assume temperature control. |

---

## 2. Roles

| Role | Used for | Default selection | Notes |
|---|---|---|---|
| `main` | The primary loop | `model.main` (required) | |
| `plan` | Plan mode and `/plan` | `model.plan` ?? `main` | A stronger model with higher effort is common |
| `subagent` | `delegate` tasks without an explicit model | `model.subagent` ?? `main` | Per-persona override `agents.personas.<id>.model` |
| `review` | `/review`, review persona, verification critique | `model.review` ?? `main` | Can be a list for multi-model review (§6) |
| `summarize` | Compaction T1, `web_fetch` extraction, subagent result condensing | `model.summarize` ?? cheapest catalog model of the **same provider as `main`** that has `contextWindow ≥ 64k` and `jsonSchema` support, else `main` | Same-provider default avoids sending data to a second vendor without consent |
| `title` | Session titles | `model.title` ?? `summarize` | ≤ 30 output tokens |

All role values are model refs (`provider/model`). `/model <role>` changes one role. `/model` with no argument changes `main`.

---

## 3. Routing

### 3.1 Static routing (default)
Roles map to configured models. Nothing switches automatically.

### 3.2 Suggested routing (`routing.mode = "suggest"`, default)
A local, zero-token classifier labels each user request with a **task class**:

| Class | Heuristics (keywords, request shape, ledger state) | Suggested target |
|---|---|---|
| `question` | interrogative, no edit verbs, < 2 files referenced | `routing.classes.question` (e.g. a fast model) |
| `edit-small` | single file or symbol mentioned, "rename/fix typo/add log" | `routing.classes.edit-small` |
| `feature` | multi-step verbs, several components | `main` at `effort: high` |
| `debug` | stack traces, "fails", "error" in input | `main` at `effort: high` |
| `refactor` | "refactor/restructure/migrate" | `main` + plan mode suggested |
| `review` | "review/audit/security" | `review` role |
| `docs` | "document/README/docstring" | `routing.classes.docs` |

When the suggested model differs from the current one, the TUI shows a one-line chip, for example: *"Suggest `google/gemini-3.8-flash` for this question — est. $0.002 vs $0.04 [Tab accept · Esc keep]"*.
- **Explicit user approval is required for every switch** unless the user chose "Always for this class" (persisted to `routing.autoAccept.<class>=true`).
- In headless mode, suggestions are never applied unless `--routing auto`.

### 3.3 Auto routing (`routing.mode = "auto"`)
Same classifier, but switches without asking, *only among models listed in `routing.allowedModels`*. Every switch emits `model.switched{reason, fromRef, toRef, class}` and shows a status line chip. Off by default.

### 3.4 Constraints the router always enforces
1. The model must support the **capabilities** the request needs: tools (always, for the loop), vision if images are attached, and a context window ≥ projected tokens + reserve.
2. The provider must be in `routing.allowedProviders` (default: every provider the user has credentials for) and not in `privacy.blockedProviders`.
3. **Data-policy gate.** If the target is on a tier whose content may be used for training (catalog `freeTier.dataUsedForTraining=true`, e.g. the Gemini free tier per https://aistudio.google.com/docs/terms, checked 2026-11-15 ⚡), the first send in each project requires an explicit confirmation stored as `privacy.acknowledged.<provider>.<projectId>`. This also applies to fallback.
4. **Switch integrity.** On a switch, provider-opaque reasoning blocks are dropped and replaced with a note. Tool-call/result pairs are kept (ARCHITECTURE §5).
5. **Effort mapping.** If the new model doesn't support the current `effort`, use the nearest supported level and show it. Never send an unsupported parameter.

---

## 4. Fallback

```mermaid
flowchart TD
  Req[Request to model A] --> R{Error class}
  R -->|PROVIDER_RETRYABLE| B[Backoff and retry, max routing.maxRetries]
  B -->|still failing| F{routing.fallback list has an eligible next model?}
  R -->|PROVIDER_AUTH| L[Stop: prompt /login. No fallback, since it could hide a key problem]
  R -->|PROVIDER_REQUEST 400| Q[Codec quirk repair once, then surface]
  R -->|CONTEXT_OVERFLOW| C[Compact T1 and retry once]
  F -->|yes, and policy and data gates pass| N[Switch to model B, emit provider.fallback]
  F -->|no| S[Surface error: retry or pick model]
  N --> Req2[Request to model B]
```

- `routing.fallback`: an ordered list per role, e.g. `{ "main": ["anthropic/claude-sonnet-5-5", "openai/gpt-5.3-codex"] }`. Model IDs are examples only (⚡).
- Retry policy: exponential backoff with full jitter. Base `routing.retryBaseMs` (500), cap 30 s, max `routing.maxRetries` (5). Honour `retry-after` and `retry-after-ms`. On OpenRouter, back off without headers.
- Fallback is **sticky for the turn**. The next turn tries the primary again, unless the error was a quota exhaustion (429 with a daily-quota message), in which case the session stays on the fallback and shows a warning.
- **Cross-provider fallback** requires `routing.allowCrossProviderFallback` (default `true` only between providers the user has configured *and* that pass the data-policy gate). Never fall back to a provider the user hasn't explicitly configured.
- **Mid-stream failure.** If the stream fails after text was emitted but before any tool call ended, discard the partial assistant message (keep it in the log as `error.raised` context) and retry the whole turn. If it fails after a complete tool call was received, keep the complete calls, execute them, and continue.

---

## 5. Metering: tokens, cost, quota

```ts
interface UsageRecord {               // persisted as usage.recorded
  agent: string; role: Role; modelRef: string; requestId?: string;
  inputTokens: number; outputTokens: number; reasoningTokens?: number;
  cacheReadTokens?: number; cacheWriteTokens?: number;
  costUsd: number | null;             // null when price unknown
  costSource: "catalog" | "provider-reported" | "unknown";
  latencyMs: number; ttftMs: number;  // time to first token
  estimated: boolean;                 // true when provider returned no usage (local tokenizer estimate)
}
```

- **Source of truth for tokens:** provider usage fields. When they are missing (some local or OpenAI-compatible servers), estimate with a chars/4 heuristic, mark `estimated: true`, and show "≈".
- **Cost:** catalog entry `pricing` × tokens, with cached-input pricing where reported. Prices carry `asOf` and `source`. If `asOf` is older than 45 days the UI shows "price may be stale". Providers that report cost directly (e.g. OpenRouter usage accounting) take precedence (`costSource: provider-reported`). Local models cost $0.
- **Quota meter (where an API exposes it):** OpenRouter `/api/v1/key`. Other providers: count requests locally against the user-entered `providers.<id>.quota` (RPM/RPD) for display only. Rylow never claims to know a provider's real remaining quota unless an API reports it.
- **Displays:**
  - status line: `ctx 41% · $0.82 · 3 agents`
  - `/cost`: per role, model, agent and day, cache hit rate, projected run cost
  - `rylow sessions show --usage`
- **Model comparison data:** every `usage.recorded` feeds local per-model stats (median TTFT, tokens/s, cost per completed task, check pass rate after the first verify). These are shown in `/model` as "your history" columns. All of this stays local and is never uploaded.

---

## 6. Multi-model review and benchmarking

- `/review [--models a,b,c] [--base <ref>]` runs the review persona in parallel on the same diff, one read-only subagent per model, with no shared context (Cognition reports that clean-context reviewers work better: https://cognition.com/blog/multi-agents-working, extracted).
- Each reviewer returns `{findings:[{severity, file, line, claim, evidence}]}`. The main agent **merges** them: it dedupes by file and line ±3 plus semantic similarity, marks findings that 2 or more models agree on, and verifies each finding by reading the code before presenting it. Unverified findings are labelled as such.
- Cost preview before running: estimated tokens × price per model. Confirmation is needed if the total exceeds `budget.confirmAboveUsd` (default 0.50).
- `rylow bench --models a,b --suite edit` runs the **offline** task suites against real models only with `--allow-paid` and a printed cost estimate. Results go to `~/.rylow/bench/` and feed the "your history" stats. See [quality/BENCHMARKS.md](../quality/BENCHMARKS.md).

---

## 7. Budgets

| Key | Scope | Default | Behaviour at 80% / 100% |
|---|---|---|---|
| `budget.maxTurns` | run | 80 | warn / stop (exit 5) |
| `budget.maxCostUsd` | run | 2.00 | warn / pause: interactive asks "raise to $X?", headless stops |
| `budget.sessionMaxCostUsd` | session | 10.00 | same |
| `budget.dailyMaxCostUsd` | all sessions, local day | null (off) | same; persisted in index.sqlite |
| `budget.providerMaxCostUsd.<id>` | per provider per day | null | same |
| `budget.maxWallClockMs` | run | 3,600,000 | warn / stop |
| `budget.subagentShare` | each subagent | 0.2 of remaining run budget | subagent stops and returns partial result |
| `budget.confirmAboveUsd` | single action (multi-review, bench) | 0.50 | ask before starting |
| `budget.hostedApisEnabled` | global kill-switch | true | false → only local providers (`ollama`, `llamacpp`, `vllm`, `lmstudio`, `mock`) are callable |

- Budgets with unknown prices (`costUsd: null`) count **tokens** against `budget.maxTokens` (run; default 5,000,000) instead, and the UI says so.
- **Pre-flight estimate.** Before each model call, estimate `projectedInput × inPrice + reservedOutput × outPrice`. If that alone would exceed the remaining budget, stop **before** sending.
- `--max-cost <usd>` and `--max-turns <n>` override per run.

---

## 8. Token-saving tactics (all on by default; measured in the benchmark)

1. **Cache-stable prefix ordering:** system prompt → tool definitions (fixed order) → instruction chain → skill index → *then* volatile content. For providers with explicit caching (Anthropic-style), place cache breakpoints after the tools and after the instructions, and rotate a third breakpoint over the ledger snapshot. Implicit-cache providers just benefit from the stable order. Target: cache-read share ≥ 60% of input tokens on long sessions with caching providers (benchmark B-cache).
2. **Tool-output pruning (compaction T0)** before any LLM summarization. Anthropic calls tool-result clearing the "safest lightest touch" form of compaction (https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents, verified).
3. **Cheap summarizer.** The `summarize` role uses a small same-provider model for T1 compaction, `web_fetch` extraction and titles.
4. **Batch and parallel reads** (`read_many`, parallel R0) cut round trips, and each round trip re-sends the context.
5. **Repo map instead of whole files.** `repo_map` and grep first; read ranges, not files. `read_file` defaults to 2,000 lines and the system prompt encourages ranges.
6. **Subagents for exploration only when it pays.** Read-heavy investigation runs in a subagent whose ≤ 1.5k-token summary returns to main, keeping the main context small. It is not used for small tasks, because the 15× cost multiplier applies.
7. **Effort right-sizing.** Suggested routing (§3.2) proposes lower effort for `question` and `edit-small`.
8. **Diff-based re-reads.** After edits, the model gets the edit diff (from tool output) instead of re-reading the file.
9. **Output caps.** `shell`, `git_diff` and `web_fetch` caps, with artifacts for the rest.
10. **Stop early on no-op turns.** If the model replies without tool calls and without any file change, verification is skipped.

---

## 9. Failure modes & security
- **Silent cost blow-up** through a fallback to a pricier model → fallback events show the price delta, and budgets apply across models.
- **Privacy regression** through a fallback to a training-tier provider → data-policy gate (§3.4.3).
- **Routing misclassification** → suggestions only by default; the user stays in control.
- **Stale prices** → `asOf` staleness warning; `rylow model refresh` re-pulls catalogs (pricing comes from the seed catalog, which needs a Rylow release or `catalog.overrides`).
- **Quota exhaustion on free tiers** → a daily-quota 429 makes the fallback sticky and the user is shown the reset time when known (Gemini: midnight Pacific).

## 10. Dependencies & licensing
No third-party dependencies beyond `@rylow/ai` internals. The pricing data in the seed catalog is factual data compiled from public pricing pages, with source URLs and dates recorded per entry.

## 11. Acceptance criteria & tests

| ID | Test | Pass |
|---|---|---|
| RB-1 | Mock provider returns 429 ×3 then 200 | 3 backoffs with jitter within bounds; success; one `usage.recorded` |
| RB-2 | 429 ×6 with a fallback configured | `provider.fallback` emitted; next turn retries primary |
| RB-3 | Fallback target is a training-tier model with no acknowledgement | Blocked; user prompted (interactive) / error (headless) |
| RB-4 | `budget.maxCostUsd=0.01` with a priced mock model | Pre-flight stop before exceeding; exit 5 headless |
| RB-5 | Unknown price | Token budget enforced; UI shows "price unknown" |
| RB-6 | Suggest routing on 20 labelled prompts | ≥ 85% class accuracy; zero automatic switches in `suggest` mode |
| RB-7 | Model switch mid-session (A→B with tool history and reasoning blocks) | Request to B validates against B's codec; no orphan tool results; reasoning replaced by note |
| RB-8 | Cache-ordering snapshot | Prefix bytes identical across 10 consecutive turns when no instructions changed |
| RB-9 | `/review --models a,b` on a seeded-bug diff | Both run in parallel; merged findings deduped; agreement marked |

## 12. Open questions
1. Should the zero-token task classifier be swapped for a tiny LLM call (`title` role) when its accuracy is under 85%? Measure first.
2. Default `budget.maxCostUsd` of $2 per run: right for the owner's zero-budget context, or should it be $0.50? Owner decision. It is configurable either way.
3. Should cost data for subscription-plan routes (e.g. Kimi Code membership API keys) show "$0 marginal" or "plan quota"? Proposal: show "plan" with request counts and no dollar figure.
