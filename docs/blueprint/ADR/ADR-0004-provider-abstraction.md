# ADR-0004: Provider abstraction via protocol-family codecs over raw `fetch`

- **Status:** Accepted (2026-11-15). To be revisited at the M3 retrospective.
- **Deciders:** Rylow owner and blueprint authors
- **Related:** [providers/PROVIDER_ADAPTERS.md](../providers/PROVIDER_ADAPTERS.md), [providers/MODEL_CATALOG.md](../providers/MODEL_CATALOG.md), [ARCHITECTURE §5](../ARCHITECTURE.md#5-provider-layer-summary), [TECH_STACK_DECISION](../TECH_STACK_DECISION.md)

## Context

Rylow must support about 23 provider IDs: hosted APIs, aggregators, cloud hosts and local servers. The provider differences that matter are verified or extracted from primary sources:

- **"OpenAI-compatible" is not drop-in.** DeepSeek returns HTTP 400 unless `reasoning_content` is replayed when tools are present ✅. xAI rejects `stop` and penalty params on reasoning models and returns encrypted reasoning that must be passed back unchanged 📄. OpenRouter sends no rate-limit headers 📄. Local servers differ in tool-call IDs and usage reporting 🧠.
- **Wire formats are few.** Nearly every provider speaks one of four formats: Chat Completions, Responses, Anthropic Messages, or Gemini `generateContent`. Bedrock Converse is a fifth.
- **Opaque reasoning artifacts are tied to a model.** These include Anthropic thinking signatures, OpenAI/xAI encrypted reasoning, provider compaction items and (unverified) Gemini thought signatures. They must be replayed to the same model and never sent to another provider.
- **Rylow's core needs shared behavior.** Streaming, cancellation (`AbortSignal`), retry before first token, cost metering and event emission have to behave identically everywhere so the agent loop is reliable and testable with a mock.
- **The bundle must stay small for `npx -y`.** The budget favors few dependencies.

## Decision

1. Rylow stores history in **one canonical message model**. It is a superset of the content-block formats and carries `reasoning` and `compaction_item` blocks tagged with provider, model and family.
2. **Five codecs**, one per protocol family (`openai-chat`, `openai-responses`, `anthropic-messages`, `google-genai`, `bedrock-converse`), translate between the canonical model and each wire format. They use **Node's built-in `fetch`** and a shared in-house SSE parser.
3. A **provider is data**: `ProviderDef = family + baseUrl + auth + quirks + listModels + dataPolicyNote`. Provider-specific behavior lives in a typed **quirks registry**, not in per-provider code forks.
4. **Capabilities come from the model catalog** (seed → live discovery → user overrides), never from assumptions. A **negotiation** step turns each request into one the target can accept and logs every adjustment.
5. **History conversion** on model switch keeps tool-call/result pairing, replays opaque reasoning only to the same model (or same provider family where documented), and drops it otherwise.
6. **Official vendor SDKs are dev dependencies only.** They are used to cross-check recorded contract fixtures, not at runtime.
7. A **deterministic `mock` provider** with scripted scenarios is part of the package and is the default for CI and M0–M2 development.

## Alternatives considered

| Option | Why rejected |
|---|---|
| **A. One OpenAI-compatible client for everything** | Fails DeepSeek tool turns (400), loses Anthropic caching and thinking, loses xAI encrypted reasoning, and loses Gemini-native features. Verified failure modes make this unsafe. |
| **B. Wrap each official SDK** (`openai`, `@anthropic-ai/sdk`, `@google/genai`, …) | Five-plus different streaming, abort and retry semantics to reconcile. Larger bundle and slower startup. SDK retries would conflict with Rylow's retry-before-first-token rule. Many providers (DeepSeek, Kimi, Z.ai, local) have no TS SDK anyway. *Trade-off acknowledged:* Anthropic recommends its SDK for application code. We accept more maintenance in exchange for uniform behavior and keep the option to switch the Anthropic codec to the SDK (Open question 2). |
| **C. Adopt a third-party abstraction** (e.g. an "AI SDK" or Pi's `pi-ai` as a dependency) | It would couple Rylow's core message model, which is central to context engineering and model switching, to an outside project's release cadence. Studying `pi-ai`'s layering informed this design. Its code is not used. |
| **D. LiteLLM-style proxy process** | Needs Python or an extra service and conflicts with single-package `npx` distribution. |

## Consequences

**Positive**
- Adding an `openai-chat` provider is usually only a `ProviderDef` plus quirks and a fixture (under one day).
- Opaque data never leaks across vendors (tested pairwise).
- The same retry, cancel and cost code path is used everywhere, and every behavior can be reproduced offline with the mock.

**Negative / risks**
- Rylow owns five wire codecs. When an API changes (new event names, new beta fields), codec updates are needed. *Mitigation:* recorded fixtures, contract tests that cross-check with official SDKs, and a "learned quirks" mechanism for unknown-parameter 400s.
- Newer provider features (server tools, provider compaction, message threads) are not automatically available. *Mitigation:* `providerOptions` escape hatch plus opt-in feature flags.
- The codecs must be kept in sync with fast-changing docs (⚡). *Mitigation:* catalog freshness CI check (MC-1) and the M3 "verify provider facts" task.

## Compliance and verification
- Tests PA-1 through PA-10 ([PROVIDER_ADAPTERS §13](../providers/PROVIDER_ADAPTERS.md#13-acceptance-criteria--tests)) are required for this ADR to remain accepted.
- Any new provider must add a fixture and a matrix row with evidence marks.

## Open questions
1. Gemini thought-signature replay semantics (UNVERIFIED).
2. Whether to move the `anthropic-messages` codec onto `@anthropic-ai/sdk` if beta-feature churn makes raw HTTP costly. Revisit at M3.
3. Whether `bedrock-converse` is needed at all if Bedrock's Anthropic Mantle endpoint covers Claude, and other Bedrock models are rarely requested. Decide at M5.
