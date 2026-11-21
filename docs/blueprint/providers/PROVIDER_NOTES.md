# Provider Notes (per provider)

**Purpose & scope.** One section per provider, covering endpoints, quirks, caveats and links. This replaces the separate per-provider files listed in the original brief (OPENAI.md, ANTHROPIC.md, and so on). Each anchor below matches a provider id from [CANONICAL_SPEC §10](../CANONICAL_SPEC.md#10-model-reference-format). The cross-provider overview is [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md); codec mechanics are in [PROVIDER_ADAPTERS.md](PROVIDER_ADAPTERS.md).
**Research date:** 2026-11-15. Evidence marks: ✅ verified · 📄 primary source, unverified · 🧠 background, needs a check. ⚡ = fast-changing.

**Common acceptance criteria for every provider section.** Each must have:
- a seed or discovery entry;
- a recorded contract fixture covering a text answer, one tool round-trip, a streamed error, and usage reporting (PA-2 in PROVIDER_ADAPTERS §13);
- a `rylow provider test <id>` probe;
- its 🧠 facts either confirmed with a URL and date or removed.

---

## <a id="openai"></a>OpenAI (`openai`)
- **Family:** `openai-responses` (stateless, `store:false`). The Chat Completions fallback is kept for Azure and older deployments.
- **Auth:** `OPENAI_API_KEY`, Bearer 🧠. Sign in with ChatGPT is **partner-gated** ✅ (see [AUTH §3.2](AUTH_AND_CREDENTIALS.md#32-oauth-only-where-2-allows-chatgpt-sign-in-and-openrouter-are-candidates)).
- **Codex-related official workflows:** Codex CLI (Apache-2.0) is OpenAI's own agent. It is a design reference, not an integration. ChatGPT plan usage is available to third-party apps only through the partner program ✅. API-key access to Codex-family models (an example ID seen in docs is `gpt-5.3-codex` 📄) works like any other model.
- **Server-side compaction** (`context_management.compact_threshold`) produces an encrypted item that only OpenAI can read 📄. Rylow's own compaction stays primary.
- **Reasoning:** encrypted reasoning items, replayed only to the same model. 🧠 confirm that the `include: ["reasoning.encrypted_content"]` semantics also apply to OpenAI (they are documented for xAI 📄).
- Docs: https://platform.openai.com/docs (🧠; the Codex docs moved to learn.chatgpt.com ⚡).

## <a id="anthropic"></a>Anthropic Claude (`anthropic`)
- **Family:** `anthropic-messages`. **Auth:** API key only ✅. Subscription OAuth is forbidden, and tokens from Claude Code or `ant` must not be reused.
- **Models (seeded, 2026-11-15):** `claude-opus-5-5` ($4 / $20 per MTok), `claude-sonnet-5-5` ($2 / $10), `claude-haiku-5-5` ($0.10 / $0.50 up to 100K-token prompts), `claude-fable-5-2` ($8 / $40). All have a 1M context window and 128K max output 📄 (Anthropic reference cached 2026-11-03). Use exact IDs with no date suffixes.
- **Quirks (all 📄):**
  - Thinking cannot be disabled on Opus 5.5 or Fable 5.2. Effort goes in `output_config.effort`. Opus 5.5 defaults to `medium`, so Rylow sets effort explicitly.
  - Sampling params return 400 on new models.
  - Forced `tool_choice` returns 400 on Opus 5.5, Sonnet 5.5 and Fable 5.2.
  - No assistant prefill.
  - `stop_reason: "refusal"` comes with `stop_details`. `pause_turn` must be continued.
- **Caching:** `cache_control` ephemeral, up to 4 breakpoints, minimum prefix 512–4096 tokens depending on model. Any byte change in the prefix invalidates the cache. A **mid-conversation `role: "system"` message** in `messages[]` lets Rylow inject reminders without breaking the cached prefix (supported on Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.2 📄). Rylow uses it for ledger refresh notes.
- **Thinking replay:** pass thinking blocks back unchanged. The API drops blocks the current model can't read, without billing them. Preserved thinking enforces append-only history, which is why compaction gets the special rule in [ADAPTERS §7.1](PROVIDER_ADAPTERS.md#71-anthropic-compaction-rule).
- **Provider-native helpers (optional, M3+):** context editing `clear_tool_uses_20250919` (beta) maps to Rylow's T0 tier. Server compaction (`compact-2026-01-12`, beta) is off by default because Rylow's compaction is provider-neutral.
- **Models API:** `GET /v1/models` returns `max_input_tokens`, `max_tokens` and `capabilities`, so it is a good source for the live catalog.
- Docs: https://platform.claude.com/docs · Terms: https://code.claude.com/docs/en/legal-and-compliance ✅

## <a id="google"></a>Google Gemini Developer API (`google`)
- **Family:** `google-genai`, the native `generateContent` API (chosen in ADR-0004 over the OpenAI-compatibility endpoint). **Auth:** API key.
- **Free tier ✅⚡:** Gemini 4 Hydrogen, 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite, 3.1 Flash-Lite and some 2.5 models are "Free of charge". Gemini 4 Carbon, 4 Argon and 3.1 Pro Preview are not free.
- **Free-tier data use ✅:** free-tier prompts and responses are used to improve Google products and may be read by human reviewers. In the EEA, UK and Switzerland the paid terms apply to all use 📄. Rylow requires a blocking acknowledgement before the first send.
- **Limits 📄:** limits apply per Google Cloud project, not per key, and are not guaranteed. Daily request limits reset at midnight Pacific. The free tier has no billing cap. Tier 1 needs billing (cap $250).
- **Changes ⚡📄:**
  - From 2026-12-01, `gemini-2.5-pro` → `gemini-3.8-flash` and `gemini-2.5-flash` → `gemini-3.5-flash-lite`.
  - Gemini 4 Carbon/Argon input price rises $2 → $4 on 2026-12-01.
  - 3.8 Flash input price rises $0.75 → $1.50 on 2027-01-01.
- **Caching:** Gemini 4 Carbon supports implicit caching only 📄. **Search grounding** is not available on the free tier for 3.x Flash models 📄, so Rylow's own `web_search` adapter is used instead.
- **Thought signatures:** 🧠 UNVERIFIED, must be confirmed at M3.
- Docs: https://aistudio.google.com/docs/pricing · Terms: https://aistudio.google.com/docs/terms (effective 2026-03-23 📄)

## <a id="vertex"></a>Google Vertex AI (`vertex`)
- Same `google-genai` codec, using the `{location}-aiplatform` host and ADC Bearer tokens 🧠. Claude on Vertex uses the `anthropic-messages` codec with the bare first-party model ID and no API key 📄. Milestone M5.

## <a id="xai"></a>xAI Grok (`xai`)
- **Base:** `https://api.x.ai/v1` 📄, OpenAI-compatible. The documented examples use the **Responses API**.
- **Reasoning 📄⚡:**
  - `reasoning_effort` low/medium/high(default)/xhigh on grok-4.5 to 4.7. `xhigh` exists only on 4.6+, and 4.5 treats it as high.
  - Reasoning cannot be turned off.
  - Encrypted reasoning comes back via `include: ["reasoning.encrypted_content"]` and is always returned for grok-4.7. It must be passed back unchanged.
  - grok-4.7 exposes only reasoning summaries.
  - Reasoning tokens are billed.
- **Rejects** `presencePenalty`, `frequencyPenalty` and `stop` on reasoning models 📄. These are stripped.
- Docs: https://docs.x.ai/developers/model-capabilities/text/reasoning

## <a id="deepseek"></a>DeepSeek (`deepseek`)
- **Family:** `openai-chat`. An Anthropic-format endpoint is also documented 📄 (`output_config.effort`).
- **Thinking mode (✅/📄):**
  - On by default at effort `high`. The toggle goes in `extra_body`.
  - `reasoning_effort` low/high/max, with mapping minimal→low and medium/xhigh→high.
  - **`reasoning_content` must be replayed for every earlier assistant turn whenever tools are present, or the API returns 400** ✅.
  - `temperature` and penalties are ignored.
- **Model ID seen:** `deepseek-v4-pro` 📄. Verify with list-models.
- Docs: https://api-docs.deepseek.com/guides/thinking_mode/

## <a id="mistral"></a>Mistral (`mistral`)
- **Family:** `openai-chat`. Base `https://api.mistral.ai/v1`. Codestral has its own endpoint, `https://codestral.mistral.ai/v1`, with a separate key 🧠.
- Coding models (Codestral, Devstral) and the free "Experiment" plan and its data terms are all **UNVERIFIED**. Check https://docs.mistral.ai and https://mistral.ai/pricing.
- 🧠 Mistral's tool-call IDs have historically had format constraints (9-character alphanumeric). Confirm this, and if true add a quirk that maps IDs.

## <a id="qwen"></a>Alibaba Qwen / Model Studio (`qwen`)
- **Family:** `openai-chat` via DashScope "compatible-mode" 🧠.
- **Region matters:** international `dashscope-intl.aliyuncs.com`, China `dashscope.aliyuncs.com` 🧠. Keys are region-bound 🧠.
- Qwen Code OAuth or free quota for third-party tools is **UNVERIFIED and not offered**.
- Docs: https://www.alibabacloud.com/help/en/model-studio

## <a id="moonshot"></a>Moonshot Kimi (`moonshot`)
- **Two routes:**
  - Pay-as-you-go Kimi Platform (platform.kimi.ai 📄; base 🧠 `https://api.moonshot.ai/v1`).
  - **Kimi Code membership** coding endpoint: overseas `https://api.kimi.ai/coding/v1` (OpenAI) and `https://api.kimi.ai/coding/` (Anthropic), China `api.kimi.com` 📄⚡.
- Members may use API keys in third-party coding tools. Kimi's docs show setup for Claude Code, OpenCode and Codex 📄.
- **Honest User-Agent required. Faking an official client can suspend membership** 📄.
- **Model IDs on the coding endpoint 📄 (summary-derived, recheck):** `k3.1-pro`, `k3.1-pro-highspeed`, `k3`, `k3-256k`, `kimi-for-coding`, `kimi-for-coding-highspeed`. `k3.1-pro` requires thinking (default max) and rejects disabled thinking.
- Rylow exposes two provider profiles, `moonshot` (platform) and `moonshot` with `profile: "kimi-code"`, so users understand the billing difference.
- Docs: https://www.kimi.com/code/docs/en/ (the third-party page returned 404 during research 📄)

## <a id="zai"></a>Zhipu / Z.ai GLM (`zai`)
- **General API (PAYG):** 🧠 `https://api.z.ai/api/paas/v4`, `openai-chat`.
- **GLM Coding Plan 📄⚡:**
  - Endpoints: coding `https://api.z.ai/api/coding/paas/v4`, Anthropic `https://api.z.ai/api/anthropic`, Responses `https://api.z.ai/api/v1`.
  - Plan quota only applies on the coding endpoint.
  - **Plan use is restricted to an allowlist** (Claude Code, Codex, OpenCode, Pi, Cline, Kilo Code, Roo Code, Crush, Goose, Droid, Cursor, …). **Rylow is not listed.**
  - General agents are supported on a best-effort basis and may be rate-limited.
  - **Decision:** ship the PAYG route only. Show an explanatory note if a user tries to use the coding plan.
- **Example model:** `glm-5.2`, shown with a 1,000,000-token window in the docs example 📄.
- Docs: https://docs.z.ai/devpack/tool/others

## <a id="cohere"></a>Cohere (`cohere`)
- M5. Uses the `openai-chat` compatibility endpoint first 🧠 (`https://api.cohere.ai/compatibility/v1`). Native v2 Chat may follow if tool fidelity requires it. Trial and production key limits are UNVERIFIED.

## <a id="groq"></a>Groq (`groq`)
- `openai-chat` at `https://api.groq.com/openai/v1` 🧠. Very low latency, which makes it a candidate for the `summarize` and `title` roles. Free tier and rate limits are UNVERIFIED (https://console.groq.com/docs/rate-limits).

## <a id="together"></a>Together AI (`together`) · <a id="fireworks"></a>Fireworks AI (`fireworks`) · <a id="cerebras"></a>Cerebras (`cerebras`)
- All `openai-chat` 🧠. They host open-weight models, and tool-call support varies by model, so Rylow probes each one. Milestone M5. Pricing and free credits are UNVERIFIED.

## <a id="openrouter"></a>OpenRouter (`openrouter`)
- `openai-chat`, base `https://openrouter.ai/api/v1`.
- **`:free` models 📄⚡:** 20 requests/min; 50 requests/day if you have bought fewer than 10 credits, 1,000/day at 10 or more. A negative balance blocks free models. BYOK requests don't count toward the free limit. Extra accounts or keys don't raise limits.
- `GET /api/v1/key` returns `limit_remaining` and `free_model_daily_requests{used,limit,remaining}` 📄. Rylow shows this in `/cost`.
- No `X-RateLimit-*` headers on success, so Rylow uses backoff 📄.
- **Model refs** keep the vendor path: `openrouter/<vendor>/<model>`. Show the upstream provider whenever the API returns it 🧠.
- **M1 candidate:** with Ollama, this is the zero-cost way to test real hosted models.
- Docs: https://openrouter.ai/docs/api/reference/limits

## <a id="bedrock"></a>AWS Bedrock (`bedrock`)
- M5. Converse API with SigV4 🧠. For Claude, use the Anthropic **Mantle** Messages-compatible endpoint and `anthropic.`-prefixed model IDs 📄, which keeps the `anthropic-messages` codec. Credentials come from the AWS chain and are never stored by Rylow.

## <a id="azure"></a>Azure AI Foundry (`azure`)
- M5. OpenAI-style deployments (deployment name, not model ID) 🧠. Claude on Foundry is billed at Anthropic first-party rates through Microsoft Marketplace 📄. Auth is an `api-key` header or an Entra ID token.

## <a id="ollama"></a>Ollama (`ollama`)
- **Default** `http://localhost:11434`, or `OLLAMA_HOST`.
- **Endpoints:**
  - native `/api/chat`, `/api/tags` (discovery) 🧠
  - OpenAI-compatible `/v1` (Rylow's default, `openai-chat`)
  - **Anthropic-compatible `/v1/messages`** 📄
- **Anthropic-compatible endpoint limitations 📄:**
  - Partial support: messages, streaming, system, multi-turn, vision, tools, tool results, extended thinking.
  - No `count_tokens`, `tool_choice`, metadata, prompt caching, Batches, citations, PDFs or SSE error events.
  - Images must be base64.
  - `budget_tokens` is accepted but not enforced.
- **Auth:** none locally (placeholder key `ollama`). Hosted `https://ollama.com` requires `OLLAMA_API_KEY` as Bearer, not `x-api-key` alone 📄.
- **M1 provider.** Recommend coding models with tool support in onboarding, and probe tool support per model.
- Docs: https://docs.ollama.com/api/anthropic-compatibility

## <a id="llamacpp"></a>llama.cpp server (`llamacpp`) · <a id="vllm"></a>vLLM (`vllm`) · <a id="lmstudio"></a>LM Studio (`lmstudio`)
- All `openai-chat` presets with default ports 8080, 8000 and 1234 🧠.
- Tool calling depends on server flags or chat templates 🧠: llama.cpp `--jinja`, vLLM `--enable-auto-tool-choice --tool-call-parser …`. `rylow provider test` detects the case where tools are unsupported and prints the documented flag to enable them.
- Quirks are likely: `toolCallIdsMissing`, `streamUsage:false`.

## <a id="custom"></a>Custom endpoints (`custom-<name>`)
- The user chooses any family, base URL, auth header and model list ([MODEL_CATALOG §6](MODEL_CATALOG.md#6-user-defined-models)).
- Non-TLS remote hosts are refused unless the host is on a loopback or private range and explicitly allowed ([ADAPTERS §11](PROVIDER_ADAPTERS.md#11-failure-modes--security-considerations)).

## <a id="mock"></a>Mock (`mock`)
- A deterministic scripted provider for development, CI and benchmarks. Spec: [PROVIDER_ADAPTERS §10](PROVIDER_ADAPTERS.md#10-mock-provider).

---

## Failure modes, dependencies, open questions
- **Failure modes and security:** see the matrix §5, the adapters §11 and the auth §7.
- **Dependencies:** none per provider. All providers share the codecs.
- **Open questions:** each 🧠 item above is a task in [implementation/TASK_BREAKDOWN](../implementation/TASK_BREAKDOWN.md) under "M3: verify provider facts". The biggest unknowns are:
  - free tiers other than Gemini and OpenRouter;
  - Gemini thought signatures;
  - Mistral tool-ID constraints;
  - Qwen region and auth details.
