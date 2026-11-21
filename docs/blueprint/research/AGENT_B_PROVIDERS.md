# Workstream B: LLM Providers, Models, Free Access and Authentication

**Scope.** Covers official APIs, capabilities, auth routes (API key vs OAuth/subscription), free tiers, and how "OpenAI-compatible" endpoints differ from OpenAI in practice. Providers: OpenAI, Anthropic, Google Gemini, xAI, DeepSeek, Mistral, Qwen, Kimi, GLM, aggregators, cloud hosts, and local runtimes.

**Method.** Findings come from the pass-1 angle "Provider APIs, OAuth/subscription terms, free tiers" and the pass-2 angle "Remaining LLM providers and local runtimes", reorganized here. **No provider API was called; no account was created.** All facts are dated **2026-11-15** and are ⚡ fast-changing.

**Legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking · ❌ refuted.

---

## 1. Authentication policy findings (the most important results)

| Provider | Third-party CLI login with a consumer subscription? | Rylow route | Evidence |
|---|---|---|---|
| **Anthropic** | **Forbidden.** Third parties may not offer Claude.ai login, may not route requests through Free/Pro/Max/Ultra plan credentials, and may not collect or intermediate Claude.ai credentials or session tokens. Anthropic may enforce this without notice. Bundling the *unmodified* Claude Code binary is allowed under Commercial Terms, with each user authenticating themselves, but that is not Rylow's use case. | **API key** (Claude Console) or a supported cloud provider (Bedrock, Vertex) | ✅ B1 |
| **OpenAI** | Only via the **"Sign in with ChatGPT"** partner program. Sign-in and plan usage are separate user-approved permissions. Plan usage is for eligible Go/Plus/Pro/Business plans and draws on existing limits. Listed apps with plan usage: Amp Code, Conductor, Dactyl, Devin, Hermes Agent, Hyperagent, Kilo Code, Lovable (soon), Notion, Vercel, Vorflux, Warp. Open-source integrations (plan usage unspecified): OpenClaw, OpenCode, Pi, T3. Cline is not listed. New apps must use "Request a client ID". | **API key** now; SIWC behind a feature flag **only after** OpenAI issues Rylow a client ID | ✅ B2 |
| **Google Gemini** | Not researched for third-party OAuth. API keys from AI Studio work. Vertex uses Google Cloud ADC. | **API key**; Vertex ADC later | ✅ (pricing/terms) / 🧠 (OAuth) |
| **Moonshot Kimi** | Kimi Code members **may** create API keys (max 5, each shown once) to use membership models in third-party coding tools. They must send an **honest User-Agent**; impersonating an official client is a violation. | API key, with User-Agent `rylow/<version>` | 📄 B10 |
| **Z.ai (GLM)** | GLM Coding Plan use is restricted to an **allowlist** of tools (Claude Code, Codex, OpenCode, Pi, Cline, Kilo Code, Roo Code, Crush, Goose, Droid, Cursor). Rylow is **not** listed. General agents are "best-effort". | Pay-as-you-go API key. **Do not advertise the Coding Plan endpoint** until Z.ai lists Rylow. | 📄 B9 |
| xAI, DeepSeek, Mistral, Qwen, Groq, Together, Fireworks, Cerebras, Cohere, OpenRouter | No subscription-login findings | API key | 🧠 |
| Ollama local | No auth; send placeholder key `ollama`. Hosted `ollama.com` needs `OLLAMA_API_KEY` as Bearer. | None / key | 📄 B11 |

**Consequence for Rylow (normative):** `/login` defaults to API-key entry for every provider. OAuth flows exist only where a provider documents third-party permission *and* Rylow holds its own client ID. Rylow never reads another tool's token store (`~/.codex`, `~/.claude`, browser cookies).

## 2. Free access, verified or extracted

| Option | Status on 2026-11-15 | Caveats | Evidence |
|---|---|---|---|
| **Gemini Developer API free tier** | "Free of charge" for gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash, gemini-3.5-flash-lite, gemini-3.1-flash-lite and some older 2.5 models. **Not free:** gemini-4-carbon, gemini-4-argon, gemini-3.1-pro-preview. | **Free-tier prompts and responses are used to improve Google products and may be read by human reviewers.** EEA/UK/CH: paid data terms apply to all use. Limits are per Cloud project, not guaranteed, and RPD resets at midnight Pacific. Search grounding is not on the free tier for 3.x Flash models. From 2026-12-01, `gemini-2.5-pro` routes to `gemini-3.8-flash` and `gemini-2.5-flash` to `gemini-3.5-flash-lite`, and some prices rise. | ✅ / 📄 B4, B5 |
| **OpenRouter `:free` models** | 20 requests/min; 50/day if lifetime credit purchases are under 10, 1,000/day at 10 or more | Free models stop working when the balance is negative. Inference responses carry no X-RateLimit headers, so back off on errors. Usage is visible via `GET /api/v1/key` (`free_model_daily_requests`). BYOK is not counted. | 📄 B8 |
| **Local models (Ollama, llama.cpp, vLLM, LM Studio)** | Free apart from hardware | Quality and tool-calling reliability vary by model. The Ollama Anthropic-compatible endpoint lacks count_tokens, tool_choice, prompt caching, batches and PDF blocks. | 📄 B11 / 🧠 |
| Groq, Mistral "Experiment", Cerebras, Qwen free quota | **Unverified** | Do not claim them in UI copy until checked | 🧠 |

**Rule:** Rylow shows "free tier" badges only from catalog entries that carry `freeTier.source` and `freeTier.asOf`. Before the first request with workspace content to a provider whose free tier trains on data, Rylow shows a one-time warning that the user must acknowledge.

## 3. How "OpenAI-compatible" actually diverges

| Provider | Divergence | Adapter requirement | Evidence |
|---|---|---|---|
| **DeepSeek** | Thinking mode returns `reasoning_content` beside `content`. **When tools are present, `reasoning_content` from all previous assistant turns must be replayed, or the API returns HTTP 400.** Without tools it is ignored. Thinking is on by default at effort `high`. `reasoning_effort` accepts low/high/max (OpenAI format) or `output_config.effort` (Anthropic format), with documented mapping minimal→low, medium/xhigh→high, ultra→max. The on/off toggle goes in `extra_body`. temperature/presence/frequency penalties are ignored in thinking mode. | Codec quirk `replayReasoningField: "reasoning_content"`; effort mapping table | ✅ / 📄 B6 |
| **xAI** | Base `https://api.x.ai/v1`; docs prefer the Responses API. `reasoning_effort` low/medium/high(default)/xhigh (xhigh on grok-4.6+; grok-4.5 treats xhigh as high). Reasoning cannot be disabled. **Reasoning models reject `presencePenalty`, `frequencyPenalty`, `stop`.** Encrypted reasoning via `include: ["reasoning.encrypted_content"]` (always for grok-4.7) must be passed back unchanged; Chat Completions cannot carry it. | Use the `openai-responses` family; quirk `stripParams`; keep the opaque reasoning item | 📄 B7 |
| **Z.ai GLM** | Coding endpoints: OpenAI Chat `https://api.z.ai/api/coding/paas/v4`, Anthropic `https://api.z.ai/api/anthropic`, Responses `https://api.z.ai/api/v1`. Quota is tied to the coding endpoint. Example model `glm-5.2` with 1,000,000-token window (others 200,000). | Provider presets per endpoint; allowlist caveat | 📄 B9 |
| **Kimi Code** | OpenAI-compatible `https://api.kimi.com/coding/v1` (China) or `https://api.kimi.ai/coding/v1` (overseas); Anthropic-compatible `…/coding/`. Model IDs k3.1-pro, k3.1-pro-highspeed, k3, k3-256k, kimi-for-coding, kimi-for-coding-highspeed (ID list from a summary). `k3.1-pro` requires thinking, defaults to max, and rejects thinking disabled. | Region-selectable base URL; effort mapping that forbids "off" | 📄 B10 |
| **Ollama** | Native `/api/chat`, OpenAI-compatible `/v1`, Anthropic-compatible `/v1/messages`. Images must be base64. Thinking `budget_tokens` is accepted but not enforced. Errors arrive as HTTP status codes, not SSE error events. | Prefer native or OpenAI-compatible; capability flags off for caching and tool_choice | 📄 B11 |
| **OpenAI Responses** | Server-side compaction (`context_management.compact_threshold`) yields an encrypted compaction item; standalone `/responses/compact`. With `previous_response_id`, do not prune by hand. | Rylow keeps its own provider-agnostic structured summary; server compaction is an optional optimization only | 📄 B12 |

**Design result:** five protocol families (`openai-chat`, `openai-responses`, `anthropic-messages`, `google-genai`, `bedrock-converse`), each with **per-provider quirks**, and an internal message model that keeps opaque reasoning payloads and replays them only to the same provider and model (see ARCHITECTURE §5).

## 4. Capability matrix status

| Provider | Base URL | Streaming | Tools | Reasoning control | List models | Free tier | Evidence |
|---|---|---|---|---|---|---|---|
| OpenAI | api.openai.com/v1 | yes | yes | `reasoning.effort` | `/v1/models` | no | 🧠 (auth ✅) |
| Anthropic | api.anthropic.com | yes | yes | thinking/effort | `/v1/models` | no | 🧠 (auth ✅) |
| Gemini | generativelanguage.googleapis.com | yes | yes | thinking budget/level | `models.list` | **yes (see §2)** | ✅ free tier / 🧠 rest |
| xAI | api.x.ai/v1 | yes | yes | low…xhigh | 🧠 | 🧠 | 📄 |
| DeepSeek | api.deepseek.com | yes | yes (thinking + tools) | low/high/max | 🧠 | 🧠 | ✅ / 📄 |
| Mistral | api.mistral.ai/v1 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 |
| Qwen (DashScope intl/China) | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 |
| Kimi Code | api.kimi.ai/coding/v1 | yes | yes | thinking required (k3.1-pro) | 🧠 | membership | 📄 |
| Z.ai GLM | api.z.ai/api/paas/v4 (PAYG) · coding variants | 🧠 | 🧠 | 🧠 | 🧠 | plan (allowlist) | 📄 |
| OpenRouter | openrouter.ai/api/v1 | yes | model-dependent | passthrough | `/models` | `:free` | 📄 |
| Ollama | localhost:11434 | yes | yes (model-dependent) | partial | `/api/tags` | local | 📄 |
| Groq, Together, Fireworks, Cerebras, Cohere, Bedrock, Azure, vLLM, llama.cpp, LM Studio | see providers docs | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 |

Cells marked 🧠 must be confirmed during M3 by a **live contract test** that the owner opts into (`rylow provider test <id> --allow-paid`) or against a local server. The adapter design does not depend on these cells, because capabilities are data in the catalog.

## 5. Model ID notes

The model IDs above come from the cited pages on 2026-11-15 and are examples only. Rylow must:
1. Ship a **dated seed catalog** (`asOf: 2026-11-15`).
2. Refresh it from list-models endpoints where they exist (`rylow model refresh`).
3. Accept any user-typed model ID with a "capabilities unknown, probing" state.
4. Never present a model as "latest" without a source.

## 6. Recommendations

- **Adopt:**
  - API-key-first auth everywhere.
  - A one-time data-use warning for training-on-free-tier providers.
  - An honest User-Agent (`rylow/<version> (+https://github.com/<owner>/rylow)`).
  - Per-provider codec quirks.
  - Region-selectable presets (Kimi, Qwen).
- **Avoid:**
  - Reusing other tools' OAuth tokens or clients.
  - Advertising Z.ai Coding Plan support.
  - Hard-coding free-tier claims.
- **Improve:** a visible "why this model" routing explanation and budget caps that cover fallbacks.

## Refuted claims
None in this workstream.

## Gaps
Base URLs, capabilities and free tiers for Mistral, Qwen, Groq, Together, Fireworks, Cerebras, Cohere, Bedrock, Azure, vLLM, llama.cpp and LM Studio. Gemini third-party OAuth rules. Whether Rylow would qualify for an OpenAI SIWC client ID.
