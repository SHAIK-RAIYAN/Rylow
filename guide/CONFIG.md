# Configuration

## Where settings live, lowest to highest precedence

1. Built-in defaults
2. User file: `~/.rylow/settings.json` (or `$RYLOW_HOME/settings.json`)
3. Project file: `<project>/.rylow/settings.json`
4. Local project file: `<project>/.rylow/settings.local.json`
5. Session overrides (for example from `/settings`, `/mode`)
6. Environment: `RYLOW_MODEL`, `RYLOW_MODE`, `RYLOW_THEME`, `RYLOW_EFFORT`, `RYLOW_MAX_TOKENS`
7. Command-line flags (`--model`, `--mode`, `--theme`, `--effort`)
8. Managed file (administrator): `%ProgramData%\Rylow\managed-settings.json` on Windows, `/Library/Application Support/Rylow/managed-settings.json` on macOS, `/etc/rylow/managed-settings.json` elsewhere. Rylow refuses to start if this file is unreadable or invalid.

Files may contain comments (JSONC). An invalid file layer is ignored with a warning. In an untrusted workspace, project and local files cannot grant permissions. A JSON schema is in `schemas/settings.schema.json`.

Project instructions are read from `AGENTS.md` in the workspace (`/init` creates a starter).

## Settings

Generated from the settings schema (`npm run gen:guide`). Nested keys are written with dots, so `ui.theme` means `{ "ui": { "theme": "..." } }`.

<!-- BEGIN GENERATED:settings -->
| Setting | Type / allowed values | Default |
| --- | --- | --- |
| `settingsVersion` | integer | `1` |
| `model.main` | string | `""` |
| `model.plan` | string |  |
| `model.subagent` | string |  |
| `model.review` | string |  |
| `model.summarize` | string |  |
| `model.title` | string |  |
| `model.effort` | "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max" |  |
| `model.recent` | string[] |  |
| `effort` | "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max" | `"high"` |
| `onboarding.completed` | boolean |  |
| `onboarding.completedAt` | string |  |
| `onboarding.skipped` | boolean |  |
| `permissions.mode` | "plan" \| "ask" \| "auto-edit" \| "auto" \| "yolo" | `"auto-edit"` |
| `permissions.allowYolo` | boolean | `false` |
| `permissions.additionalDirectories` | string[] | `[]` |
| `permissions.rules` | object[] | `[]` |
| `permissions.allowSecretRead` | string[] | `[]` |
| `sandbox.mode` | "auto" \| "off" \| "srt" \| "docker" | `"auto"` |
| `sandbox.enabled` | "auto" \| "on" \| "off" | `"auto"` |
| `sandbox.network` | "off" \| "allowlist" \| "on" | `"allowlist"` |
| `sandbox.allowedHosts` | string[] | `[]` |
| `sandbox.provider` | "auto" \| "none" \| "wsl" \| "docker" | `"auto"` |
| `sandbox.image` | string | `"node:22-bookworm"` |
| `audit.enabled` | boolean | `true` |
| `hooks.preToolUse` | string[] | `[]` |
| `hooks.postToolUse` | string[] | `[]` |
| `hooks.timeoutMs` | integer | `10000` |
| `shell.windowsShell` | "pwsh" \| "powershell" \| "cmd" \| "gitbash" | `"pwsh"` |
| `shell.maxOutputBytes` | integer | `30000` |
| `shell.envAllowlist` | string[] | `[]` |
| `shell.safeCommands` | string[] | `[]` |
| `shell.dangerousCommands` | string[] | `[]` |
| `tools.maxOutputTokens` | integer | `8000` |
| `tools.maxOutputBytes` | integer | `30000` |
| `tools.maxConcurrency` | integer | `8` |
| `context.maxTokens` | integer \| null | `200000` |
| `context.compactAt` | number | `0.8` |
| `context.repoMapInPrompt` | boolean | `true` |
| `context.semanticIndex.enabled` | boolean | `false` |
| `context.semanticIndex.provider` | string,null | `null` |
| `context.semanticIndex.model` | string | `"nomic-embed-text"` |
| `checkpoints.maxSizeMB` | integer | `500` |
| `checkpoints.maxFileMB` | integer | `50` |
| `checkpoints.retentionDays` | integer | `14` |
| `checks.verifyAfterEdit` | boolean | `true` |
| `checks.verifyKinds` | "test" \| "lint" \| "typecheck" \| "build" \| "format"[] | `["typecheck","test"]` |
| `checks.maxFixAttempts` | integer | `3` |
| `loop.greetingFastPath` | boolean | `true` |
| `loop.profile` | "auto" \| "small" \| "full" | `"auto"` |
| `memory.autoAccept` | boolean | `false` |
| `sessions.retentionDays` | integer | `30` |
| `sessions.maxTotalMb` | integer | `2048` |
| `agents.enabled` | boolean | `true` |
| `agents.maxConcurrent` | integer | `3` |
| `agents.maxDepth` | integer | `1` |
| `agents.maxPerTask` | integer | `6` |
| `agents.maxPerSession` | integer | `30` |
| `agents.keepWorktrees` | boolean | `false` |
| `agents.rerunOnConflict` | boolean | `true` |
| `agents.background` | boolean | `false` |
| `agents.backgroundTimeoutSec` | integer | `7200` |
| `budget.maxCostUsd` | number \| null | `null` |
| `budget.maxTurns` | integer | `200` |
| `budget.maxMinutes` | number \| null | `null` |
| `budget.maxTokens` | integer \| null | `null` |
| `budget.subagentShare` | number | `0.5` |
| `budget.hostedApisEnabled` | boolean | `true` |
| `routing.mode` | "off" \| "suggest" \| "auto" | `"suggest"` |
| `routing.fallback` | string[] | `[]` |
| `ui.theme` | string | `"auto"` |
| `ui.maxFps` | integer | `30` |
| `ui.paintBackground` | "auto" \| "on" \| "off" | `"auto"` |
| `ui.banner` | "big" \| "compact" | `"big"` |
| `ui.terminalBackground` | "off" \| "set" \| "force" | `"off"` |
| `ui.hyperlinks` | "auto" \| "on" \| "off" | `"auto"` |
| `ui.screenReader` | "auto" \| "on" \| "off" | `"auto"` |
| `ui.reducedMotion` | boolean | `false` |
| `ui.motion` | "full" \| "reduced" \| "off" | `"full"` |
| `ui.colors.accent` | string \| null |  |
| `ui.colors.text` | string \| null |  |
| `ui.colors.subtle` | string \| null |  |
| `ui.colors.border` | string \| null |  |
| `ui.colors.background` | string \| null |  |
| `ui.colors.success` | string \| null |  |
| `ui.colors.warning` | string \| null |  |
| `ui.colors.error` | string \| null |  |
| `ui.ascii` | boolean | `false` |
| `ui.mouse` | boolean | `true` |
| `ui.screen` | "fullscreen" \| "inline" | `"fullscreen"` |
| `ui.showReasoning` | "collapsed" \| "full" \| "hidden" | `"collapsed"` |
| `voice.enabled` | boolean | `false` |
| `voice.holdToTalk` | boolean | `true` |
| `voice.engine` | "local" \| "deepgram" | `"local"` |
| `voice.profile` | "light" \| "standard" \| "quality" | `"standard"` |
| `voice.language` | "en" \| "en-IN" \| "en-GB" \| "en-US" | `"en"` |
| `voice.device` | string | `""` |
| `voice.correction` | boolean | `true` |
| `voice.customTerms` | string[] | `[]` |
| `privacy.acknowledged` | object | `{}` |
| `mcp.enabled` | boolean | `true` |
| `mcp.servers` | object | `{}` |
| `mcp.defaultTimeoutMs` | integer | `60000` |
| `mcp.startupTimeoutMs` | integer | `20000` |
| `mcp.maxOutputBytes` | integer | `100000` |
| `mcp.lazyThreshold` | integer | `20` |
| `mcp.approvedProjectServers` | object | `{}` |
| `web.enabled` | boolean | `true` |
| `web.searchProvider` | "auto" \| "brave" \| "tavily" \| "exa" \| "searxng" \| "duckduckgo" | `"auto"` |
| `web.searxngUrl` | string,null | `null` |
| `web.allowKeylessSearch` | boolean | `true` |
| `web.maxFetchBytes` | integer | `200000` |
| `web.allowedDomains` | string[] | `[]` |
| `web.deniedDomains` | string[] | `[]` |
| `web.allowPrivateNetwork` | boolean | `false` |
| `web.allowGitHubRead` | boolean | `true` |
| `web.fetchTimeoutMs` | integer | `20000` |
| `lsp.enabled` | boolean | `true` |
| `lsp.servers` | object | `{"typescript":{"command":["typescript-language-server","-...` |
| `lsp.diagnosticsAfterEdit` | boolean | `true` |
| `lsp.diagnosticsWaitMs` | integer | `1500` |
| `lsp.maxDiagnosticsPerFile` | integer | `20` |
| `lsp.idleShutdownMs` | integer | `600000` |
| `providers` | object | `{}` |
| `network.connectTimeoutMs` | integer |  |
| `network.firstChunkTimeoutMs` | integer |  |
| `network.idleTimeoutMs` | integer |  |
| `network.requestTimeoutMs` | integer |  |
| `cache.anthropicTtl` | "5m" \| "1h" | `"5m"` |
| `update.checkOnStartup` | boolean | `true` |
| `telemetry.enabled` | boolean | `false` |
<!-- END GENERATED:settings -->

Note: the `network.*` timeouts are unset by default, so each provider keeps its own: hosted APIs
wait up to 120 s for the first data and stop after 120 s of silence; local engines (Ollama,
llama.cpp, vLLM, LM Studio, Jan) wait up to 10 minutes for the first data while a model loads.
A value you set applies to every provider.

Note: the `shell.*` settings are accepted but not read by any code yet (KI-032).

Note: the schema default for `permissions.mode` is `auto-edit`, but at startup Rylow uses `ask` unless a mode is set in a settings file, an environment variable or a flag, and always `ask` in an untrusted workspace.

## Themes

Built-in: `rylow-dark` (alias `dark`, the default), `rylow-light` (alias `light`), `oled` (pure black), `tokyo-night`, `nord`, `solarized-dark`, `solarized-light`, `high-contrast`, `rylow-mono`. Switch with `/theme <name>` or `ui.theme`. Colors are reduced to the terminal's color depth. Seen only in a virtual terminal so far (KI-022).

`ui.colors` overrides a few colors on top of any theme. Keys: `accent`, `text`, `subtle`, `border`, `background`, `success`, `warning`, `error`; each is a hex color such as `"#ff8800"` or `null`.

```json
{ "ui": { "theme": "nord", "colors": { "accent": "#ff8800" } } }
```

### Custom theme

Put a JSON file in `~/.rylow/themes/` (or `$RYLOW_HOME/themes/`). It is validated on startup; an invalid file is skipped with a warning.

```json
{
  "name": "my-theme",
  "extends": "rylow-dark",
  "appearance": "dark",
  "palette": { "accent": "#ff8800" },
  "tokens": { "heading": { "fg": "#ff8800", "bold": true } }
}
```

Fields: `name` (letters, digits, `.`, `-`, `_`), optional `extends` (a built-in or another custom theme), optional `appearance` (`dark`, `light` or `auto`), optional `palette` (name to hex color) and `tokens` (token name to `{ fg, bg, bold, italic, underline, dim }`). Unknown token names are ignored with a warning.

## Changing settings

`/settings` opens a full-screen view: sections on the left, options on the right. Type `/` to search every option, press Tab to save for this folder only, and `/settings mouse` jumps to the first match. Changes apply at once where they can (the screen says "Applies next start" where they cannot) and are saved to `~/.rylow/settings.json`, or to `.rylow/settings.json` with "This folder only". Keys are never shown; the Keys section only says connected, env or not set.

You can also ask Rylow in plain words ("use the light theme", "turn off mouse capture"). It uses the `update_settings` tool, shows a "Change settings?" card with each change as `old → new`, and applies it only after you approve. It cannot change keys, permissions, rules or the sandbox; those stay in `/settings`.
