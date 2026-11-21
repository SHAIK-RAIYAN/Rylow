# Provider Matrix

**Purpose & scope.** One place to compare every provider Rylow plans to support, listed in [CANONICAL_SPEC §10](../CANONICAL_SPEC.md#10-model-reference-format). It covers the wire protocol, authentication, whether third-party CLI login is allowed, capabilities, free-tier status, data-use notes, and the milestone in which each provider is implemented. Design details are in [PROVIDER_ADAPTERS.md](PROVIDER_ADAPTERS.md). Per-provider notes are in [PROVIDER_NOTES.md](PROVIDER_NOTES.md). Login rules are in [AUTH_AND_CREDENTIALS.md](AUTH_AND_CREDENTIALS.md).

**Research date:** 2026-11-15. ⚡ **Everything in this file changes fast.** The catalog refresh ([MODEL_CATALOG.md](MODEL_CATALOG.md)) and `rylow provider test <id>` take precedence over this table at runtime.

### Evidence legend (applies to every cell)

| Mark | Meaning |
|---|---|
| ✅ | **Verified.** Survived the 3-vote adversarial check in the research workflow (`research/raw/pass1-result.json`, `pass2-result.json`). |
| 📄 | **Extracted from a primary source but not adversarially verified.** Quoted from an official page fetched 2026-11-15 (see `research/raw/*-journal.jsonl`). |
| 🧠 | **Background knowledge; needs a check.** Not confirmed in this research. Must be checked against the linked official docs before implementation (M0/M3 task "verify provider facts"). |
| ❓ | Unknown or not researched. |

Login status values: **supported** (documented for third-party apps), **unsupported** (forbidden or not offered), **partner-gated** (needs provider approval or a client ID), **allowlist** (only named tools may use it), **n/a** (local or no login).

---

## 1. Hosted first-party providers

| Provider id | Family | Base URL | Auth | 3rd-party CLI subscription/OAuth login | List models | Stream | Tools | Parallel tools | Structured output | Vision | Prompt caching | Reasoning control | Free tier | Data-use note | Milestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `openai` | `openai-responses` (chat fallback) | `https://api.openai.com/v1` 🧠 | API key, Bearer 🧠 | **partner-gated**: "Sign in with ChatGPT" needs a requested client ID ✅ | `GET /models` 🧠 | ✅🧠 | yes 🧠 | yes 🧠 | JSON schema 🧠 | yes 🧠 | automatic 🧠; server-side **compaction** via `context_management.compact_threshold` 📄 | `reasoning.effort` 🧠 | none known: UNVERIFIED, check https://openai.com/api/pricing | API data-use policy: check https://openai.com/policies 🧠 | M3 |
| `anthropic` | `anthropic-messages` | `https://api.anthropic.com/v1` 🧠 | `x-api-key` + `anthropic-version` 🧠 | **unsupported**: Claude.ai OAuth or subscription use by third-party apps is forbidden ✅ | `GET /v1/models` returns `max_input_tokens`, `max_tokens`, `capabilities` 📄 | yes | yes | yes (default on) 📄 | `output_config.format`, `strict: true` tools 📄 | yes | explicit `cache_control`, max 4 breakpoints, model-dependent minimum prefix of 512–4096 tokens 📄 | `output_config.effort` low/medium/high/xhigh/max 📄; thinking cannot be disabled on Opus 5.5 / Fable 5.2 📄 | none: UNVERIFIED, check https://www.anthropic.com/pricing | Commercial terms 🧠 | M3 |
| `google` | `google-genai` | `https://generativelanguage.googleapis.com/v1beta` 🧠 | API key (`x-goog-api-key`) 🧠 | API key only. Google-account login in Google's own CLIs is not a documented third-party route ❓ | `GET /models` 🧠 | yes 🧠 | yes 🧠 | yes 🧠 | `responseSchema` 🧠 | yes 🧠 | implicit + explicit; Gemini 4 Carbon is implicit only 📄 | thinking budget/level 🧠 | **VERIFIED free tier** on several non-frontier models ✅ (see §4) | **Free-tier prompts and responses are used to improve Google products and may be human-reviewed** ✅. EEA/UK/CH: paid-service terms apply to all use 📄 | M3 |
| `vertex` | `google-genai` | `https://{location}-aiplatform.googleapis.com/v1` 🧠 | GCP ADC (OAuth2 service/user credentials) 🧠 | supported via GCP identity (cloud IAM, not a consumer subscription) 🧠 | publisher models API 🧠 | yes | yes | yes | yes | yes | yes 🧠 | as Gemini 🧠 | GCP trial credits only 🧠 | GCP data terms 🧠 | M5 |
| `xai` | `openai-responses` (chat compatible) | `https://api.x.ai/v1` 📄 | Bearer API key 🧠 | ❓ not researched; treat as API key only | `GET /models` 🧠 | yes; `response.reasoning_text.delta` / `response.reasoning_summary_text.delta` 📄 | yes 🧠 | ❓ | ❓ | ❓ | ❓ | `reasoning_effort` low/medium/high/xhigh on grok-4.5 to 4.7; xhigh only on ≥4.6; reasoning cannot be turned off 📄 | UNVERIFIED, check https://docs.x.ai | reasoning tokens are billed 📄 | M3 |
| `deepseek` | `openai-chat` (Anthropic format also offered 📄) | `https://api.deepseek.com` 🧠 | Bearer API key 🧠 | ❓ API key only | `GET /models` 🧠 | yes | yes, thinking mode supports tools 📄 | ❓ | JSON mode 🧠 | ❓ | automatic context cache 🧠 | `reasoning_effort` low/high/max; thinking on by default at `high`; toggle via `extra_body` 📄 | UNVERIFIED, check https://api-docs.deepseek.com | ❓ check terms | M3 |
| `mistral` | `openai-chat` | `https://api.mistral.ai/v1`; Codestral at `https://codestral.mistral.ai/v1` 🧠 | Bearer API key 🧠 | ❓ | `GET /models` 🧠 | yes 🧠 | yes 🧠 | yes 🧠 | JSON schema 🧠 | some models 🧠 | ❓ | some reasoning models 🧠 | "Experiment" free plan: UNVERIFIED, check https://mistral.ai/pricing | free plan may use data for training 🧠 (check) | M3 |
| `qwen` | `openai-chat` | Intl: `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`; CN: `https://dashscope.aliyuncs.com/compatible-mode/v1` 🧠 | Bearer API key (`DASHSCOPE_API_KEY`) 🧠 | Qwen Code OAuth for third parties: UNVERIFIED, so **unsupported until confirmed** | ❓ | yes 🧠 | yes 🧠 | ❓ | ❓ | VL models 🧠 | ❓ | thinking toggle 🧠 | new-user free quota: UNVERIFIED, check https://www.alibabacloud.com/help/en/model-studio | region-dependent 🧠 | M3 |
| `moonshot` | `openai-chat` (Anthropic-compatible coding endpoint also offered) | Platform: `https://api.moonshot.ai/v1` 🧠. **Kimi Code** coding endpoint: overseas `https://api.kimi.ai/coding/v1`, CN `https://api.kimi.com/coding/v1` 📄 | Bearer API key | **supported (API key)**: Kimi Code members may create API keys for third-party coding tools. The client must send an honest User-Agent; spoofing an official client is a violation 📄 | ❓ | yes 📄 | yes 📄 | ❓ | ❓ | ❓ | ❓ | `k3.1-pro` requires thinking (default max) 📄 | No. Membership is paid; PAYG on platform.kimi.ai 📄 | ❓ | M3 |
| `zai` | `openai-chat` (Anthropic and Responses endpoints also offered) | General: `https://api.z.ai/api/paas/v4` 🧠. Coding Plan: `https://api.z.ai/api/coding/paas/v4`, Anthropic `https://api.z.ai/api/anthropic` 📄 | Bearer API key | **allowlist**: GLM Coding Plan is limited to listed tools; **Rylow is not listed** 📄. Use the pay-as-you-go API instead | ❓ | yes 🧠 | yes 🧠 | ❓ | ❓ | ❓ | ❓ | thinking toggle 🧠 | UNVERIFIED | ❓ | M3 (PAYG only) |
| `cohere` | `openai-chat` via compatibility endpoint (native v2 later) | `https://api.cohere.ai/compatibility/v1` 🧠 | Bearer API key | ❓ | ❓ | 🧠 | 🧠 | ❓ | ❓ | ❓ | ❓ | ❓ | trial keys rate-limited: UNVERIFIED | ❓ | M5 |

## 2. Inference hosts and aggregators

| Provider id | Family | Base URL | Auth | List models | Notes | Free tier | Milestone |
|---|---|---|---|---|---|---|---|
| `groq` | `openai-chat` | `https://api.groq.com/openai/v1` 🧠 | Bearer 🧠 | `GET /models` 🧠 | Very fast; tool support varies by model 🧠 | Free tier: UNVERIFIED, check https://console.groq.com/docs/rate-limits | M3 |
| `together` | `openai-chat` | `https://api.together.xyz/v1` 🧠 | Bearer 🧠 | `GET /models` 🧠 | Open-weight models | UNVERIFIED | M5 |
| `fireworks` | `openai-chat` | `https://api.fireworks.ai/inference/v1` 🧠 | Bearer 🧠 | `GET /models` 🧠 | | UNVERIFIED | M5 |
| `cerebras` | `openai-chat` | `https://api.cerebras.ai/v1` 🧠 | Bearer 🧠 | 🧠 | | UNVERIFIED | M5 |
| `openrouter` | `openai-chat` | `https://openrouter.ai/api/v1` 📄 | Bearer 🧠 | `GET /models` 🧠; key status at `GET /api/v1/key` returns `limit_remaining`, `free_model_daily_requests{used,limit,remaining}` 📄 | Aggregator. Show the upstream provider and price. No `X-RateLimit-*` headers on success, so use backoff 📄. Extra accounts do not raise limits 📄 | **VERIFIED-PRIMARY 📄**: `:free` variants allow 20 req/min and **50 req/day** (under 10 credits bought) or **1,000 req/day** (10 or more credits bought). A negative balance blocks free models. BYOK does not count toward the free counter ⚡ | **M1** (cheapest zero-cost real-model test path besides Ollama) |
| `bedrock` | `bedrock-converse` (Claude also via Anthropic "Mantle" Messages endpoint 📄) | `https://bedrock-runtime.{region}.amazonaws.com` 🧠 | AWS SigV4 / IAM 🧠 | `ListFoundationModels` 🧠 | Claude model IDs take an `anthropic.` prefix 📄 | none | M5 |
| `azure` | `openai-responses` / `openai-chat` | `https://{resource}.openai.azure.com/openai/v1` 🧠 (Foundry endpoints vary) | `api-key` header or Entra ID 🧠 | deployments API 🧠 | Deployment name, not model id. Claude on Foundry is billed at first-party rates 📄 | none | M5 |

## 3. Local inference (always free; no data leaves the machine)

| Provider id | Family | Default base URL | Auth | List models | Tools | Notes | Milestone |
|---|---|---|---|---|---|---|---|
| `ollama` | `openai-chat` (`/v1`); native `/api/chat`; **Anthropic-compatible `/v1/messages`** 📄 | `http://localhost:11434` (`OLLAMA_HOST`) | none locally (send placeholder `ollama`) 📄. Hosted `https://ollama.com` needs `OLLAMA_API_KEY` as Bearer 📄 | `GET /api/tags` 🧠 | yes 📄 | The Anthropic-compatible endpoint lacks `count_tokens`, `tool_choice`, prompt caching, batches, and streamed error events. Images must be base64. `budget_tokens` is accepted but not enforced 📄 | **M1** |
| `llamacpp` | `openai-chat` | `http://localhost:8080/v1` 🧠 | optional `--api-key` 🧠 | `GET /v1/models` 🧠 | needs `--jinja` / tool-capable template 🧠 | | M3 |
| `vllm` | `openai-chat` | `http://localhost:8000/v1` 🧠 | optional 🧠 | `GET /v1/models` 🧠 | needs tool-call parser flags 🧠 | | M3 |
| `lmstudio` | `openai-chat` | `http://localhost:1234/v1` 🧠 | none 🧠 | `GET /v1/models` 🧠 | model-dependent 🧠 | | M3 |
| `custom-<name>` | any family (user-chosen) | user | user (`apiKeyEnv` or keychain) | optional | probed by `rylow provider test` | Any OpenAI- or Anthropic-compatible endpoint | **M1** |
| `mock` | n/a (in-process) | n/a | none | scripted | scripted | Deterministic test provider ([PROVIDER_ADAPTERS §10](PROVIDER_ADAPTERS.md#10-mock-provider)) | **M0** |

## 4. Free-access summary (what Rylow may honestly advertise)

| Route | Status | What Rylow must show the user |
|---|---|---|
| **Local models** (Ollama, llama.cpp, vLLM, LM Studio) | Free and verified by nature | Hardware needs; quality varies by model |
| **Gemini Developer API free tier** | ✅ Exists for Gemini 4 Hydrogen, 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite, 3.1 Flash-Lite and some 2.5 models. Not for Gemini 4 Carbon, 4 Argon or 3.1 Pro Preview ✅⚡ | **Blocking notice before the first send:** free-tier content may be used to improve Google products and may be read by human reviewers. Links to the terms. Rate limits apply per project and reset at midnight Pacific. On 2026-12-01, `gemini-2.5-pro` reroutes to `gemini-3.8-flash` 📄⚡ |
| **OpenRouter `:free` models** | 📄 20 rpm; 50 or 1,000 req/day | Live remaining-quota display from `/api/v1/key` |
| **Groq, Mistral, Cerebras, Cohere and other free plans** | UNVERIFIED | Not advertised until verified (M3 task) |
| **Consumer subscriptions** (Claude Pro/Max, ChatGPT Plus, and similar) | Claude **forbidden** ✅. ChatGPT **partner-gated** ✅. Kimi Code membership API keys **allowed** 📄. Z.ai Coding Plan **allowlist excludes Rylow** 📄 | Never offered unless the provider documents permission for Rylow |

## 5. Failure modes & security notes
- **A stale matrix becomes wrong behavior.** At runtime, capabilities come from the catalog, refreshed from list-models endpoints and dated seed entries, never from this document. `rylow provider test` runs a live capability probe (streaming, tools, JSON) with the user's own key and a tiny prompt, after a cost warning.
- **Region endpoints** (Qwen, Moonshot): picking the wrong region gives 401/404. `rylow provider add qwen` asks for the region explicitly.
- **Coding-plan endpoints** (Z.ai, Kimi): plan quota only applies on the coding base URL 📄. Rylow ships Z.ai's coding endpoint *disabled* because Rylow is not on the allowlist.
- **Aggregators** can route to an upstream provider with different data terms. Show the upstream provider when the API reports it.

## 6. Dependencies & licensing
There are no runtime vendor SDKs (per [TECH_STACK_DECISION](../TECH_STACK_DECISION.md)). Contract tests use `openai`, `@anthropic-ai/sdk` and `@google/genai` as dev dependencies (all Apache-2.0).

## 7. Acceptance criteria & tests
- Each provider row has a seed entry in `packages/ai/src/providers/*.ts`, and every 🧠 field is either confirmed (marked with a source URL and date) or left as `unknown` in code.
- `rylow provider list` shows each provider's evidence status and `verifiedAt`.
- The Gemini free-tier data notice and the OpenRouter quota display have snapshot tests.
- No code path offers Claude subscription login. A test greps the build for Anthropic OAuth client identifiers and expects zero matches.

## 8. Open questions
1. Do xAI, Mistral, Qwen, DeepSeek, Groq or Cerebras document official third-party OAuth or subscription routes? Default: API key only.
2. Should Rylow apply for an OpenAI "Sign in with ChatGPT" client ID? This is the owner's decision; see [AUTH_AND_CREDENTIALS §3.2](AUTH_AND_CREDENTIALS.md).
3. Should Rylow ask Z.ai to be added to the GLM Coding Plan allowlist?
4. Gemini: should Rylow use the OpenAI-compatibility endpoint (fewer codecs) or the native `generateContent` API (thought signatures, caching)? Decided: native, per [ADR-0004](../ADR/ADR-0004-provider-abstraction.md).
