# Provider Adapters (`@rylow/ai`)

**Purpose & scope.** This document specifies Rylow's normalized model interface, the five protocol-family codecs, the quirks registry, capability negotiation, history conversion when the user switches models, error mapping and retries, contract tests, and the mock provider. Together these make up the `@rylow/ai` package ([CANONICAL_SPEC §2](../CANONICAL_SPEC.md#2-monorepo-packages-npm-workspaces)).
**Related:** [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md) · [MODEL_CATALOG.md](MODEL_CATALOG.md) · [AUTH_AND_CREDENTIALS.md](AUTH_AND_CREDENTIALS.md) · [ADR-0004](../ADR/ADR-0004-provider-abstraction.md) · [ARCHITECTURE §5](../ARCHITECTURE.md#5-provider-layer-summary).
**Research date:** 2026-11-15. Evidence marks (✅ 📄 🧠) are as defined in [PROVIDER_MATRIX](PROVIDER_MATRIX.md#evidence-legend-applies-to-every-cell).

---

## 1. Facts that drive the design

| # | Fact | Evidence | Design consequence |
|---|---|---|---|
| F1 | DeepSeek thinking mode returns `reasoning_content` alongside `content`. **When a request contains tools, all earlier assistant turns must send `reasoning_content` back, or the API returns HTTP 400.** Without tools, it is ignored. | ✅ https://api-docs.deepseek.com/guides/thinking_mode/ (checked 2026-11-15) | The canonical message format stores provider reasoning payloads, and the codec replays them. A generic OpenAI schema is not enough. |
| F2 | In DeepSeek thinking mode, `temperature`, `presence_penalty` and `frequency_penalty` are silently ignored. Effort is set with `reasoning_effort` (low/high/max), and other values are mapped (minimal→low, medium/xhigh→high). | 📄 same page | Sampling parameters are best-effort. The effort mapping lives in the catalog. |
| F3 | xAI reasoning models **reject** `presencePenalty`, `frequencyPenalty` and `stop` with an error. Responses API reasoning comes back as `reasoning.encrypted_content` when `include` asks for it; grok-4.7 always returns it, and it must be passed back unchanged. Chat Completions has no field for it. | 📄 https://docs.x.ai/developers/model-capabilities/text/reasoning | `quirks.stripParams`. xAI uses the `openai-responses` family so encrypted reasoning survives. |
| F4 | OpenAI Responses API offers server-side compaction (`context_management.compact_threshold`) that produces an **encrypted, opaque** item. With stateless input arrays, earlier items can be dropped; with `previous_response_id`, the client must not prune. | 📄 https://developers.openai.com/api/docs/guides/compaction | Rylow keeps its own provider-neutral compaction ([CONTEXT_ENGINEERING](../agent/CONTEXT_ENGINEERING.md)). Provider compaction is an optional optimization that can be turned off, and Rylow always sends stateless input (`store: false`). |
| F5 | Anthropic: effort is `output_config.effort` (`low` to `max`). On Opus 5.5, Sonnet 5.5 and Fable 5.2, thinking cannot be set to `disabled` and `budget_tokens` returns 400. Sampling params return 400 on newer models (and on every model under API version `2026-10-21`). Forced `tool_choice` `any`/`tool` returns 400 on Opus 5.5, Sonnet 5.5 and Fable 5.2. Assistant prefill returns 400. Thinking blocks must be passed back unchanged, and the API drops (unbilled) any block the current model cannot read. Preserved thinking enforces a **history-editing check**: harnesses should be append-only. | 📄 Anthropic platform docs as summarized by the `claude-api` reference (cached 2026-11-03) | Capability flags `forcedToolChoice`, `samplingParams`, `prefill`, `thinkingDisable`. A dedicated rule handles Anthropic compaction (§7.3). |
| F6 | Ollama's Anthropic-compatible endpoint lacks `tool_choice`, prompt caching and count_tokens. Streaming errors arrive as HTTP status codes, not SSE events. | 📄 https://docs.ollama.com/api/anthropic-compatibility | Ollama uses the `openai-chat` family by default. Quirk flags apply if a user points the Anthropic family at it. |
| F7 | OpenRouter sends no `X-RateLimit-*` headers on success or per-IP bursts. | 📄 https://openrouter.ai/docs/api/reference/limits | Retries must not depend on headers; use exponential backoff. |
| F8 | Kimi Code requires an honest User-Agent. | 📄 https://www.kimi.com/code/docs/en/ | All requests send `User-Agent: rylow/<version> (<os>; node/<v>)`. It cannot be faked. |
| F9 | Gemini 3+ returns **thought signatures** that must be returned on later turns during function calling. | 🧠 UNVERIFIED, check https://ai.google.dev/gemini-api/docs/thinking | Stored as `reasoning.opaque` and replayed. The M3 verification task must confirm this. |

## 2. Package layout

```
packages/ai/src/
  types.ts              # re-exports from @rylow/protocol (messages, stream events, errors)
  registry.ts           # ProviderRegistry: defs + user overrides + credential lookup
  catalog/              # ModelCatalog: seed.json, refresh.ts, merge.ts (see MODEL_CATALOG.md)
  codecs/
    openai-chat.ts
    openai-responses.ts
    anthropic-messages.ts
    google-genai.ts
    bedrock-converse.ts # M5
  sse.ts                # spec-compliant SSE line parser (no dependency)
  quirks.ts             # Quirks type + per-provider defaults
  negotiate.ts          # capability negotiation: request → feasible request
  convert.ts            # history conversion on model switch
  retry.ts              # backoff, retry-after, fallback hooks
  usage.ts              # usage normalization + cost computation
  providers/*.ts        # one ProviderDef per provider id
  mock/                 # MockProvider + scenario loader (see §10)
```

## 3. Canonical types (`@rylow/protocol`)

```ts
// ---- Content blocks: a superset of Anthropic/MCP/ACP content ----
export type ContentBlock =
  | { type: "text"; text: string; cacheHint?: boolean }
  | { type: "image"; mediaType: string; data: string /* base64 */ ; source?: "file" | "user" }
  | { type: "tool_call"; id: string; name: string; args: unknown; argsRaw?: string }
  | { type: "tool_result"; callId: string; ok: boolean; content: Array<TextBlock | ImageBlock>;
      untrusted: true; truncated?: { originalBytes: number; artifactRef: string } }
  | { type: "reasoning"; text?: string;               // human-readable summary if provided
      opaque?: string;                                 // signature / encrypted content / reasoning_content
      provider: string; model: string; family: ProtocolFamily;
      kind: "anthropic-thinking" | "anthropic-redacted" | "openai-encrypted" | "xai-encrypted"
          | "deepseek-reasoning-content" | "gemini-thought-signature" | "generic" }
  | { type: "compaction_item"; provider: string; model: string; opaque: string }; // provider-native compaction (F4)

export interface Message {
  id: string;                                   // evt id of the message event
  role: "system" | "user" | "assistant" | "tool";
  content: ContentBlock[];
  origin?: { provider: string; model: string }; // which model produced an assistant message
}

export interface ToolSpec { name: string; description: string; inputSchema: JSONSchema7; strict?: boolean; }

export type Effort = "minimal" | "low" | "medium" | "high" | "max";

export interface NormalizedRequest {
  model: ModelInfo;                 // resolved catalog entry (caps drive the codec)
  system: SystemPart[];             // ordered; each part may carry cacheHint (stable-prefix boundary)
  messages: Message[];
  tools: ToolSpec[];
  toolChoice: "auto" | "none" | { required: true } | { name: string };
  effort?: Effort;
  maxOutputTokens: number;
  responseFormat?: { type: "json_schema"; schema: JSONSchema7; name: string };
  temperature?: number;             // best-effort; dropped when caps.samplingParams === false
  metadata: { sessionId: string; agentId: string; role: ModelRole };
  providerOptions?: Record<string, unknown>; // escape hatch, validated per provider
}

export type StreamEvent =
  | { type: "start"; requestId?: string; model: string }
  | { type: "text.delta"; text: string }
  | { type: "reasoning.delta"; text?: string }                     // summary text only
  | { type: "reasoning.done"; block: Extract<ContentBlock, { type: "reasoning" }> }
  | { type: "tool_call.start"; index: number; id: string; name: string }
  | { type: "tool_call.args.delta"; index: number; json: string }
  | { type: "tool_call.end"; index: number; args: unknown; argsRaw: string; valid: boolean }
  | { type: "compaction"; block: Extract<ContentBlock, { type: "compaction_item" }> }
  | { type: "usage"; usage: Usage }
  | { type: "end"; stopReason: StopReason; message: Message }
  | { type: "error"; error: RylowError };

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "content_filter" | "refusal"
                       | "pause" | "stop_sequence" | "cancelled" | "error";

export interface Usage {
  inputTokens: number; outputTokens: number;
  cacheReadTokens?: number; cacheWriteTokens?: number;
  reasoningTokens?: number;          // billed as output where the provider reports it
  costUsd?: number;                  // computed from catalog pricing; undefined if unknown
  costSource?: "catalog" | "provider-reported" | "unknown";
}

export interface ModelClient {
  stream(req: NormalizedRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  countTokens?(req: NormalizedRequest): Promise<number>; // exact where offered, else undefined
}
```

`ModelInfo`, `ProviderDef` and `ProtocolFamily` are defined in [ARCHITECTURE §5](../ARCHITECTURE.md#5-provider-layer-summary) and extended in [MODEL_CATALOG.md](MODEL_CATALOG.md).

**Invariants**
1. Every `tool_call` in an assistant message has exactly one matching `tool_result` before the next assistant message. If needed, the codec synthesizes `{ok:false, content:"interrupted"}` for orphans (crash resume).
2. `reasoning` and `compaction_item` blocks are **never shown to other families as data** (§7).
3. Every `tool_result` is `untrusted: true`. Codecs wrap the text in `<untrusted source="tool:NAME" id="...">…</untrusted>` per [security/THREAT_MODEL](../security/THREAT_MODEL.md).

## 4. Codec contract

```ts
export interface Codec {
  family: ProtocolFamily;
  buildHttpRequest(req: NormalizedRequest, provider: ResolvedProvider): { url: string; init: RequestInit };
  parseStream(body: ReadableStream<Uint8Array>, ctx: ParseCtx): AsyncIterable<StreamEvent>;
  parseError(res: Response, bodyText: string): RylowError;   // see §8
  encodeHistory(messages: Message[], target: ModelInfo): unknown[]; // pure; unit-tested
}
```

All codecs share `sse.ts`. It is a byte-level SSE parser per the WHATWG spec. It handles `\r\n`, multi-line `data:`, `event:` names, `:` comments and keep-alives, `[DONE]` sentinels (OpenAI family), and a partial UTF-8 sequence split across chunks (via `TextDecoder({stream:true})`). Streams with no event for `providers.<id>.idleTimeoutMs` (default 120 s) abort with `PROVIDER_RETRYABLE/stream_idle`.

### 4.1 `openai-chat` (Chat Completions)
Used by: deepseek, mistral, qwen, moonshot, zai, cohere (compat), groq, together, fireworks, cerebras, openrouter, ollama, llamacpp, vllm, lmstudio, custom.

- **Request:** `POST {baseUrl}/chat/completions` with `stream: true` and `stream_options: { include_usage: true }`. The usage option is only sent when `quirks.streamUsage !== false`; some local servers reject it, which is detected by the §6 negotiation retry.
- **System:** a `system` role message. If `quirks.systemRole === "developer"`, the role is `developer` instead.
- **Tools:** `tools: [{type:"function", function:{name, description, parameters, strict?}}]`. `toolChoice` maps to `"auto"`, `"none"`, `"required"` or `{type:"function",function:{name}}`, and only values listed in `caps.toolChoice` are sent.
- **Tool-call streaming:** deltas arrive as `choices[0].delta.tool_calls[i]` with `index`, an optional `id`, `function.name`, and string fragments in `function.arguments`. The assembler keys calls by `index`, emits `tool_call.start` when the first `id`/`name` arrives, and concatenates argument fragments. On `finish_reason` it runs `JSON.parse`. On failure it applies **one repair pass**: strip trailing commas, close open brackets and braces, unescape double-encoded strings. Otherwise it emits `valid:false` and the loop returns a schema error to the model.
  - Quirk `toolCallIdsMissing` (some local servers): synthesize `call_<ulid>`.
  - Quirk `toolArgsAsObject` (some servers send an object, not a string): accept either.
- **Reasoning:** if `quirks.reasoningField` is set (DeepSeek: `"reasoning_content"`; some OpenRouter/vLLM models: `"reasoning"`), deltas in that field emit `reasoning.delta`, and the final value is stored as `reasoning{kind:"deepseek-reasoning-content", opaque:<full text>}`.
  - **Replay rule (F1):** when `quirks.replayReasoningField` is true and the request has tools, every earlier assistant message from the **same provider and model** gets that field restored from its `reasoning` block. Assistant messages from other models get an empty string. This is allowed because DeepSeek ignores the field without tools and does not validate where reasoning came from, but it must be confirmed in the contract test `deepseek/foreign-history`. If the test fails, conversion falls back to §7 rule C (summarize).
- **Effort:** `reasoning_effort` (top-level), or `extra_body`-style nested fields per `quirks.effortParam` (e.g. DeepSeek thinking toggle `{thinking:{type:"enabled"}}` 📄).
- **Usage:** read from the final chunk's `usage`: `prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`. When it is missing, estimate (tokenizer-free estimator: chars/3.5, marked `estimated: true`).
- **Stop reasons:** `stop`→`end_turn`, `tool_calls`→`tool_use`, `length`→`max_tokens`, `content_filter`→`content_filter`.

### 4.2 `openai-responses` (Responses API)
Used by: openai (default), xai (default), azure.

- **Request:** `POST {baseUrl}/responses` with `stream: true`, **`store: false`** (stateless; zero-retention friendly per F4), and `input` items built from history.
  - `include: ["reasoning.encrypted_content"]` is sent when `caps.reasoning` is set, so reasoning can be replayed statelessly.
  - `reasoning: { effort, summary: "auto" }` is sent where supported.
- **Item mapping:**

  | Canonical | Responses item |
  |---|---|
  | user/assistant text | `message` |
  | `tool_call` | `function_call {call_id, name, arguments}` |
  | `tool_result` | `function_call_output {call_id, output}` |
  | `reasoning{kind:openai-encrypted or xai-encrypted}` | `reasoning {encrypted_content, summary}`, same model only |
  | `compaction_item` | the provider's compaction item, unchanged, same model only |

- **Streaming events** (🧠 names to confirm in contract fixtures):

  | Responses event | Canonical event |
  |---|---|
  | `response.output_text.delta` | `text.delta` |
  | `response.reasoning_summary_text.delta` (and xAI `response.reasoning_text.delta` 📄) | `reasoning.delta` |
  | `response.output_item.added` with `function_call` | `tool_call.start` |
  | `response.function_call_arguments.delta` | `tool_call.args.delta` |
  | `response.output_item.done` | `tool_call.end` / `reasoning.done` |
  | `response.completed` | `usage` + `end` |
  | `response.failed` / `error` | `error` |

- **xAI quirks (F3):** `stripParams: ["presence_penalty","frequency_penalty","stop"]`. Effort values `low|medium|high|xhigh`; `xhigh` only on models whose catalog entry lists it.
- **Provider compaction (F4):** off by default (`context.providerCompaction: false`). When on, Rylow sends `context_management: {compact_threshold}` set to Rylow's own trigger + 5%, so Rylow's compaction normally runs first. A returned compaction item is stored as a `compaction_item`. Under stateless chaining, items before the latest compaction item can be dropped, as F4 allows.

### 4.3 `anthropic-messages`
Used by: anthropic; bedrock (Mantle) and vertex for Claude later; moonshot/zai/ollama Anthropic-compatible endpoints when the user selects them.

- **Request:** `POST {baseUrl}/messages`, headers `x-api-key`, `anthropic-version` (pinned per catalog, 🧠 baseline `2023-06-01`; the newer `2026-10-21` version removes sampling params 📄), `content-type: application/json`, `stream: true`.
- **System:** `system: [{type:"text", text, cache_control?}]`.
- **Caching:** the context engine marks up to **4** `cacheHint` boundaries: end of tools, end of the stable system prefix, end of the ledger/summary block, and the last user turn. The codec turns them into `cache_control: {type:"ephemeral"}` 📄. Prefixes below the model's minimum (512–4096 tokens 📄) silently do not cache. `usage.cache_read_input_tokens` is surfaced in `/cost`, and a 0% hit rate across 3 turns raises a `doctor` hint (most likely cause: a timestamp or unsorted JSON in the prefix). Rylow must keep tool order and system text byte-stable.
- **Tools:** `tools:[{name, description, input_schema, strict?, eager_input_streaming?: true}]` 📄. With eager streaming, the parsed input must be validated against the schema before execution, because truncated or invalid JSON is possible 📄 (Rylow validates every call anyway).
  - `toolChoice` `{required}` or `{name}` is **not sent** when `caps.forcedToolChoice === false`. Instead it becomes `auto` plus a one-line system note naming the tool (F5).
- **Thinking and effort:** `output_config: {effort}` 📄. The `thinking` param is omitted, or `{type:"adaptive", display:"summarized"}` is sent when the UI wants visible reasoning summaries (`ui.showReasoning`). `disabled` and `budget_tokens` are never sent to models flagged `thinkingDisable:false` (F5).
- **Stream events:**

  | Anthropic event | Canonical event |
  |---|---|
  | `message_start` | `start` |
  | `content_block_start` text / thinking / tool_use | — / buffer / `tool_call.start` |
  | `content_block_delta` `text_delta` | `text.delta` |
  | `content_block_delta` `thinking_delta` | `reasoning.delta` |
  | `content_block_delta` `signature_delta` | accumulated into `opaque` |
  | `content_block_delta` `input_json_delta.partial_json` | `tool_call.args.delta` 🧠 |
  | `content_block_stop` | `tool_call.end` / `reasoning.done` |
  | `message_delta` | `stop_reason` + usage |
  | `message_stop` | `end` |
  | `error` | `error` |

- **Stop reasons:** `end_turn`, `tool_use`, `max_tokens`, `pause_turn` (→`pause`: re-send to continue), `refusal` (→`refusal`, `stop_details.category` surfaced to the user) 📄, `stop_sequence`.
- **Refusal fallback:** Rylow does **not** silently re-route to another provider. It shows the refusal and offers `/model` (respecting `routing.*` consent rules). The server-side `fallbacks` param is opt-in via `providers.anthropic.serverFallbacks` (default `false`, because it changes which model answers).
- **Usage:** `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`.

### 4.4 `google-genai`
Used by: google, vertex.

- **Request:** `POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse` with header `x-goog-api-key` (google) or `Authorization: Bearer <ADC token>` (vertex). 🧠
- **Mapping:** `contents[{role:"user"|"model", parts:[{text}|{inlineData}|{functionCall{name,args}}|{functionResponse{name,response}}]}]`, `systemInstruction`, `tools:[{functionDeclarations}]`, `toolConfig.functionCallingConfig.mode` (AUTO/ANY/NONE), `generationConfig{maxOutputTokens, responseMimeType, responseSchema, thinkingConfig}`. 🧠
- Function calls arrive **whole** (not as argument deltas), so `tool_call.start` + `end` are emitted together. Gemini responses may not carry call ids, so the codec synthesizes ids and keeps a `name+ordinal` mapping for `functionResponse`.
- **Thought signatures (F9, UNVERIFIED):** any `thoughtSignature` on a part is stored as `reasoning{kind:"gemini-thought-signature"}` attached to the following function-call part, and replayed in place for the same model.
- **Usage:** `usageMetadata.promptTokenCount`, `candidatesTokenCount`, `cachedContentTokenCount`, `thoughtsTokenCount`. 🧠
- **Free-tier guard:** if the key's project is on the free tier (detected by the user's answer at `/login` or `providers.google.tier: "free"`), the first send in each session in each workspace is blocked until the data-use notice has been acknowledged (`privacy.acknowledged.google.<projectId>`).

### 4.5 `bedrock-converse` (M5)
`POST /model/{modelId}/converse-stream` with SigV4 signing (implemented in-house using `node:crypto`, no AWS SDK). Event-stream binary framing (`application/vnd.amazon.eventstream`) is parsed by a small decoder. For Claude, prefer the `anthropic-messages` codec against Bedrock's Mantle endpoint 📄 so thinking and caching keep working. 🧠 everywhere, so this needs full verification at M5.

## 5. Quirks registry

```ts
export interface Quirks {
  systemRole?: "system" | "developer";
  streamUsage?: boolean;                 // send stream_options.include_usage
  reasoningField?: "reasoning_content" | "reasoning";
  replayReasoningField?: boolean;        // DeepSeek F1
  stripParams?: string[];                // xAI F3; Anthropic sampling F5
  effortParam?: { path: string; values: Partial<Record<Effort, string | null>> };
  thinkingToggle?: { path: string; on: unknown; off: unknown };
  toolCallIdsMissing?: boolean;
  toolArgsAsObject?: boolean;
  maxToolsPerRequest?: number;           // some hosts cap tool count
  noParallelTools?: boolean;             // send parallel_tool_calls:false
  requiresUserAgent?: boolean;           // Kimi F8 (we always send it anyway)
  rateLimitHeaders?: boolean;            // false for OpenRouter F7
  imageUrlUnsupported?: boolean;         // Ollama anthropic-compat: base64 only
}
```

Defaults live in `providers/<id>.ts`. Users may override them with `providers.<id>.quirks` (validated by zod). Unknown keys are rejected.

## 6. Capability negotiation

`negotiate(req, model, provider)` runs before every call and produces a **feasible request** plus a list of `Adjustment`s, which are logged into `context.manifest` and shown in `/context`:

1. **No tool support** (`caps.tools=false`): tools are removed and the agent runs in "chat-only" mode, with a banner telling the user. Rylow never fakes tool calls with prompt-parsed JSON in M1–M4 (doing so is unreliable).
2. **No parallel tools:** set `parallel_tool_calls:false` or `quirks.noParallelTools`.
3. **Unsupported effort level:** pick the nearest supported level *downwards*, unless the user explicitly chose it, in which case raise a `PROVIDER_REQUEST/effort_unsupported` error (the `/effort` UI already hides unsupported levels).
4. **No JSON schema:** use JSON mode plus validation; if that is also unsupported, prompt-only with validation and one retry.
5. **No vision:** images are replaced by `[image omitted: model lacks vision; path=…]`.
6. **Context too large:** never truncate silently. Ask the context engine to compact (`CONTEXT_OVERFLOW`).
7. **Learned negotiation:** if a provider returns 400 naming an unknown parameter, remove that parameter, retry once, and persist the learned quirk to `~/.rylow/cache/learned-quirks.json`, keyed by provider and model, with the timestamp and error text. Learned quirks expire after 30 days and can be reviewed with `rylow provider show <id>`.

## 7. History conversion on model switch

Goal: `/model` mid-session never corrupts the tool-call structure and never sends a provider another provider's opaque data.

```mermaid
flowchart TD
  A["For each assistant message m"] --> B{"m.origin.model == target.model"}
  B -- yes --> K["Keep all blocks incl. reasoning and compaction items"]
  B -- no --> C{"same family and same provider"}
  C -- "yes (e.g. claude-sonnet to claude-opus)" --> D["Keep reasoning blocks; the API drops unreadable ones"]
  C -- no --> E["Drop reasoning and compaction_item blocks"]
  E --> F{"dropped reasoning had text summary"}
  F -- yes --> G["Append text note: prior reasoning summary"]
  F -- no --> H["Nothing appended"]
  D --> I["Validate tool_call and tool_result pairing"]
  K --> I
  G --> I
  H --> I
  I --> J["Encode with target codec"]
```

Rules:
- **A. Same model:** replay everything.
- **B. Same provider, same family, different model:** keep reasoning blocks. Anthropic documents that unreadable blocks are dropped unbilled 📄. For other providers, drop them unless the catalog marks `reasoning.crossModelReplay: true`.
- **C. Different provider or family:** drop opaque data. Keep `tool_call`/`tool_result` pairs, re-encoded in the target format and keeping ids (ids are re-mapped for Gemini).
- **Tool names** the target cannot accept (e.g. length or charset limits) are mapped deterministically (`mcp__srv__tool` → hashed short name) with a reversible table stored in session state.
- **Target lacks tools:** historical tool calls are rendered as text transcripts (`[tool read_file(path=…) → 120 lines]`).
- A `model.switched` event records `{from, to, droppedBlocks, mappedNames}`.

### 7.1 Anthropic compaction rule
Preserved thinking requires an append-only history 📄. When Rylow compacts a span (tier T1 in [CONTEXT_ENGINEERING](../agent/CONTEXT_ENGINEERING.md)), it removes every `reasoning` block **before the compaction boundary** and keeps those after it unchanged. Before M3 sign-off, verify this against Anthropic's preserved-thinking guidance (https://platform.claude.com/docs). Measure cache and thinking loss in bench `anthropic/compaction-replay` (a paid, opt-in test).

## 8. Error mapping, retries, fallback

| HTTP / condition | Rylow code (see [ERROR_TAXONOMY](../product/ERROR_TAXONOMY.md)) | Retry |
|---|---|---|
| 408, 409, 425, 429, 500, 502, 503, 504, 529, network reset, `stream_idle` | `PROVIDER_RETRYABLE` | yes |
| 401, 403 | `PROVIDER_AUTH` | no; prompt `/login` |
| 400 unknown param | `PROVIDER_REQUEST/param` | once, after learned negotiation (§6.7) |
| 400 context length (provider-specific message patterns, kept in `codecs/*` as regexes plus error codes) | `CONTEXT_OVERFLOW` | once, after compaction |
| 400 other | `PROVIDER_REQUEST` | no |
| 402 / insufficient credits / negative balance (OpenRouter) | `PROVIDER_QUOTA` | no; show balance |
| 404 model | `PROVIDER_MODEL_NOT_FOUND` | no; suggest `rylow model refresh` |
| `stop_reason: refusal` / `content_filter` | `PROVIDER_REFUSAL` | no |
| abort signal | `CANCELLED` | no |

**Backoff:** full-jitter exponential, `base=500ms`, `cap=30s`, `maxAttempts=providers.<id>.maxRetries` (default 5). `retry-after` / `retry-after-ms` override it when present and ≤ 120 s; otherwise the call fails fast with the wait shown. **Retries are only allowed before any `text.delta` or `tool_call.start` was yielded to the consumer.** A mid-stream failure becomes `PROVIDER_RETRYABLE/mid_stream`, and the agent loop re-issues the whole turn (discarding the partial message, which is recorded as `assistant.message{partial:true}` for audit only).

**Fallback** (owned by `routing.*`, see [MODEL_ROUTING_AND_BUDGETS](../agent/ROUTING_AND_BUDGETS.md)): after retries are exhausted, the next entry in `routing.fallback` is tried **only if** it is in `routing.allowedProviders` and the conversion in §7 succeeds. A `provider.fallback` event is emitted and the status line shows the change.

## 9. Usage and cost

- The meter computes `costUsd = input×p.in + output×p.out + cacheRead×p.cachedIn (+cacheWrite×p.cacheWrite)` from catalog `pricing` with its `asOf`. Reasoning tokens count as output unless the provider reports otherwise.
- **Unknown price** means `costUsd` stays undefined and the display reads "cost unknown", never $0.
- Free-tier or local models show `$0.00 (free tier)` / `local`.
- Budgets (`budget.*`) are checked **before** each call using a projected cost of input plus `maxOutputTokens`, and again after each call ([ROUTING_AND_BUDGETS](../agent/ROUTING_AND_BUDGETS.md)).
- Token estimation before sending uses the provider's count endpoint where it exists and is cheap. Otherwise a calibrated estimator, `ceil(utf8Bytes / bytesPerToken[model])`, defaulting to 3.6. The ratio is re-fit from actual `usage.inputTokens` after every call (exponential moving average). Accuracy target: within ±10% after 3 calls.

## 10. Mock provider

`mock` is a first-class provider (id `mock`, family n/a) used by all M0–M2 development, CI and offline benchmarks.

**Models:**

| Model ref | Behavior |
|---|---|
| `mock/scripted` | Replays a scenario file |
| `mock/echo` | Echoes the last user text |
| `mock/chaos` | Random 429s, mid-stream drops, malformed tool JSON, slow streams (seeded) |
| `mock/tiny-context` | 8k window to force compaction |
| `mock/large-context` | 1M window, for long-context benches |

**Scenario format** (`packages/testkit/scenarios/*.yaml`):

```yaml
name: edit-and-test
model: { contextWindow: 200000, maxOutput: 8000, caps: { tools: true, parallelTools: true, reasoning: true } }
seed: 42
steps:
  - expect: { lastUser: { contains: "fix the failing test" } }   # optional assertion on request
    respond:
      reasoning: "Need to read the test first."
      text: "Let me look at the test."
      toolCalls:
        - { name: read_file, args: { path: "src/sum.test.ts" } }
      usage: { input: 1200, output: 80 }
      chunking: { textChunk: 7, delayMs: 0 }   # streaming granularity; delay only in perf runs
  - expect: { lastToolResult: { name: read_file, ok: true } }
    respond:
      toolCalls:
        - { name: edit_file, args: { path: "src/sum.ts", edits: [{ old: "a - b", new: "a + b" }] } }
  - respond: { toolCalls: [{ name: run_check, args: { kind: test } }] }
  - expect: { lastToolResult: { name: run_check, contentMatches: "passed" } }
    respond: { text: "Fixed: subtraction → addition. Tests pass." , stop: end_turn }
faults:                      # optional injected faults
  - at: 2
    error: { status: 429, retryAfterMs: 10 }
```

Semantics:
- Steps are consumed in order, one per model call.
- `expect` failures raise a test error that includes the actual request, saved to `testkit/out/`.
- Running out of steps returns `end_turn` with text `"[mock: script exhausted]"`.
- **Determinism:** with no clock or random use except the seeded RNG, the same scenario gives byte-identical `events.jsonl` (with fixed ulid and timestamp generators in testkit).

## 11. Failure modes & security considerations

| Risk | Mitigation |
|---|---|
| API key leaks into a request body or log via `providerOptions` or headers | Headers are assembled only in `registry.ts` from the credential store. Logger redaction of `Authorization`, `x-api-key` and `x-goog-api-key` plus key patterns. A canary test plants fake keys and greps all outputs ([ARCHITECTURE §12](../ARCHITECTURE.md#12-cross-cutting-acceptance-criteria)). |
| A malicious or compromised custom endpoint returns huge streams | Per-response byte cap (`providers.<id>.maxResponseBytes`, default 32 MB) and idle timeout. |
| Prompt-injected tool output steers the model to call tools | Out of scope here; handled by the policy engine. The codec guarantees `untrusted` wrapping. |
| User points `baseUrl` at an `http://` remote host | Refuse non-TLS remote base URLs unless the host is loopback or a private-range address and `providers.<id>.allowInsecure: true`. |
| Opaque reasoning replayed to the wrong provider (data leakage) | §7 rule C, with an unit test for each family pair. |
| Retrying non-idempotent provider calls double-bills | Retries only before the first yielded token (§8). A cost note is shown on mid-stream re-issue. |
| Silent model substitution (e.g. Gemini 2.5→3.8 reroute 📄) | Compare the response's reported model with the requested one, and emit a `model.switched{reason:"provider-reroute"}` warning when they differ. |

## 12. Dependencies & licensing
Runtime: none beyond `zod` (MIT) and Node built-ins (`fetch`, `node:crypto`). Dev: `openai`, `@anthropic-ai/sdk`, `@google/genai` (Apache-2.0) are used only to cross-check fixtures. Note: Anthropic recommends its SDK for application code. Rylow deliberately uses raw HTTP so that all five families share one streaming, cancellation and retry path. This trade-off is recorded in [ADR-0004](../ADR/ADR-0004-provider-abstraction.md).

## 13. Acceptance criteria & tests

| ID | Test | Type |
|---|---|---|
| PA-1 | SSE parser passes a corpus of split-chunk, CRLF, comment, multi-line and `[DONE]` cases, plus a fuzz test (1,000 random chunkings of 20 recorded streams produce identical event sequences) | unit/property |
| PA-2 | Each codec decodes **recorded fixtures** (`packages/ai/fixtures/<provider>/<case>.sse` plus the expected `.events.json`). Fixtures are captured once by the owner with `rylow bench record-fixtures --provider X` (paid, opt-in) and committed after redaction | contract |
| PA-3 | Tool-arg assembly: fragmented args, interleaved parallel calls, malformed JSON repair, and missing ids | unit |
| PA-4 | DeepSeek replay: history with tools includes `reasoning_content` on every earlier same-model assistant turn; a case without tools omits it | unit (fixture) |
| PA-5 | xAI: stripped params never appear in the request body | unit |
| PA-6 | Anthropic: no `budget_tokens`, `disabled` thinking, sampling params or forced tool_choice for flagged models; ≤4 `cache_control` markers | unit |
| PA-7 | Model switch matrix: for every (family A → family B) pair, conversion keeps tool pairing, drops foreign opaque blocks, and passes the target codec's schema validation | unit |
| PA-8 | Retry: 429 with `retry-after` is honored; no retry after the first delta; fallback respects `routing.allowedProviders` | unit with `mock/chaos` |
| PA-9 | Cost: unknown pricing shows "unknown", not $0; free tier is labeled | unit |
| PA-10 | Live smoke (opt-in, `RYLOW_LIVE_TESTS=1`, cost warning): one tool round-trip per configured provider | e2e |

## 14. Open questions
1. Gemini thought-signature semantics (F9): to verify at M3.
2. Does DeepSeek accept an empty `reasoning_content` for foreign-model assistant turns? (Test PA-4b.) If not, summarize the history before switching to DeepSeek with tools.
3. Responses API event names and `include` semantics for Azure. Verify at M5.
4. Should the native Cohere v2 API replace the compatibility endpoint (better tool fidelity)? Decide at M5.
5. Should the `anthropic-messages` codec move to `@anthropic-ai/sdk` if raw-HTTP maintenance cost rises (e.g. betas)? Revisit at the M3 retro.
