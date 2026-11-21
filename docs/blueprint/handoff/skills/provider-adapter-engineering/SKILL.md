---
name: provider-adapter-engineering
description: Implement or change LLM provider support in packages/ai — the five protocol-family codecs (openai-chat, openai-responses, anthropic-messages, google-genai, bedrock-converse), provider definitions with quirks, SSE streaming, reasoning replay rules, model catalog with verifiedAt dates, usage and cost. Use when adding a provider, fixing a codec, or touching auth headers, catalog, or cost math.
license: Apache-2.0
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Provider adapter engineering (Rylow)

## When to activate
- `packages/ai/**`: codecs, providers, catalog, retry, usage and effort.
- Any provider-specific bug, such as an HTTP 400 that mentions a parameter or reasoning.

## Read first
1. `docs/blueprint/providers/PROVIDER_ADAPTERS.md` (normalized types, codecs, quirks)
2. `docs/blueprint/providers/PROVIDER_MATRIX.md` (per-provider facts with asOf dates)
3. `docs/blueprint/providers/AUTH_AND_CREDENTIALS.md` (what auth is permitted)
4. `docs/blueprint/providers/MODEL_CATALOG.md`
5. `docs/blueprint/quality/TEST_STRATEGY.md` §4 (contract fixtures)

## Workflow
1. Identify the **protocol family**. Most vendors use `openai-chat`. A new provider is usually a `ProviderDef` (base URL, auth, quirks, list-models) and not a new codec.
2. Find the official docs page for every behavior you encode. Put its URL in the fixture `meta.docs` and in a code comment. If you cannot find docs, mark the behavior `UNVERIFIED` and log it in `KNOWN_ISSUES.md`.
3. Write contract fixtures **first**, covering all required cases: text, tools, parallel tools, tool result round trip, reasoning, reasoning replay, usage with cache, 429, 400 repair, overflow, and disconnect.
4. Implement the codec mapping canonical ↔ wire. Known quirks, each checked 2026-11-15:
   - **DeepSeek** thinking mode: `reasoning_content` must be replayed on all prior assistant turns when tools are present, otherwise HTTP 400. Sampling parameters are ignored. (https://api-docs.deepseek.com/guides/thinking_mode/)
   - **xAI** reasoning models reject `stop`, `presencePenalty` and `frequencyPenalty`, so strip them. Encrypted reasoning is returned through Responses `include: ["reasoning.encrypted_content"]` and must be passed back unchanged. (https://docs.x.ai/developers/model-capabilities/text/reasoning)
   - **OpenAI Responses**: encrypted reasoning items and opaque compaction items are provider-specific. Replay them only to the same model.
   - **Ollama** `/v1/messages` (Anthropic-compatible) lacks `tool_choice`, prompt caching and count_tokens. The local server ignores the API key. (https://docs.ollama.com/api/anthropic-compatibility)
   - **Kimi** coding endpoint: send Rylow's honest User-Agent. Never impersonate another client.
5. Map opaque reasoning into the canonical `reasoning` block with `provider` + `model`. On a model or provider switch, drop it and add a short note. Never drop tool_call/tool_result pairs.
6. Map errors onto the taxonomy (`PROVIDER_RETRYABLE`, `PROVIDER_AUTH`, `PROVIDER_REQUEST`, `CONTEXT_OVERFLOW`). Honor `retry-after`.
7. Catalog entries need `verifiedAt` and `source`. Never mark a model free without a primary source and `asOf`. Never hard-code a "latest" list. Refresh from list-models endpoints.

## Constraints
- No vendor SDK as a runtime dependency. Use them only in devDependencies for contract cross-checks.
- No live API calls in tests. Recording real fixtures requires `RYLOW_ALLOW_PAID=1` and owner authorization.
- Auth: API keys everywhere. No subscription or OAuth flow unless AUTH_AND_CREDENTIALS marks it permitted. **Never** implement Claude.ai subscription login.
- Keys are passed in headers only, never in URLs or logs. Redact them in fixtures.

## Definition of done
- All contract fixtures pass offline. `rylow provider test <id>` documents how the user can run a live check with their own key.
- The PROVIDER_MATRIX row has been updated with the `asOf` date.
