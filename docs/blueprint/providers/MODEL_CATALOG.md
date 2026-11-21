# Model Catalog & Capabilities

**Purpose & scope.** This document defines the model catalog: the data that tells Rylow what each model can do (context window, tools, vision, caching, reasoning and effort mapping), what it costs, and whether it has a free tier. It also covers how that data is seeded, refreshed, merged with user definitions, and used for context-window awareness.
**Principle:** never hard-code a "latest" list. The catalog is **data**: a dated seed that ships in the package, refreshed from each provider's list-models endpoint and overridable by the user.
**Research date:** 2026-11-15. ⚡ Every model ID, price, window and free-tier flag below is fast-changing.

---

## 1. Sources and precedence

```mermaid
flowchart LR
  Seed["seed.json (bundled, dated)"] --> Merge
  Remote["optional remote catalog (opt-in)"] --> Merge
  Live["list-models endpoints (per provider, with user key)"] --> Merge
  Learned["learned-quirks.json"] --> Merge
  User["user settings: providers.ID.models"] --> Merge
  Merge --> Cache["~/.rylow/cache/catalog.json"]
  Cache --> Runtime["ModelCatalog (in memory)"]
```

Field-level precedence, highest first:
1. **User settings** (`providers.<id>.models[]`). Always wins. Marked `source:"user"`.
2. **Live discovery** decides whether a model **exists** and fills any capability fields the API exposes. For example, Anthropic `GET /v1/models` returns `max_input_tokens`, `max_tokens` and `capabilities` 📄, and OpenRouter `/models` returns pricing and context 🧠.
3. **Remote catalog** (opt-in; `model.catalogRemote`) supplies pricing, free-tier and capability updates from a JSON file in the Rylow GitHub repository. It is validated by zod and contains data only.
4. **Seed** supplies dated defaults.
5. **Learned quirks** adjust request shaping, not capabilities.

A model that exists only in the seed but not in live discovery (when discovery succeeded) is marked `availability: "not-listed"` and hidden from pickers, unless the user pins it.

## 2. Schema (`@rylow/protocol` → `ModelInfo`)

This extends [ARCHITECTURE §5](../ARCHITECTURE.md#5-provider-layer-summary). The zod schema is authoritative. JSON shown for clarity:

```ts
const ModelInfo = z.object({
  ref: z.string().regex(/^[a-z0-9-]+\/.+$/),          // "<provider-id>/<model-id>"
  displayName: z.string().optional(),
  family: ProtocolFamily.optional(),                   // overrides provider default (rare)
  contextWindow: z.number().int().positive().nullable(), // null = unknown → conservative default
  maxOutput: z.number().int().positive().nullable(),
  caps: z.object({
    tools: z.boolean(),
    parallelTools: z.boolean(),
    toolChoice: z.array(z.enum(["auto", "none", "required", "named"])).default(["auto", "none"]),
    forcedToolChoice: z.boolean().default(true),       // false for Opus 5.5 / Sonnet 5.5 / Fable 5.2 (F5)
    vision: z.boolean(),
    jsonSchema: z.boolean(),
    promptCache: z.enum(["none", "implicit", "explicit"]),
    samplingParams: z.boolean().default(true),         // false → strip temperature/top_p/top_k
    prefill: z.boolean().default(false),
    reasoning: EffortMapping.nullable(),
  }),
  pricing: z.object({
    currency: z.literal("USD"),
    inputPerM: z.number().nullable(), outputPerM: z.number().nullable(),
    cachedInputPerM: z.number().nullable().optional(), cacheWritePerM: z.number().nullable().optional(),
    tiers: z.array(z.object({ aboveInputTokens: z.number(), inputPerM: z.number(), outputPerM: z.number() })).optional(),
    scheduledChanges: z.array(z.object({ effective: z.string(), inputPerM: z.number().optional(), outputPerM: z.number().optional(), note: z.string() })).optional(),
    asOf: z.string(), source: z.string().url(),
  }).nullable(),
  freeTier: z.object({
    available: z.boolean(),
    dataUsedForTraining: z.boolean().nullable(),
    limitsNote: z.string(),
    asOf: z.string(), source: z.string().url(),
  }).nullable(),
  availability: z.enum(["listed", "not-listed", "unknown"]).default("unknown"),
  lifecycle: z.object({ deprecated: z.boolean(), reroutesTo: z.string().optional(), effective: z.string().optional() }).optional(),
  evidence: z.enum(["verified", "primary-unverified", "background", "user"]),
  verifiedAt: z.string(),                              // ISO date
  source: z.enum(["seed", "remote", "live", "user"]),
});

const EffortMapping = z.object({
  param: z.string(),                                   // e.g. "output_config.effort", "reasoning.effort", "reasoning_effort"
  levels: z.record(z.enum(["minimal","low","medium","high","max"]), z.string().nullable()), // null = hidden
  default: z.enum(["minimal","low","medium","high","max"]).nullable(),
  canDisable: z.boolean(),
  crossModelReplay: z.boolean().default(false),
  native: z.array(z.string()).optional(),              // provider's full native list, for /effort tooltips
});
```

## 3. Effort mapping (Rylow levels → native)

Rylow levels are `minimal · low · medium · high · max` ([CANONICAL_SPEC §11](../CANONICAL_SPEC.md#11-effort-levels)). A level with no documented native equivalent is **hidden** in `/effort`.

| Provider / models | Native param | minimal | low | medium | high | max | Default | Evidence |
|---|---|---|---|---|---|---|---|---|
| anthropic: Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 | `output_config.effort` (native: low, medium, high, xhigh, max) | hidden | `low` | `medium` | `high` | `max` | Opus 5.5 and Haiku 5.5: `medium`; Sonnet 5.5: `high` | 📄 Anthropic docs (claude-api reference, 2026-11-03) |
| deepseek: thinking models | `reasoning_effort` (native: low, high, max) | `low` (documented mapping) | `low` | `high` (documented mapping) | `high` | `max` | `high` | 📄 api-docs.deepseek.com/guides/thinking_mode |
| xai: grok-4.5 to 4.7 | `reasoning_effort` (native: low, medium, high, xhigh) | hidden | `low` | `medium` | `high` | `xhigh` (≥4.6 only; 4.5 treats xhigh as high) | `high` | 📄 docs.x.ai reasoning |
| openai: reasoning models | `reasoning.effort` | 🧠 `minimal` | `low` | `medium` | `high` | 🧠 per model (`xhigh` on some) | 🧠 | 🧠 UNVERIFIED, check https://platform.openai.com/docs |
| google: Gemini thinking models | `thinkingConfig` (budget or level) | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 | 🧠 UNVERIFIED, check https://ai.google.dev/gemini-api/docs/thinking |
| moonshot: `k3.1-pro` | thinking (required; default max) | hidden | hidden | hidden | hidden | max | `max` | 📄 Kimi Code docs |
| models without reasoning control | — | — | — | — | — | — | — | `/effort` shows "not supported by this model" |

**Native extras** such as Anthropic `xhigh`: the user can choose them with `/effort xhigh`. It is accepted only when the model's `native` list contains it, and is stored as `model.effortOverride`. This avoids a sixth Rylow level. See the audit note in `_audit/providers-notes.md`.

Notes:
- Thinking cannot be disabled on Opus 5.5 or Fable 5.2 📄 (`canDisable:false`). Sonnet 5.5 turns thinking off only with `{type:"between_tools"}` at effort high or below 📄. Rylow does not expose "thinking off" as a level; it uses the lowest effort.
- Changing effort mid-conversation can invalidate Anthropic's prompt cache 📄. `/effort` warns: "changing effort may reduce cache hits for the next request."

## 4. Seed catalog (excerpt of `packages/ai/catalog/seed.json`, dated 2026-11-15)

Only IDs that appear in primary sources from this research, or in the Anthropic reference cached on 2026-11-03, are listed. `null` means unknown: discover it or ask the user. **No prices or windows are invented.**

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-15",
  "models": [
    { "ref": "anthropic/claude-opus-5-5", "contextWindow": 1000000, "maxOutput": 128000,
      "caps": { "tools": true, "parallelTools": true, "toolChoice": ["auto","none"], "forcedToolChoice": false,
                "vision": true, "jsonSchema": true, "promptCache": "explicit", "samplingParams": false, "prefill": false,
                "reasoning": { "param": "output_config.effort", "levels": { "minimal": null, "low": "low", "medium": "medium", "high": "high", "max": "max" },
                               "default": "medium", "canDisable": false, "native": ["low","medium","high","xhigh","max"] } },
      "pricing": { "currency": "USD", "inputPerM": 4.00, "outputPerM": 20.00, "cachedInputPerM": 0.20,
                   "asOf": "2026-11-03", "source": "https://www.anthropic.com/pricing" },
      "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "anthropic/claude-sonnet-5-5", "contextWindow": 1000000, "maxOutput": 128000,
      "caps": { "tools": true, "parallelTools": true, "forcedToolChoice": false, "vision": true, "jsonSchema": true,
                "promptCache": "explicit", "samplingParams": false, "prefill": false,
                "reasoning": { "param": "output_config.effort", "levels": { "minimal": null, "low": "low", "medium": "medium", "high": "high", "max": "max" },
                               "default": "high", "canDisable": false, "native": ["low","medium","high","xhigh","max"] } },
      "pricing": { "currency": "USD", "inputPerM": 2.00, "outputPerM": 10.00, "cachedInputPerM": 0.10,
                   "asOf": "2026-11-03", "source": "https://www.anthropic.com/pricing" },
      "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "anthropic/claude-haiku-5-5", "contextWindow": 1000000, "maxOutput": 128000,
      "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "explicit",
                "samplingParams": false, "prefill": false,
                "reasoning": { "param": "output_config.effort", "levels": { "minimal": null, "low": "low", "medium": "medium", "high": "high", "max": "max" },
                               "default": "medium", "canDisable": true } },
      "pricing": { "currency": "USD", "inputPerM": 0.10, "outputPerM": 0.50,
                   "tiers": [ { "aboveInputTokens": 100000, "inputPerM": 0.50, "outputPerM": 2.50 } ],
                   "asOf": "2026-11-03", "source": "https://www.anthropic.com/pricing" },
      "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "anthropic/claude-fable-5-2", "contextWindow": 1000000, "maxOutput": 128000,
      "caps": { "tools": true, "parallelTools": true, "forcedToolChoice": false, "vision": true, "jsonSchema": true,
                "promptCache": "explicit", "samplingParams": false, "prefill": false,
                "reasoning": { "param": "output_config.effort", "levels": { "minimal": null, "low": "low", "medium": "medium", "high": "high", "max": "max" },
                               "default": "high", "canDisable": false, "native": ["low","medium","high","xhigh","max"] } },
      "pricing": { "currency": "USD", "inputPerM": 8.00, "outputPerM": 40.00, "cachedInputPerM": 0.20,
                   "asOf": "2026-11-03", "source": "https://www.anthropic.com/pricing" },
      "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "google/gemini-3.8-flash", "contextWindow": null, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null },
      "pricing": { "currency": "USD", "inputPerM": 0.75, "outputPerM": null,
                   "scheduledChanges": [ { "effective": "2027-01-01", "inputPerM": 1.50, "note": "input price rise" } ],
                   "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" },
      "freeTier": { "available": true, "dataUsedForTraining": true,
                    "limitsNote": "Per-project RPM/RPD limits, not guaranteed; RPD resets midnight Pacific. No Search grounding on free tier for 3.x Flash.",
                    "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" },
      "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "google/gemini-4-hydrogen", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null },
      "pricing": null, "freeTier": { "available": true, "dataUsedForTraining": true, "limitsNote": "see source", "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" },
      "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },
    { "ref": "google/gemini-3.6-flash", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null }, "pricing": null,
      "freeTier": { "available": true, "dataUsedForTraining": true, "limitsNote": "see source", "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" }, "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },
    { "ref": "google/gemini-3.5-flash-lite", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null }, "pricing": null,
      "freeTier": { "available": true, "dataUsedForTraining": true, "limitsNote": "see source", "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" }, "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },
    { "ref": "google/gemini-3.1-flash-lite", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null }, "pricing": null,
      "freeTier": { "available": true, "dataUsedForTraining": true, "limitsNote": "see source", "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" }, "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },
    { "ref": "google/gemini-4-carbon", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null },
      "pricing": { "currency": "USD", "inputPerM": 2.00, "outputPerM": null,
                   "scheduledChanges": [ { "effective": "2026-12-01", "inputPerM": 4.00, "note": "input price rise" } ],
                   "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" },
      "freeTier": { "available": false, "dataUsedForTraining": null, "limitsNote": "no free tier", "asOf": "2026-11-15", "source": "https://aistudio.google.com/docs/pricing" },
      "evidence": "verified", "verifiedAt": "2026-11-15", "source": "seed" },
    { "ref": "google/gemini-2.5-pro", "contextWindow": null, "maxOutput": null, "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null }, "pricing": null, "freeTier": null,
      "lifecycle": { "deprecated": true, "reroutesTo": "google/gemini-3.8-flash", "effective": "2026-12-01" },
      "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "xai/grok-4.7", "contextWindow": null, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": true, "vision": false, "jsonSchema": false, "promptCache": "none",
                "reasoning": { "param": "reasoning_effort", "levels": { "minimal": null, "low": "low", "medium": "medium", "high": "high", "max": "xhigh" }, "default": "high", "canDisable": false } },
      "pricing": null, "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "deepseek/deepseek-v4-pro", "contextWindow": null, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": false, "vision": false, "jsonSchema": false, "promptCache": "implicit",
                "reasoning": { "param": "reasoning_effort", "levels": { "minimal": "low", "low": "low", "medium": "high", "high": "high", "max": "max" }, "default": "high", "canDisable": true } },
      "pricing": null, "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "zai/glm-5.2", "contextWindow": 1000000, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": false, "vision": false, "jsonSchema": false, "promptCache": "none", "reasoning": null },
      "pricing": null, "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "moonshot/kimi-for-coding", "contextWindow": null, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": false, "vision": false, "jsonSchema": false, "promptCache": "none", "reasoning": null },
      "pricing": null, "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" },

    { "ref": "openai/gpt-5.3-codex", "contextWindow": null, "maxOutput": null,
      "caps": { "tools": true, "parallelTools": true, "vision": true, "jsonSchema": true, "promptCache": "implicit", "reasoning": null },
      "pricing": null, "freeTier": null, "evidence": "primary-unverified", "verifiedAt": "2026-11-15", "source": "seed" }
  ]
}
```

Seed notes:
- `parallelTools:false` and `vision:false` on several non-Anthropic entries are **conservative placeholders**, not research findings. The live probe (`rylow provider test`) and list-models upgrade them.
- `moonshot` Kimi Code IDs `k3.1-pro`, `k3.1-pro-highspeed`, `k3`, `k3-256k` and `kimi-for-coding-highspeed` came from a summarized docs page 📄 and are **not** seeded until re-verified.
- Ollama and other local models are **never seeded**. They are discovered from `/api/tags` or `/v1/models`, with capabilities taken from the model's metadata where exposed (🧠 Ollama `/api/show` capabilities). Otherwise they are probed.

## 5. Refresh algorithm

```
refresh(providerId, { force }):
  if offline (RYLOW_OFFLINE or --offline): return cache
  if !force and cache[providerId].fetchedAt > now - model.catalogRefreshHours: return cache
  creds = resolveCredential(providerId)            // no creds → skip live; seed-only
  list = provider.listModels?.(creds)              // timeout 10s; failures are non-fatal
  for m in list: upsert(live fields), availability = "listed"
  for s in seed where s.provider == providerId and s not in list: availability = "not-listed"
  if model.catalogRemote: merge remote (pricing/freeTier/caps only), validate zod, verify sha256 against
     manifest fetched over HTTPS from the Rylow repo release; reject on mismatch
  apply user overrides last
  write ~/.rylow/cache/catalog.json atomically; emit catalog diff to log
```

Triggers:
- `rylow model refresh [provider]`
- `/model` → "Refresh"
- the first use of a provider in a session, if stale
- a `PROVIDER_MODEL_NOT_FOUND` error, which triggers one forced refresh before surfacing the error

The default `model.catalogRefreshHours` is 168 (weekly).

## 6. User-defined models

```jsonc
// ~/.rylow/settings.json
{
  "providers": {
    "custom-lab": {
      "family": "openai-chat",
      "baseUrl": "https://llm.internal.example/v1",
      "apiKeyEnv": "LAB_KEY",
      "models": [
        { "id": "coder-70b", "contextWindow": 131072, "maxOutput": 8192,
          "caps": { "tools": true, "parallelTools": false, "vision": false, "jsonSchema": false, "promptCache": "none" },
          "pricing": { "currency": "USD", "inputPerM": 0, "outputPerM": 0, "asOf": "2026-11-15", "source": "https://llm.internal.example" } }
      ]
    }
  },
  "model": { "main": "custom-lab/coder-70b" }
}
```

Users can also pin an unlisted ID directly (`/model openai/some-new-id`). Capabilities then default to the provider's most conservative profile, and the probe offers to fill them in.

## 7. Model roles

Model roles are settings keys in the `model.*` namespace:

| Role | Key | Default | Used by |
|---|---|---|---|
| main | `model.main` | none (onboarding asks; `mock/echo` in CI) | primary agent loop |
| plan | `model.plan` | = main | plan mode |
| subagent | `model.subagent` | = main | `delegate` |
| review | `model.review` | = main | `/review`, verification review |
| summarize | `model.summarize` | cheapest available model in the **same provider** as main, else main | compaction T1 |
| title | `model.title` | = summarize | session titles |

Keeping `summarize` on the same provider avoids sending session content to an extra vendor without consent.

## 8. Context-window awareness

- `effectiveWindow = min(contextWindow ?? model.unknownWindowDefault, context.maxTokens ?? ∞)`. The default `model.unknownWindowDefault` is 32,768, chosen conservatively. When a model's window is unknown, a warning badge appears in the status line.
- The status line shows `ctx 41% · 82k/200k`. The context engine ([CONTEXT_ENGINEERING](../agent/CONTEXT_ENGINEERING.md)) receives `effectiveWindow`, `maxOutput` and `caps.promptCache` for each request.
- When the user switches to a model with a **smaller** window than the current context, Rylow compacts **before** the first request to the new model and shows "compacting to fit <model> (200k → 32k)".
- **1M-token windows:** a large window does not mean Rylow should fill it. Retrieval quality degrades as context grows ("context rot" 📄 Anthropic engineering blog), and cost grows linearly. The default `context.compactAt` (0.75 of effective) applies, but `context.maxTokens` defaults to **200,000** even on 1M models. Users can raise it deliberately, and `/context` shows the cost impact.

## 9. Failure modes & security
- **Poisoned remote catalog.** It is off by default. When on, it is data-only, zod-validated and hash-checked. It can never change `baseUrl` or auth fields.
- **Wrong window causes 400 overflow.** This maps to `CONTEXT_OVERFLOW`: compact, retry, and learn the window from the error message when the provider states it.
- **Price drift** gives a wrong `/cost`. Every cost display shows "est." and the price `asOf` date. Prices older than 90 days are dimmed with a "stale price" hint.
- **Silent provider reroute.** For example, `gemini-2.5-pro` → `3.8-flash` on 2026-12-01 📄. `lifecycle.reroutesTo` warns ahead of time, and the response-model check warns after.

## 10. Dependencies & licensing
zod (MIT). No other dependencies.

## 11. Acceptance criteria & tests
- MC-1: The seed validates against the zod schema in CI. Any entry whose `verifiedAt` is older than 120 days fails the `catalog:freshness` check (warning in PRs, error at release).
- MC-2: Merge precedence unit tests: user > live > remote > seed, field by field.
- MC-3: Offline mode never makes network calls. Asserted with a fetch spy.
- MC-4: `/effort` hides unmapped levels. Snapshot tests per seed model.
- MC-5: Unknown window uses the 32k default and shows the badge. Switching to a smaller window triggers compaction first (scripted mock).
- MC-6: Cost display shows "unknown" for null prices and applies scheduled price changes after their effective date (fake clock).

## 12. Open questions
1. Context windows and output caps for Gemini, xAI, DeepSeek and OpenAI seed entries. Fill them from live list-models during M3 verification.
2. Should the remote catalog be signed (minisign or Sigstore) rather than hash-pinned? Decide at M6.
3. Should a native Rylow `xhigh` level be added, which would change CANONICAL_SPEC §11? The current proposal is `model.effortOverride` (see audit notes).
