# Settings Schema & Configuration Precedence

**Purpose and scope.** This is the authoritative catalog of every Rylow setting. For each one it gives the type, a safe default, which scopes may set it, its risk, and an example. It also defines precedence, merge semantics, JSON Schema publication, validation and migration. The settings live in `@rylow/protocol/settings` as a zod schema (one source), from which the JSON Schema is generated.
**Namespaces** come from [CANONICAL_SPEC §9](../CANONICAL_SPEC.md), plus additions recorded in `_audit/security-product-notes.md`: `tools.*`, `session.*`, `checkpoints.*`, `catalog.*` (see §12). Research date: 2026-11-15.

---

## 1. Facts and references
- OpenCode V2 layers permission rules globally and per agent. Its per-agent rules are *appended* after global ones rather than merged, and its config key was renamed between v1 and v2. That is a reminder to version our schema from day one. Source: https://opencode.ai/v2/docs/permissions/ (checked 2026-11-15, fast-changing).
- Codex keeps per-user config in `~/.codex/config.toml`, with sandbox network access under `[sandbox_workspace_write] network_access`. Source: https://learn.chatgpt.com/docs/sandboxing (checked 2026-11-15).
- JSON settings with `$schema` give editors such as VS Code free validation and completion. This is a design choice, not a sourced claim.

## 2. Files and scopes

| Scope | Code | File | Committed? | Who writes |
|---|---|---|---|---|
| Defaults | D | built into `@rylow/protocol` | – | – |
| User | U | `~/.rylow/settings.json` | no | user, `/settings`, `rylow config set` |
| Project | P | `<root>/.rylow/settings.json` | yes | user (Rylow writes only on explicit request) |
| Project local | L | `<root>/.rylow/settings.local.json` | no (added to `.git/info/exclude`) | user, approval "always" rules |
| Session | S | in memory; persisted in session `meta.json` for resume | – | `/settings` with "this session", `--config`, slash commands like `/model` |
| Environment | E | `RYLOW_*` and well-known vars | – | shell |
| CLI flags | F | `--model`, `--mode`, … | – | invocation |
| Managed | M | `/etc/rylow/managed-settings.json` · `/Library/Application Support/Rylow/managed-settings.json` · `%ProgramData%\Rylow\managed-settings.json` | – | admin |

## 3. Precedence and merge semantics

```mermaid
flowchart LR
  D[Defaults] --> U[User] --> P[Project] --> L[Project local] --> S[Session] --> E[Env] --> F[CLI flags] --> R[Resolved]
  M[Managed policy] -. locks and caps override everything .-> R
```

Values flow from left to right, and a later scope overrides an earlier one: **flags > env > session > project local > project > user > defaults**. Managed policy then applies **locks**, which fix a value and cause any other scope that sets it to be ignored with a warning, and **caps**, such as `permissions.maxMode` and `budget.maxCostUsd` ceilings.

Three restrictions apply on top of precedence:
1. **Scope restrictions.** A key may only be set from the scopes listed in its "Scopes" column. If it is set elsewhere, it is ignored and `/settings` and `rylow config validate` show a warning.
2. **Tighten-only keys (`P↓`).** Project scope may set these only to a *safer* value than the user value. Each key's ordering is defined below, for example `permissions.mode`: `plan < ask < auto-edit < auto < yolo`.
3. **Untrusted workspace.** Only `P↓` keys and `permissions.rules` entries with `effect: deny`/`ask` are read from project scope. Everything else from P and L is ignored until the workspace is trusted ([PERMISSIONS §6](../security/PERMISSIONS_AND_APPROVALS.md)).

**Merge semantics:**

| Type | Rule |
|---|---|
| Scalars | Override |
| Objects | Deep merge, key by key |
| Arrays | **Replace** by default. Exceptions below are **append** (union, de-duplicated, order = lower scope first): `permissions.rules`, `permissions.deny`, `permissions.ask`, `permissions.allow`, `permissions.additionalDirectories` (append from U and L only), `context.exclude`, `web.deniedDomains`, `sandbox.denyDomains`, `skills.disabled`, `mcp.disabledServers` |
| Explicit removal | `"key": null` in a higher scope resets the key to its default (not allowed for locked keys) |

Each resolved value records its **origin** (`scope`, file, JSON pointer). `rylow config validate --explain` and `/settings` display it.

## 4. File format, schema, validation and migration

```jsonc
// ~/.rylow/settings.json
{
  "$schema": "https://rylow.dev/schema/settings-v1.json",   // also shipped in the package: node_modules/@rylow/cli/schema/settings-v1.json
  "settingsVersion": 1,
  "model": { "main": "anthropic/claude-sonnet-5-5", "summarize": "google/gemini-3.5-flash-lite" },
  "effort": "medium",
  "permissions": { "mode": "auto-edit", "deny": ["shell(git push --force*)"] },
  "theme": { "name": "auto" }
}
```

- **Parser:** JSONC (comments and trailing commas allowed). Rylow keeps comments when it writes, through a minimal-edit writer that changes only the target JSON pointer. If that fails, it shows a diff and asks before rewriting the whole file.
- **Validation:** zod `safeParse` per scope. An invalid key is ignored and logged. Other keys from the same file still apply, *except* a managed file that fails to parse, which **fails closed**: `permissions.maxMode=plan` and `shell.enabled=false`. Unknown keys produce a warning, not an error (forward compatibility), and are kept on rewrite.
- **Schema publication:** `schema/settings-v1.json` is generated with `z.toJSONSchema` at build time, shipped in the package, and published at a stable URL from the project website/GitHub Pages (free). The `$schema` URL is informational only; Rylow never fetches it.
- **Migration:** each file carries `settingsVersion` (missing means `1`). On load, `migrate(fromVersion → current)` runs pure functions in `@rylow/protocol/settings/migrations/NNN-*.ts`. Migrated files are written back only after the user confirms (interactive) or `rylow config migrate` runs, with a backup `settings.json.bak-<ts>`. Each migration is unit-tested with fixtures. A newer `settingsVersion` than the binary supports means read-only use plus a warning to update Rylow.

## 5. Settings catalog

Scopes: **U** user · **P** project · **P↓** project tighten-only · **L** local · **S** session · **M** managed · **E/F** via env or flag where noted. Risk: ⚠ means a value that weakens safety or can cost money.

### 5.1 `model.*` (owner doc: [providers/MODEL_CATALOG.md](../providers/MODEL_CATALOG.md), [agent/ROUTING_AND_BUDGETS.md](../agent/ROUTING_AND_BUDGETS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `model.main` | model ref | unset (onboarding asks; `mock/echo` in CI) | U P L S M F E(`RYLOW_MODEL`) | Primary loop model |
| `model.plan` | model ref | = `main` | U P L S | |
| `model.subagent` | model ref | = `main` | U P L S | |
| `model.review` | model ref \| model ref[] | = `main` | U P L S | A list means multi-model review ⚠ cost |
| `model.summarize` | model ref | cheapest model of the same provider as main with window ≥ 64k and JSON schema support, else main | U P L S | Compaction T1, web extraction |
| `model.title` | model ref | = summarize | U P L S | |
| `model.effortOverride` | string | unset | U L S | Native effort value outside the five Rylow levels (e.g. `xhigh`). Accepted only if the model lists it |
| `model.unknownWindowDefault` | int | `32768` | U M | Window assumed when the catalog doesn't know it |
| `model.catalogRefreshHours` | int | `168` | U M | |
| `model.catalogRemote` | bool | `false` | U M | Opt-in data-only catalog updates from the Rylow repo (sha256-verified) |

`effort` (top-level key): `minimal|low|medium|high|max`, default `medium`, scopes U P L S F E. Hidden or rejected when unsupported by the model ([CANONICAL_SPEC §11](../CANONICAL_SPEC.md)).

### 5.2 `providers.*` (owner doc: [providers/AUTH_AND_CREDENTIALS.md](../providers/AUTH_AND_CREDENTIALS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `providers.<id>.enabled` | bool | `true` if credentials exist | U L M | |
| `providers.<id>.baseUrl` | URL | built-in | **U M only** ⚠ | Project scope forbidden (key-exfiltration vector). Non-TLS remote URLs are refused unless loopback/private and `allowInsecure` |
| `providers.<id>.allowInsecure` | bool | `false` | U ⚠ | |
| `providers.<id>.apiKeyEnv` | string | per [CANONICAL_SPEC §12](../CANONICAL_SPEC.md) | **U M only** | |
| `providers.<id>.apiKeyCommand` | string | unset | **U only** | e.g. `op read op://dev/openai/key`. Runs without a shell, with the stdout trimmed, and is never logged (M3) |
| `providers.<id>.headers` | object | `{}` | **U M only** | Extra headers. Values are redacted in logs |
| `providers.<id>.profile` | string | `"default"` | U L S | Selects the keychain account |
| `providers.<id>.models` | ModelInfo[] (partial) | `[]` | U | User-defined or overridden catalog entries |
| `providers.<id>.quirks` | object | built-in | U | zod-validated. Unknown keys rejected |
| `providers.<id>.maxRetries` | int | `5` | U | |
| `providers.<id>.timeoutMs` | int | provider default | U | Request timeout (non-streaming phases) |
| `providers.<id>.region` | string | provider default | U L | qwen, moonshot, bedrock, vertex (intl vs China endpoints, cloud regions) |
| `providers.<id>.tier` | `"free"\|"paid"\|"unknown"` | `"unknown"` | U | Generalizes `providers.google.tier`. Drives data-use warnings |
| `providers.<id>.approvedProjectOverrides` | object | `{}` | **U only** (written by Rylow) | Project overrides the user explicitly approved |
| `providers.<id>.idleTimeoutMs` | int | `120000` | U | Stream idle timeout |
| `providers.<id>.maxResponseBytes` | int | `33554432` | U | |
| `providers.<id>.quota` | `{rpm?, rpd?}` | unset | U | Display-only local counter |
| `providers.openai.chatgptSignIn` | bool | `false` | U M | Hidden until a Rylow client ID is approved |
| `providers.google.tier` | `"free"\|"paid"\|"unknown"` | `"unknown"` | U | Drives the data-use warning |
| `providers.anthropic.serverFallbacks` | bool | `false` | U | |
| `providers.credentialStore` | `"auto"\|"keychain-only"\|"file"` | `"auto"` | U M | See [SECRETS_PRIVACY_AUDIT §2](../security/SECRETS_PRIVACY_AUDIT.md) |
| `providers.custom` | `{ "<name>": {family, baseUrl, apiKeyEnv?, models?} }` | `{}` | U | Creates `custom-<name>` |

### 5.3 `permissions.*` (owner doc: [security/PERMISSIONS_AND_APPROVALS.md](../security/PERMISSIONS_AND_APPROVALS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `permissions.mode` | `plan\|ask\|auto-edit\|auto\|yolo` | `auto-edit` (trusted workspace), `plan` (untrusted) | U P↓ L S M F E(`RYLOW_MODE`) | ⚠ `auto`/`yolo` can only come from U, S or F. Order for P↓: plan < ask < auto-edit < auto < yolo |
| `permissions.allowYolo` | bool | `false` | **U M only** ⚠ | Required for `yolo` |
| `permissions.maxMode` | mode | unset | **M only** | Cap |
| `permissions.rules` | Rule[] | `[]` | U P L S M (append) | Project `allow` rules for R3 are dropped. Untrusted: only deny/ask |
| `permissions.allow` / `.ask` / `.deny` | string[] shorthand `"tool(pattern)"`, e.g. `"shell(npm test)"`, `"read_file(**/secrets/**)"`, `"web_fetch(domain:*.corp.com)"` | `[]` | as `rules` | Expanded into `rules` at load |
| `permissions.additionalDirectories` | path[] | `[]` | U L S M (append); P may *propose* via the trust dialog | Extra jail roots |
| `permissions.protectInstructions` | bool | `true` | U M, P↓ | Writes to AGENTS.md/RYLOW.md become R3 |
| `permissions.disabledTools` | string[] | `[]` | U P L S M | Hidden from the model |
| `permissions.retrustOnChange` | bool | `true` | U M | Re-confirm when project settings or skills change |

### 5.4 `sandbox.*` (owner doc: [security/SANDBOXING.md](../security/SANDBOXING.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `sandbox.mode` | `off\|read-only\|workspace-write\|container` | macOS: `workspace-write`; Linux/WSL2: `workspace-write` if bwrap works, else `off`; Windows: `off` | U P↓ L M | ⚠ `off` is only valid from U, L or M |
| `sandbox.backend` | `auto\|srt\|native-minimal\|docker\|podman\|srt-windows` | `auto` | U M | |
| `sandbox.network` | `off\|allowlist\|on` | `allowlist` | U P↓ L M | |
| `sandbox.allowDomains` | string[] | package registries + GitHub (see SANDBOXING §4) | U L, P (needs trust) | |
| `sandbox.denyDomains` | string[] | `[]` | all (append) | Deny wins |
| `sandbox.failClosed` | bool | `false` | U M | |
| `sandbox.container.image` | string | `"node:24-bookworm"` | U P | |
| `sandbox.mcp` | bool | `false` | U M | Default for running stdio MCP servers sandboxed |

### 5.5 `shell.*` (owner doc: [agent/TOOLS.md](../agent/TOOLS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `shell.enabled` | bool | `true` | U P↓ L S M | `false` hides `shell`, `process_*` and `run_check` |
| `shell.dialect` | `auto\|bash\|pwsh\|cmd` | `auto` | U L | |
| `shell.windowsShell` | `pwsh\|powershell\|cmd` | `pwsh` if present, else `powershell` | U L | |
| `shell.envAllowlist` | string[] | see SANDBOXING §4 | U M | Secret-looking names are always filtered |
| `shell.envPassthrough` | string[] | `[]` | U L ⚠ | Named secrets passed through. Shown with 🔑 in approvals |
| `shell.safeCommands` | string[] | `[]` | **U M only** ⚠ | Treat these commands as R0 |
| `shell.dangerousCommands` | string[] | `[]` | all (append) | Treat as R3 |
| `shell.maxOutputBytes` | int | = `tools.maxOutputBytes` | U P | Cap on what is sent to the model |
| `shell.defaultTimeoutMs` | int | `120000` | U P | Foreground `shell` timeout |
| `shell.killGraceMs` | int | `2000` | U | SIGTERM → SIGKILL |
| `shell.productionHosts` | glob[] | `[]` | U L | Interim home for `db.productionHosts` (see notes). Even reads against matching hosts ask, with a PROD badge |
| `shell.maxBackgroundProcesses` | int | `4` | U P↓ | |
| `shell.keepProcessesOnExit` | bool | `false` | U | |
| `shell.pty` | bool | `false` | U | Out of scope for v1 (reserved) |

### 5.6 `tools.*` (*added namespace*)

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `tools.maxOutputBytes` | int | `30000` | U P | Global cap per tool result sent to the model. Keeps the first 30% and last 70%, with an artifact ref for the rest |
| `tools.timeoutMs` | int | `120000` | U P | Default timeout for tools without their own (`shell` uses `shell.defaultTimeoutMs`, `run_check` uses `checks.timeoutMs`, MCP uses `mcp.defaultTimeoutMs`) |

### 5.7 `context.*` (owner doc: [agent/CONTEXT_ENGINEERING.md](../agent/CONTEXT_ENGINEERING.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `context.maxTokens` | int \| null | `200000` (`null` = use the full model window) | U P L S | Cap on cost and context rot. Applies even to 1M-window models; raise deliberately (`/context` shows the cost impact) |
| `context.reservedOutputTokens` | int | `min(maxOutput, 16000)` | U P L S | |
| `context.compactAt` | number 0.3–0.95 | `0.75` | U P L S | Fraction of the effective budget |
| `context.autoCompact` | bool | `true` | U P L S | When `false`, the user is asked at 0.92 |
| `context.recentTurns` | int | `6` | U P L S | |
| `context.workingSetMaxTokens` | int | `24000` | U P L S | |
| `context.repoMapMaxTokens` | int | `4000` | U P L S | |
| `context.ledgerMaxTokens` | int | `6000` | U P L S | |
| `context.instructionsMaxTokens` | int | `6000` | U P | Per instruction file |
| `context.maxSummaries` | int | `4` | U P | Older summaries merge into epochs |
| `context.verifySummaries` | `heuristic\|llm` | `heuristic` | U P | `llm` ⚠ costs extra |
| `context.providerCompaction` | bool | `false` | U L | Use provider-native compaction (e.g. OpenAI Responses) in addition to Rylow's own |
| `context.exclude` | glob[] | `[]` | U P L (append) | Plus `.gitignore`, `.ignore`, `.rylowignore` |
| `context.semanticIndex.enabled` | bool | `false` | U P L | |
| `context.semanticIndex.provider` | provider id | unset | U L ⚠ | Must be set explicitly. Shows a cost estimate for hosted providers |

### 5.8 `memory.*` (owner doc: [agent/PROJECT_MEMORY_AND_SESSIONS.md](../agent/PROJECT_MEMORY_AND_SESSIONS.md))

| Key | Type | Default | Scopes |
|---|---|---|---|
| `memory.enabled` | bool | `true` | U P L |
| `memory.autoAccept` | bool | `false` | U L |
| `memory.commit` | bool | `false` | U P |
| `memory.maxTokens` | int | `1500` | U P |
| `memory.staleFacts` | `warn\|drop` | `warn` | U P |
| `memory.progressFile` | bool | `false` | U P L |
| `memory.userPreferences` | `ask\|always\|never` | `ask` | U |

### 5.9 `agents.*` (owner doc: [agent/MULTI_AGENT.md](../agent/MULTI_AGENT.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `agents.enabled` | bool | `true` | U P↓ L S M | |
| `agents.maxConcurrent` | int 1–8 | `3` | U P↓ L S M | |
| `agents.maxDepth` | int 1–3 | `1` | U P↓ M | Hard cap 3 |
| `agents.maxPerTask` | int | `6` | U P↓ L S | |
| `agents.maxPerSession` | int | `30` | U P↓ | |
| `agents.defaultTokenShare` | number | `0.2` | U P | |
| `agents.defaultTimeoutSec` | int | `900` | U P | |
| `agents.defaultMaxTurns` | int | `40` | U P | |
| `agents.subagentMode` | mode | `auto-edit` for worktree writers, `plan` for read-only roles | U P↓ M | Cap on the subagent's effective mode |
| `agents.worktrees` | bool | `true` | U P L | Writers use git worktrees (requires a git repo) |
| `agents.allowWritersWithoutWorktree` | bool | `false` | U ⚠ | |
| `agents.worktreeDir` | path | `../.rylow-worktrees` | U L | |
| `agents.keepWorktrees` | `never\|on-failure\|always` | `on-failure` | U L | |
| `agents.background` | bool | `false` | U L | Allows `rylow run --background` |
| `agents.backgroundTimeoutSec` | int | `7200` | U | |
| `agents.confirmAboveUsd` | number | `0.50` | U | |
| `agents.autoPlan` | bool | `true` | U P | |
| `agents.toolConcurrency` | int | `8` | U | Parallel R0 tool calls |
| `agents.personas` | `{ "<id>": {model?, effort?, tools?, mode?, prompt?} }` | built-in roles | U P | Also loaded from `.rylow/agents/*.md` |
| `agents.reviewValidateTop` | int | `0` | U P | Renamed from `review.validateTop` (see notes) |

### 5.10 `routing.*` (owner doc: [agent/ROUTING_AND_BUDGETS.md](../agent/ROUTING_AND_BUDGETS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `routing.mode` | `off\|suggest\|auto` | `suggest` | U L S | `suggest` = propose a model per task class and **ask**. `auto` switches only among `allowedModels` ⚠. The directive's "routing.autoSelect" maps to this key |
| `routing.autoAccept.<class>` | bool | `false` | U L | Accept suggestions for one class without asking |
| `routing.classes.<class>` | model ref | unset | U P L | Classes: `question`, `edit-small`, `edit-large`, `debug`, `docs`, `review` |
| `routing.allowedModels` | model ref[] | `[]` | U L | Pool for `auto` |
| `routing.fallback` | `{ "<role>": modelRef[] }` | `{}` | U L | |
| `routing.allowedProviders` | provider id[] | all providers with credentials | U L M (M = cap) | |
| `routing.allowCrossProviderFallback` | bool | `true` (configured and data-policy-passing providers only) | U M | |
| `routing.maxRetries` | int | `5` | U | |
| `routing.retryBaseMs` | int | `500` | U | |

### 5.11 `budget.*` (owner doc: [agent/ROUTING_AND_BUDGETS.md](../agent/ROUTING_AND_BUDGETS.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `budget.maxCostUsd` | number | `2.00` per run/task | U P↓ L S M F(`--max-cost`) | Warn at 80%, then pause |
| `budget.sessionMaxCostUsd` | number | `10.00` | U P↓ L M | |
| `budget.dailyMaxCostUsd` | number \| null | `null` | U M | |
| `budget.providerMaxCostUsd.<id>` | number | unset | U M | |
| `budget.maxTurns` | int | `80` | U P↓ L S F(`--max-turns`) | |
| `budget.maxTokens` | int | `5000000` | U P↓ L S | Used when pricing is unknown |
| `budget.maxWallClockMs` | int | `3600000` | U P↓ L S | |
| `budget.subagentShare` | number | `0.2` | U | |
| `budget.confirmAboveUsd` | number | `0.50` | U L | Ask before expensive single actions |
| `budget.hostedApisEnabled` | bool | `true` | U M F(`--offline` sets false) | Global kill switch: false allows local providers only |

### 5.12 `checks.*` (owner doc: [agent/VERIFICATION_AND_RECOVERY.md](../agent/VERIFICATION_AND_RECOVERY.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `checks.enabled` | bool | `true` | U P↓ L S | |
| `checks.autoRun` | `off\|after-edit\|on-finish` | `on-finish` | U P L S | Alias for `checks.verifyOnFinish` behavior; `after-edit` runs fast checks (lint/typecheck) after each R1 batch |
| `checks.verifyOnFinish` | bool | `true` | U P L S | |
| `checks.commands.test` | string \| string[] | auto-detected | U P L | Project-defined commands need first-use approval (they run code) |
| `checks.commands.lint` | same | auto-detected | U P L | |
| `checks.commands.typecheck` | same | auto-detected | U P L | |
| `checks.commands.build` | same | auto-detected | U P L | |
| `checks.commands.format` | same | auto-detected | U P L | |
| `checks.maxFixAttempts` | int | `3` | U P L S | |
| `checks.timeoutMs` | int | `600000` | U P | |
| `checks.structuredReporters` | bool | `true` | U P | |
| `checks.scopeToChanged` | bool | `true` | U P | Run tests related to changed files first |
| `checks.fullRunOnFinish` | bool | `true` | U P | Full configured suite before declaring done |
| `checks.formatOnFinish` | bool | `false` | U P L | |
| `checks.reviewOnFinish` | bool | `false` | U P L | ⚠ extra model cost |

### 5.13 `git.*` and `checkpoints.*`

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `git.autoCommit` | bool | **`false`** | U L ⚠ | `git_commit` asks unless true |
| `git.commitTrailer` | string \| null | `null` | U P | e.g. a `Co-authored-by` line, opt-in |
| `git.protectedBranches` | string[] | `["main","master","release/*"]` | U P (append) | Commit/push to these is R3 |
| `git.preferGitMv` | bool | `true` | U P | |
| `git.trashRetentionDays` | int | `7` | U | `.rylow/trash` |
| `checkpoints.enabled` | bool | `true` | U M | Disabling ⚠ removes `/undo` |
| `checkpoints.retentionDays` | int | `30` | U | |
| `checkpoints.maxSizeMB` | int | `2048` | U | Prune oldest. VERIFICATION_AND_RECOVERY's `git.checkpointMaxSizeMB` maps here (see notes) |
| `checkpoints.maxFileMB` | int | `10` | U | Files larger than this are not snapshotted, with a warning. Was `git.checkpointMaxFileMB` |

### 5.14 `web.*` (owner doc: [integrations/GITHUB_VERCEL_WEB.md](../integrations/GITHUB_VERCEL_WEB.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `web.enabled` | bool | `true` | U P↓ L S M | |
| `web.searchProvider` | `auto\|brave\|tavily\|exa\|searxng\|none` | `auto` (first configured; else tool hidden) | U L | |
| `web.searxngUrl` | URL \| null | `null` | U L | |
| `web.allowedDomains` | string[] | `[]` | U L, P (needs trust) | |
| `web.deniedDomains` | string[] | `[]` | all (append) | Name chosen over `web.blockedDomains` (see notes) |
| `web.requireApprovalForNewDomains` | bool | `true` | U P↓ M | Applies to `web_fetch` |
| `web.allowPrivateNetwork` | bool | `false` | **U only** ⚠ | SSRF guard |
| `web.allowGitHubRead` | bool | `true` | U P↓ | |
| `web.maxFetchBytes` | int | `200000` | U | Download cap |
| `web.fetchMaxTokens` | int | `8000` | U P | Cap on content returned to the model |
| `web.fetchTimeoutMs` | int | `20000` | U | |
| `web.summarizeFetches` | bool | `true` | U P | Uses the summarize model |

### 5.15 `mcp.*` (owner doc: [integrations/MCP.md](../integrations/MCP.md))

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `mcp.enabled` | bool | `true` | U P↓ L M | |
| `mcp.servers.<name>` | `{ type?, command?, args?, env?, cwd?, url?, auth?, enabled?, sandbox?, timeoutMs?, exposure?, permission?, tools?: { allow?, deny? }, toolPermissions?: { "<tool>": {risk?, readOnly?} }, toolHashes? }` (field set owned by [integrations/MCP.md](../integrations/MCP.md)) | `{}` | U L; P (needs trust **and** per-server approval) | |
| `mcp.allowedServers` | string[] \| null | `null` (= any user-added) | **M** | Managed allowlist of server names/URLs |
| `mcp.disabledServers` | string[] | `[]` | all (append) | |
| `mcp.approvedProjectServers` | `{ "<projectId>:<name>": hash }` | `{}` | **U only** (written by Rylow) | |
| `mcp.startOnLaunch` | bool | `false` | U | |
| `mcp.startupTimeoutMs` | int | `20000` | U | |
| `mcp.defaultTimeoutMs` | int | `60000` | U | |
| `mcp.maxOutputBytes` | int | `100000` | U | Larger than the default tool cap because MCP results are often structured data. Still truncated with an artifact ref |
| `mcp.lazyThreshold` | int | `20` | U | Above this, only names and descriptions are sent |
| `mcp.maxToolsInContext` | int | `40` | U | |

### 5.16 `skills.*` (owner doc: [integrations/SKILLS.md](../integrations/SKILLS.md))

| Key | Type | Default | Scopes |
|---|---|---|---|
| `skills.enabled` | bool | `true` | U P↓ L M |
| `skills.allowProjectSkills` | bool | `true` (still needs trust) | U M |
| `skills.honorAllowedTools` | `ask\|never\|trusted` | `ask` | U M |
| `skills.indexMaxTokens` | int | `2000` | U |
| `skills.indexes` | URL[] | official index | U M |
| `skills.disabled` | string[] | `[]` | all (append) |
| `skills.autoUpdateCheck` | bool | `false` (when true: check only, never auto-install) | U |

### 5.17 `lsp.*` (owner doc: [integrations/ACP_AND_LSP.md](../integrations/ACP_AND_LSP.md))

| Key | Type | Default | Scopes |
|---|---|---|---|
| `lsp.enabled` | bool | `true` (uses installed servers only) | U P↓ L |
| `lsp.servers` | `{ "<lang>": {command, args?, extensions?, rootMarkers?} }` | built-in conventional commands | U; P (needs trust, executes binaries) |
| `lsp.diagnosticsAfterEdit` | bool | `true` | U P |
| `lsp.diagnosticsWaitMs` | int | `1500` | U |
| `lsp.maxDiagnosticsPerFile` | int | `20` | U |
| `lsp.idleShutdownMs` | int | `600000` | U |

### 5.18 `session.*` (*added namespace*)

| Key | Type | Default | Scopes |
|---|---|---|---|
| `session.retentionDays` | int (0 = forever) | `90` (startup sweep, one-time notice before the first deletion) | U |
| `session.inlineOutputBytes` | int | `8192` | U |

### 5.19 `privacy.*` and `telemetry.*`

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `telemetry.enabled` | bool | **`false`** | U M | No telemetry code exists in v1 |
| `privacy.warnOnFreeTier` | bool | `true` | U M | |
| `privacy.acknowledged.<provider>.<projectId>` | `{ at: ISO date, noteHash }` | unset | **U (written by Rylow)** | Free-tier data-use consent. Re-asked when the provider's note text hash changes. Supersedes `providers.<id>.dataPolicyAcknowledged` (see notes) |
| `privacy.blockedProviders` | provider id[] | `[]` | U P↓ L M (append) | |
| `privacy.secretPatterns` | regex string[] | `[]` | U M (append) | Extra redaction patterns |
| `privacy.logRetentionDays` | int | `14` | U M | |
| `privacy.auditRetentionDays` | int | `365` | U M | |
| `privacy.auditIncludePaths` | bool | `false` | U M | Absolute paths instead of the project-id hash |
| `privacy.encryptCredentialsFile` | bool | `false` | U | Passphrase-encrypt the fallback credentials file. Breaks headless use |

### 5.20 `ui.*`, `theme.*`, `keybindings.*`, `aliases.*` (owner docs: [tui/](../tui/))

| Key | Type | Default | Scopes |
|---|---|---|---|
| `ui.renderer` | `auto\|pi-tui\|ink\|plain` | `auto` | U S |
| `ui.screen` | `inline\|fullscreen` | `inline` | U S |
| `ui.layout` | `auto\|single\|split` | `auto` | U S |
| `ui.bracketedPaste` | bool | `true` | U |
| `ui.probe` | bool | `true` | U |
| `ui.interruptOnSend` | bool | `false` | U |
| `ui.resumePromptMaxAgeHours` | int | `72` | U |
| `ui.colorDepth` | `auto\|truecolor\|256\|16\|none` | `auto` (NO_COLOR respected) | U S F(`--no-color`) |
| `ui.unicode` | `auto\|full\|basic\|ascii` | `auto` | U |
| `ui.symbols` | `auto\|unicode\|nerdfont\|ascii` | `auto` (Nerd Font never auto-enabled) | U F(`--ascii`) |
| `ui.borderStyle` | `rounded\|square\|heavy\|none` | `rounded` | U |
| `ui.density` | `comfortable\|compact` | `comfortable` | U |
| `ui.reducedMotion` | `auto\|true\|false` | `auto` | U |
| `ui.paintBackground` | bool | `false` | U |
| `ui.terminalBackground` | `leave\|set` | `leave` (OSC 11 set is opt-in, restored on exit) | U |
| `ui.terminalForeground` | color \| null | `null` | U |
| `ui.statusline` | `{ items: string[], position?: "bottom" }` | `["model","effort","mode","context","cost","agents","sandbox"]` | U P |
| `ui.showReasoning` | `collapsed\|expanded\|hidden` | `collapsed` | U S |
| `ui.toolOutputPreviewLines` | int | `3` | U |
| `ui.pasteCollapseLines` | int | `10` | U |
| `ui.historySize` | int | `1000` | U |
| `ui.maxFps` | int | `30` | U |
| `ui.probeTimeoutMs` | int | `150` (400 over SSH) | U |
| `ui.mouse` | bool | `false` | U |
| `ui.clipboard` | `off\|osc52\|native` | `off` | U |
| `ui.hyperlinks` | `auto\|true\|false` | `auto` | U |
| `ui.notifications` | `off\|bell\|osc9\|system` | `bell` on long-task completion | U |
| `ui.screenReader` | bool | `false` | U |
| `theme.name` | string | `"auto"` | U S F E(`RYLOW_THEME`); P only if `theme.allowProjectTheme` |
| `theme.dark` / `theme.light` | string | `rylow-dark` / `rylow-light` | U |
| `theme.appearance` | `auto\|dark\|light` | `auto` | U |
| `theme.overrides` | partial token map | `{}` | U; P only if `theme.allowProjectTheme` |
| `theme.allowProjectTheme` | bool | `false` | U |
| `keybindings.preset` | `default\|emacs\|vim` | `default` | U |
| `keybindings.bindings.<action>` | key chord string \| string[] | defaults ([COMMANDS §5](COMMANDS.md)) | U |
| `keybindings.kittyProtocol` | `auto\|on\|off` | `auto` | U |
| `keybindings.escTimeoutMs` | int | `30` | U |
| `aliases.<name>` | string (slash-command expansion) | `{}` | U P L |

### 5.21 `update.*`

| Key | Type | Default | Scopes | Notes |
|---|---|---|---|---|
| `update.checkOnStartup` | bool | `true` | U M | At most once per 24 h, non-blocking, a single GET to the npm registry for `@rylow/cli` dist-tags. Disabled by `--offline` and `CI`. **Never auto-installs** |
| `update.channel` | `latest\|next` | `latest` | U | |

### 5.22 `catalog.*` (*added namespace*, owner doc: [providers/MODEL_CATALOG.md](../providers/MODEL_CATALOG.md))

| Key | Type | Default | Scopes |
|---|---|---|---|
| `catalog.overrides` | `{ "<ref>": Partial<ModelInfo> }` | `{}` | U |
| `catalog.pricing` | `{ "<ref>": {inputPerM, outputPerM, cachedInputPerM?} }` | `{}` | U |

## 6. Example configurations

**Cautious team project (committed `.rylow/settings.json`):**
```jsonc
{
  "settingsVersion": 1,
  "permissions": { "mode": "ask", "deny": ["shell(git push*)", "read_file(**/fixtures/prod-dump/**)"] },
  "checks": { "commands": { "test": "npm test", "lint": "npm run lint", "typecheck": "npx tsc --noEmit" } },
  "agents": { "maxConcurrent": 2 },
  "budget": { "maxCostUsd": 1.0 },
  "context": { "exclude": ["dist/**", "**/*.snap"] }
}
```

**Zero-cost local setup (user settings):**
```jsonc
{
  "model": { "main": "ollama/qwen3-coder", "summarize": "ollama/qwen3-coder" },
  "budget": { "hostedApisEnabled": false },
  "context": { "maxTokens": 32768 },
  "web": { "searchProvider": "none" }
}
```
*The model ID `qwen3-coder` is illustrative. Use whatever `ollama list` shows.*

**Managed policy:**
```jsonc
{ "permissions": { "maxMode": "auto-edit", "allowYolo": false }, "routing": { "allowedProviders": ["anthropic", "ollama"] },
  "telemetry": { "enabled": false }, "locks": ["permissions.maxMode", "routing.allowedProviders"] }
```
`locks` is valid only in managed scope.

## 7. Interactive `/settings`
- Tabs: **General · Models · Permissions · Context · Agents · Integrations · UI · Privacy**. Each row shows the value, its origin scope chip (`U`, `P`, `L`, `S`, `M`), and a lock icon if managed.
- Editing asks which scope to write: **this session**, **project local**, **project**, or **user**. Keys not permitted at a scope are greyed out with the reason.
- ⚠ keys show their risk text before saving. Weakening safety (e.g. `sandbox.mode: off`) requires typed confirmation.
- `/settings <key>` jumps to a key, with fuzzy search.

## 8. Failure modes and security
| Failure | Handling |
|---|---|
| Malicious project settings | Scope rules, tighten-only keys, trust gate ([THREAT_MODEL T-MS-1](../security/THREAT_MODEL.md)) |
| Syntax error in user settings | Start with defaults for that file, show an error banner with line and column; never overwrite |
| Concurrent edits (two Rylow windows) | Writes use a temp file and rename with an mtime check. On conflict, re-read, re-apply the single-pointer edit, retry once |
| Downgrade after migration | `.bak` files plus `settingsVersion` check (§4) |

## 9. Dependencies and licensing
zod (MIT), and a JSONC parser: implement the minimal tokenizer in-house or use `jsonc-parser` (MIT, Microsoft). Decide at M1 and record the choice in DECISIONS.md.

## 10. Acceptance criteria and tests
- The schema generated from zod equals the checked-in `schema/settings-v1.json` (CI diff check).
- Precedence matrix test: for 20 representative keys, set them in every scope and assert the resolved value and origin.
- Tighten-only test: project `permissions.mode: "yolo"` resolves to the user value. Project `sandbox.mode: "off"` is ignored with a warning.
- Append-array test: user `permissions.deny` + project `permissions.deny` gives the union.
- Migration test: a v0 fixture migrates to v1 with a backup created.
- Comment preservation: `rylow config set ui.density compact` on a commented file changes one line.
- Every key in this document exists in the zod schema, and vice versa. A script parses this Markdown's tables and compares them with the schema keys.

## 11. Open questions
1. `budget.maxCostUsd` default of $2 per run versus $0.50 (owner decision; see ROUTING_AND_BUDGETS).
2. `session.retentionDays` default of 90 days versus keeping forever. Deleting user history by default may surprise users. Owner decision.
3. Should `checks.autoRun: after-edit` be the default for TS/JS projects where typecheck is fast? Measure in M2.

## 12. Namespace additions vs CANONICAL_SPEC §9
`tools.*`, `session.*`, `checkpoints.*`, `catalog.*` and top-level `locks` (managed only) were added. Recorded in `_audit/security-product-notes.md` for the parent to fold into CANONICAL_SPEC.
