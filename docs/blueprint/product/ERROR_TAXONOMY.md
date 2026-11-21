# Error Taxonomy

**Purpose and scope.** This is the single catalog of Rylow error codes. It covers their class, whether they are retryable, who sees them (the model, the user, or both), the exit-code mapping, and the rules for writing user-facing messages. It expands [ARCHITECTURE §10](../ARCHITECTURE.md). Tool-level codes are owned by [agent/TOOLS.md §2.1](../agent/TOOLS.md), provider mapping by [providers/PROVIDER_ADAPTERS.md §8](../providers/PROVIDER_ADAPTERS.md), and headless outcomes by [agent/AGENT_LOOP.md §8](../agent/AGENT_LOOP.md). This file aggregates them, and if they disagree, the owner document wins and this file is fixed.
**Code location:** `@rylow/protocol/errors.ts` holds the enum, the zod schema and the message templates. Research date: 2026-11-15.

---

## 1. Facts and references
- HTTP status semantics for retries follow RFC 9110. `Retry-After` is honored, and OpenRouter success responses carry no `X-RateLimit-*` headers, so the client must back off without headers. Source: https://openrouter.ai/docs/api/reference/limits (checked 2026-11-15).
- DeepSeek thinking mode returns HTTP 400 when `reasoning_content` is not replayed and tools are present. This is a codec bug, not a retryable error. Source: https://api-docs.deepseek.com/guides/thinking_mode/ (checked 2026-11-15).
- MCP 2026-07-28 removed SSE resumability (`Last-Event-ID`), so a broken stream must be re-issued. Source: https://modelcontextprotocol.io/specification/2026-07-28/changelog (checked 2026-11-15).

## 2. Error shape

```ts
// @rylow/protocol/errors.ts
export type ErrorClass =
  | "provider" | "context" | "tool" | "policy" | "sandbox" | "auth" | "agent"
  | "budget" | "config" | "usage" | "store" | "integration" | "privacy" | "internal";

export interface RylowError {
  code: string;            // UPPER_SNAKE, optional "/subcode" (e.g. "PROVIDER_REQUEST/param")
  class: ErrorClass;
  retryable: boolean;      // can the *harness* retry automatically?
  userMessage: string;     // short, actionable, no secrets, no stack
  detail?: string;         // technical detail (redacted); shown in /doctor, logs, --json
  hint?: string;           // next step for the user or the model
  cause?: { code?: string; message: string; status?: number; provider?: string }; // redacted upstream error
  audience: "model" | "user" | "both";
  eventId?: string;        // error.raised event id
}
```

Every error is emitted as an `error.raised` event, written to the log after redaction, and shown according to `audience`:
- **`model`**: returned as a tool result `{ok:false, error}` so the model can correct itself. The UI shows it collapsed in the tool card.
- **`user`**: shown as a banner or status line. The model does not see it.
- **`both`**: shown to the user, and the model also gets a short system note.

## 3. Catalog

### 3.1 Provider (`class: provider`)
| Code | Trigger | Retryable | Audience | Harness behavior |
|---|---|---|---|---|
| `PROVIDER_RETRYABLE` | 408, 409, 425, 429, 500, 502, 503, 504, 529, network reset, `stream_idle` | yes | user (status) | Full-jitter backoff, base 500 ms, cap 30 s, max 5. `retry-after` ≤ 120 s is honored. Then `routing.fallback` if allowed |
| `PROVIDER_RETRYABLE/mid_stream` | failure after the first delta | yes (whole turn) | user | Partial message recorded `partial:true`, turn re-issued |
| `PROVIDER_AUTH` | 401, 403 | no | user | Prompt `/login`. Headless: exit 1 |
| `PROVIDER_REQUEST` | 400 (other) | no | both | Shown with redacted provider message |
| `PROVIDER_REQUEST/param` | 400 unknown or unsupported param | once | user (debug) | Codec negotiation strips the param and caches the quirk |
| `PROVIDER_QUOTA` | 402, insufficient credits, negative balance, free-tier daily cap | no | user | Show balance or quota where an API reports it (OpenRouter `/api/v1/key`) |
| `PROVIDER_MODEL_NOT_FOUND` | 404 model | no (one catalog refresh) | user | Suggest `rylow model refresh` or `/model` |
| `PROVIDER_REFUSAL` | `stop_reason: refusal` / `content_filter` | no | both | Show the refusal and offer `/model`. No silent re-route |
| `PROVIDER_POLICY_UNACKNOWLEDGED` | First send to a data-policy-flagged tier without consent | no | user | Interstitial. Headless: exit 3 |
| `PROVIDER_STREAM_PARSE` | Malformed SSE or JSON from the provider | yes (once) | user | Log the raw frame (redacted). Retry once, then fail |
| `PROVIDER_RESPONSE_TOO_LARGE` | Above `providers.<id>.maxResponseBytes` | no | user | Abort the stream |

### 3.2 Context (`class: context`)
| Code | Trigger | Retryable | Behavior |
|---|---|---|---|
| `CONTEXT_OVERFLOW` | Provider reports too many tokens | once | Force compaction T1 and retry. Then shrink the working set |
| `CONTEXT_FIXED_OVERFLOW` | Fixed sections (system, tools, instructions) exceed the budget (small local windows) | n/a | Degradation order per [CONTEXT_ENGINEERING §8](../agent/CONTEXT_ENGINEERING.md). If still too large, a user error telling them to pick a larger-window model |
| `CONTEXT_SUMMARY_INVALID` | T1 summary fails schema or ledger cross-check | yes (once) | Retry with a stricter prompt, then fall back to T0-only plus a raw truncation marker |

### 3.3 Tool (`class: tool`, audience `model` unless noted)
Owner: [agent/TOOLS.md §2.1](../agent/TOOLS.md).

| Code | Meaning |
|---|---|
| `TOOL_UNKNOWN` | No such tool. `hint` lists the nearest names |
| `TOOL_INVALID_INPUT` | zod validation failed, or malformed tool-call JSON |
| `PATH_OUTSIDE_WORKSPACE` | Resolved path escapes the allowed roots |
| `PATH_PROTECTED` | Protected path |
| `NOT_FOUND` · `ALREADY_EXISTS` · `IS_DIRECTORY` · `NOT_A_DIRECTORY` | Filesystem state |
| `BINARY_FILE` · `TOO_LARGE` | Content constraints |
| `STALE_READ` | File changed since the model last read it |
| `NOT_READ` | Overwrite or edit without a prior read |
| `EDIT_NO_MATCH` · `EDIT_AMBIGUOUS` | `edit_file` |
| `PATCH_PARSE` · `PATCH_CONFLICT` | `apply_patch`. Nothing is written |
| `TIMEOUT` | Time limit |
| `EXIT_NONZERO` | Command exit code ≠ 0. For `shell` this is information, not a failure. For `run_check` it means failure |
| `NETWORK_DISABLED` | `web.enabled=false` or `--offline` |
| `INTERRUPTED` | Process crashed mid-tool. Set on resume. Idempotent R0 tools may be auto-retried |
| `TOOL_INTERRUPTED` | An MCP stream broke and the tool was not auto-reissued (non-R0) |
| `CANCELLED` | User cancelled |
| `UNAVAILABLE` | Capability missing (no git, rg, index) with a fallback hint |

### 3.4 Policy (`class: policy`, audience `model`, user sees the denial in the tool card)
| Code | Meaning |
|---|---|
| `POLICY_DENIED` | A deny rule, the mode table, or a hard invariant |
| `POLICY_DENIED_BY_USER` | The user chose deny. The user's optional reason is included |
| `POLICY_SECRET_IN_URL` | Secret detected in an outbound URL or query |
| `POLICY_SCOPE_VIOLATION` | A setting from a disallowed scope was ignored (audience: user) |
| `POLICY_UNTRUSTED_WORKSPACE` | An R1+ action was attempted while untrusted (forced `plan`) |

### 3.5 Sandbox (`class: sandbox`)
| Code | Meaning | Behavior |
|---|---|---|
| `SANDBOX_UNAVAILABLE` | Probe failed (no bwrap, userns disabled, Windows) | `auto` → ask, or deny if `sandbox.failClosed` |
| `SANDBOX_START_FAILED` | Wrapper or proxy failed to start | Retry once, then as above |
| `SANDBOX_BLOCKED` | The command hit a sandbox restriction (write outside roots, blocked domain) | Offer: retry outside the sandbox (R3), allowlist the domain, or cancel |

### 3.6 Auth and credentials (`class: auth`, audience `user`)
`AUTH_KEYCHAIN_DENIED`, `AUTH_KEYCHAIN_UNAVAILABLE` (fallback used, notice), `AUTH_FILE_PERMISSIONS` (refuses to read the credentials file; prints the fix), `AUTH_KEY_INVALID` (validation call failed at login), `AUTH_OAUTH_STATE_MISMATCH`, `AUTH_OAUTH_TIMEOUT`, `AUTH_REFRESH_FAILED` (token revoked or rotated, so re-login), `AUTH_NOT_PERMITTED` (a login method the provider doesn't officially allow, e.g. Claude subscription OAuth).

### 3.7 Agents and orchestration (`class: agent`)
| Code | Audience | Meaning |
|---|---|---|
| `AGENT_DEPTH_EXCEEDED` | model | `delegate` beyond `agents.maxDepth` |
| `BUDGET_EXCEEDED` | model | `delegate` budget, concurrency or token slice exhausted (tool-level) |
| `AGENT_SCOPE_CONFLICT` | model | Overlapping write scopes between subagents |
| `AGENT_TIMEOUT` | both | Subagent exceeded `agents.defaultTimeoutSec`. A partial result is returned |
| `AGENT_RESULT_INVALID` | model | `SubagentResult` failed its schema. Repaired once by the summarize model, otherwise failed |
| `WORKTREE_FAILED` | both | `git worktree add` failed (dirty index, not a repo) |
| `BLOCKED_LOOP` | both | Doom-loop guard triggered a second time (headless exit 4) |
| `BLOCKED_CHECKS` | both | Checks still failing after `checks.maxFixAttempts` (headless exit 4) |

### 3.8 Budget (`class: budget`, audience `both`)
`BUDGET_COST_EXCEEDED`, `BUDGET_SESSION_COST_EXCEEDED`, `BUDGET_DAILY_COST_EXCEEDED`, `BUDGET_TURNS_EXCEEDED`, `BUDGET_TOKENS_EXCEEDED`, `BUDGET_WALLCLOCK_EXCEEDED`, `BUDGET_HOSTED_DISABLED` (a hosted provider was requested while `budget.hostedApisEnabled=false`). All of these lead to `budget.exceeded` and headless exit 5. Interactive mode offers "raise the limit to $X?".

### 3.9 Config and usage (`class: config` | `usage`, audience `user`)
`CONFIG_INVALID` (file and JSON pointer, line and column), `CONFIG_LOCKED` (managed lock), `CONFIG_VERSION_UNSUPPORTED` (newer `settingsVersion`), `CONFIG_MIGRATION_FAILED`, `USAGE_UNKNOWN_FLAG`, `USAGE_UNKNOWN_MODEL`, `USAGE_EFFORT_UNSUPPORTED`, `USAGE_NO_TTY`. All headless usage errors exit 2.

### 3.10 Store and session (`class: store`)
`STORE_WRITE` (disk full or permissions; the turn pauses), `STORE_CORRUPT_LINE` (line skipped with a warning), `INDEX_CORRUPT` (renamed to `index.sqlite.corrupt-<ts>` and rebuilt), `SESSION_LOCKED` (another process holds `session.lock`, so open read-only or fork), `CHECKPOINT_FAILED` (shadow git error; R1 batch blocked unless the user overrides, because edits without a checkpoint are unsafe).

### 3.11 Integrations (`class: integration`)
`MCP_START_FAILED`, `MCP_TIMEOUT`, `MCP_INPUT_REQUIRED` (headless MRTR prompt without `--yes`), `MCP_TOOL_CHANGED` (description hash changed, so re-approval is needed), `MCP_AUTH_REQUIRED`, `LSP_START_FAILED`, `LSP_TIMEOUT`, `ACP_PROTOCOL` (invalid JSON-RPC from the client), `SKILL_INVALID` (fails Agent Skills spec validation), `SKILL_UNTRUSTED`, `WEB_FETCH_BLOCKED` (private IP, denied domain, redirect loop), `WEB_SEARCH_UNCONFIGURED`.

### 3.12 Privacy (`class: privacy`)
Free-tier consent uses `PROVIDER_POLICY_UNACKNOWLEDGED` (§3.1; headless exit 3). `PRIVACY_PROVIDER_BLOCKED` (`privacy.blockedProviders`).

### 3.13 Internal (`class: internal`)
`INTERNAL` (a bug: log the redacted stack, keep the session alive, offer `/bug`), `INTERNAL_ASSERTION`, `INTERNAL_UNHANDLED` (process-level crash handler writes a `crash-<ts>.json`).

## 4. Headless exit codes
These are normative from [agent/AGENT_LOOP.md §8](../agent/AGENT_LOOP.md), and [COMMANDS.md §7](COMMANDS.md) shows the same table.

| Exit | Outcome | Typical codes |
|---|---|---|
| 0 | `done` | – |
| 1 | `error` | `INTERNAL*`, `PROVIDER_AUTH`, exhausted `PROVIDER_RETRYABLE`, `PROVIDER_QUOTA`, `PROVIDER_MODEL_NOT_FOUND`, `STORE_WRITE` |
| 2 | `usage` | `CONFIG_*`, `USAGE_*` |
| 3 | `needs_input` | `ask_user`, an approval required, `PROVIDER_POLICY_UNACKNOWLEDGED` (free-tier data-use consent), `MCP_INPUT_REQUIRED` |
| 4 | `blocked_loop` / `blocked_checks` | `BLOCKED_LOOP`, `BLOCKED_CHECKS` |
| 5 | `budget_exceeded` | `BUDGET_*` |
| 6 | `policy_denied` | All paths denied (`POLICY_*`) and the model gave up |
| 130 / 143 | `cancelled` | SIGINT / SIGTERM |

## 5. User-facing message guidelines
1. **What happened, then what to do.** "OpenAI rejected the API key (401). Run `/login openai` to update it."
2. **No secrets, no raw stack traces.** The `detail` goes to logs and `/doctor`. Upstream messages are redacted before display.
3. **Name the provider and model**, plus the setting that caused or can fix the problem (e.g. "`budget.maxCostUsd` is $2.00").
4. **Don't blame the user.** Say "This model doesn't support `max` effort", not "Invalid effort".
5. **One banner per root cause.** Collapse repeated retries into a single status line: "Retrying (3/5) in 4 s… OpenAI 429".
6. **Distinguish data-loss risk.** `STORE_WRITE` and `CHECKPOINT_FAILED` use the error color and pause work. Retryable errors use the warning color.
7. **Model-facing errors** stay short and structured (`code`, one-line `message`, `hint`) so they don't waste tokens.
8. **Localization:** v1 is English only. Messages are kept in a template table to make localization possible later.

## 6. Failure modes
- **Unknown upstream error shape:** map to `PROVIDER_REQUEST` and keep the raw redacted body in `detail`.
- **Error storms** (e.g. 50 subagent 429s): rate-limit the UI banners. The audit and logs still record every one.

## 7. Dependencies and licensing
None. This is pure TypeScript in `@rylow/protocol`.

## 8. Acceptance criteria and tests
- Every code in this file exists in `errors.ts` and has a message template. A CI script parses these tables and diffs them against the enum.
- Provider error-mapping table tests: mock HTTP responses for every row of §3.1 produce the right code and retry behavior (`providers/__tests__/errors.test.ts`).
- Headless exit-code tests: one scripted mock scenario per exit code.
- A redaction test: an upstream error body containing a canary key never reaches `userMessage`, logs, or `--json` output.

## 9. Open questions
1. Should `PROVIDER_QUOTA` on a free tier fall back automatically to a configured local model? Proposal: offer it interactively, never automatically (data and quality change).
2. Should there be a stable public error-code contract for the `--json` consumers of `rylow run`? Proposal: yes. Codes are semver-stable from 1.0, and the `/subcode` suffix may change.
