# Repository Structure

**Purpose:** Define the exact layout of the `rylow` monorepo, following [CANONICAL_SPEC.md §2](../CANONICAL_SPEC.md), and the root configuration files.
**Rule:** Dependency arrows between packages follow the CANONICAL_SPEC table. A Biome `noRestrictedImports` config plus `scripts/check-deps.mjs` enforce them in CI.

---

## 1. Tree

```text
rylow/
├── package.json                  # private root; npm workspaces; scripts
├── package-lock.json
├── tsconfig.base.json            # strict, ESM, NodeNext, target ES2023
├── tsconfig.json                 # project references to all packages
├── biome.json                    # lint + format (single source)
├── vitest.workspace.ts           # one project per package
├── vitest.setup.ts               # global: network guard, fake-clock helpers
├── .editorconfig
├── .gitattributes                # * text=auto eol=lf; fixtures with CRLF marked -text
├── .gitignore
├── .nvmrc                        # 24
├── LICENSE                       # Apache-2.0 (owner decision)
├── NOTICE
├── README.md
├── AGENTS.md                     # rules for AI implementers (from handoff/AGENT_RULES.md)
├── IMPLEMENTATION_STATUS.md      # maintained by the implementer
├── DECISIONS.md                  # running decision log (ADR-lite)
├── KNOWN_ISSUES.md
├── CHANGELOG.md                  # generated from conventional commits at release
├── .agents/skills/               # implementer skills (copied from blueprint handoff/skills)
├── docs/
│   ├── blueprint/                # copy of build/rylow-blueprint (read-only reference)
│   ├── user/                     # user docs: install, commands, settings, themes, troubleshooting
│   ├── dev/                      # contributor docs
│   └── qa/terminal-matrix.md     # manual terminal verification results
├── schemas/
│   └── settings.schema.json      # generated from @rylow/protocol (npm run gen:schema)
├── scripts/
│   ├── check-deps.mjs            # enforce package dependency direction
│   ├── gen-schema.mjs            # zod → JSON Schema
│   ├── gen-notices.mjs           # THIRD_PARTY_NOTICES.md from installed licenses
│   ├── gen-fixtures.mjs          # build synthetic fixture repos
│   ├── pack-smoke.mjs            # npm pack + install + run smoke
│   └── release-check.mjs         # pre-release gate (versions, changelog, budgets)
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                # lint, typecheck, test matrix, build
│   │   ├── golden.yml            # TUI golden frames (nightly all OS)
│   │   ├── platform.yml          # install/run smoke on packed tarball
│   │   ├── bench.yml             # nightly rylow bench ci
│   │   └── release.yml           # tag → build → test → npm publish (OIDC, provenance)
│   ├── ISSUE_TEMPLATE/
│   └── pull_request_template.md
└── packages/
    ├── protocol/                 # @rylow/protocol
    │   ├── src/
    │   │   ├── events.ts         # event envelope + all event schemas (CANONICAL_SPEC §8)
    │   │   ├── messages.ts       # canonical content blocks (text,image,tool_call,tool_result,reasoning)
    │   │   ├── tools.ts          # ToolContract, RiskLevel (R0–R3), ToolResult
    │   │   ├── settings.ts       # settings zod schema + defaults + migrations/
    │   │   ├── errors.ts         # RylowError codes (product/ERROR_TAXONOMY.md)
    │   │   ├── ids.ts            # ulid-based ids: evt_, ses_, agt_
    │   │   └── index.ts
    │   └── test/
    ├── ai/                       # @rylow/ai
    │   ├── src/
    │   │   ├── sse.ts
    │   │   ├── codecs/
    │   │   │   ├── openai-chat.ts
    │   │   │   ├── openai-responses.ts
    │   │   │   ├── anthropic-messages.ts
    │   │   │   ├── google-genai.ts
    │   │   │   └── bedrock-converse.ts      # M5+
    │   │   ├── providers/                   # ProviderDef per provider id (quirks, baseUrl, auth)
    │   │   │   ├── openai.ts anthropic.ts google.ts deepseek.ts xai.ts mistral.ts qwen.ts
    │   │   │   ├── moonshot.ts zai.ts groq.ts openrouter.ts ollama.ts local.ts custom.ts mock.ts …
    │   │   ├── catalog/
    │   │   │   ├── seed-catalog.json        # dated, verifiedAt per entry
    │   │   │   ├── refresh.ts
    │   │   │   └── merge.ts
    │   │   ├── registry.ts
    │   │   ├── retry.ts
    │   │   ├── usage.ts                     # tokens + cost
    │   │   ├── effort.ts
    │   │   └── index.ts
    │   └── test/{contract,fixtures/<provider>/*.json,unit}
    ├── core/                     # @rylow/core
    │   ├── src/
    │   │   ├── loop/             # agent-runner.ts, turn.ts, stop.ts, doom-guard.ts, partition.ts
    │   │   ├── policy/           # engine.ts, rules.ts, modes.ts, trust.ts
    │   │   ├── tools/            # registry.ts, executor.ts (dispatch, approvals, audit)
    │   │   ├── context/          # budgeter.ts, manifest.ts, compaction/, ledger/, recall.ts, repo-map.ts
    │   │   ├── session/          # store.ts (jsonl), fold.ts, snapshot.ts, index-sqlite.ts, checkpoints.ts
    │   │   ├── orchestrator/     # delegate.ts, scheduler.ts, worktrees.ts, result-contract.ts
    │   │   ├── skills/           # discover.ts, validate.ts, trust.ts
    │   │   ├── memory/           # project-memory.ts, agents-md.ts
    │   │   ├── routing/          # roles.ts, fallback.ts, suggest.ts
    │   │   ├── prompts/          # system prompt fragments (original text, versioned)
    │   │   └── index.ts
    │   └── test/{unit,integration,security}
    ├── tools/                    # @rylow/tools
    │   ├── src/
    │   │   ├── fs/               # read-file.ts read-many.ts list-dir.ts glob.ts write-file.ts edit-file.ts apply-patch.ts move-path.ts delete-path.ts
    │   │   ├── search/           # grep.ts (rg + js fallback), semantic.ts
    │   │   ├── shell/            # shell.ts process.ts
    │   │   ├── git/              # status.ts diff.ts log.ts branch.ts commit.ts worktree.ts
    │   │   ├── checks/           # run-check.ts detect.ts
    │   │   ├── web/              # search.ts fetch.ts html-to-md.ts
    │   │   ├── meta/             # todo-write.ts ask-user.ts batch.ts recall.ts skill-load.ts memory-write.ts
    │   │   └── index.ts          # registers all built-ins with schemas + risk
    │   └── test/
    ├── sandbox/                  # @rylow/sandbox
    │   ├── src/
    │   │   ├── path-jail.ts
    │   │   ├── classifier/       # posix.ts powershell.ts cmd.ts rules.ts
    │   │   ├── runner.ts         # ProcessRunner: spawn, timeout, caps, env allowlist
    │   │   ├── redact.ts
    │   │   ├── providers/        # none.ts seatbelt-srt.ts bwrap-srt.ts docker.ts windows-srt.ts(opt-in)
    │   │   └── index.ts
    │   └── test/security/
    ├── integrations/             # @rylow/integrations
    │   ├── src/
    │   │   ├── mcp/              # client-manager.ts, oauth.ts, tool-bridge.ts
    │   │   ├── acp/              # server.ts, event-mapping.ts
    │   │   ├── lsp/              # client.ts, servers.ts, diagnostics.ts
    │   │   ├── github/ vercel/ search/
    │   │   └── index.ts
    │   └── test/
    ├── tui/                      # @rylow/tui
    │   ├── src/
    │   │   ├── renderer/         # Renderer interface + adapter (pi-tui or ink per S1)
    │   │   ├── caps/             # color depth, kitty kbd, OSC 10/11, sync output, width
    │   │   ├── theme/            # tokens.ts, builtin/*.json, resolve.ts, downsample.ts
    │   │   ├── components/       # message, tool-card, diff, approval, picker, statusline, composer, context-inspector, agents-monitor
    │   │   ├── keymap/           # defaults.ts, parse.ts
    │   │   └── index.ts
    │   └── test/{unit,golden/__golden__}
    ├── cli/                      # @rylow/cli  (PUBLISHED)
    │   ├── package.json          # name @rylow/cli, bin {"rylow":"dist/cli.js"}, engines node>=22.19.0
    │   ├── tsdown.config.ts      # bundle all workspace packages into dist/
    │   ├── src/
    │   │   ├── cli.ts            # shebang entry, lazy imports
    │   │   ├── args.ts
    │   │   ├── commands/         # run.ts resume.ts sessions.ts auth.ts provider.ts model.ts config.ts theme.ts skills.ts mcp.ts doctor.ts update.ts acp.ts bench.ts
    │   │   ├── interactive/      # app.ts slash/ (one file per slash command)
    │   │   └── headless/         # ndjson.ts plain.ts exit-codes.ts
    │   └── test/e2e/
    ├── testkit/                  # @rylow/testkit
    │   ├── src/{clock.ts,ids.ts,fixtures.ts,mock-provider/,mock-summarizer.ts,tui-harness.ts,mcp-fake/,http-fixture-server.ts}
    │   ├── scenarios/*.yaml
    │   └── fixtures/repos/       # generated by scripts/gen-fixtures.mjs (committed small ones only)
    └── bench/                    # @rylow/bench
        ├── src/{harness.ts,suites/*,report.ts}
        ├── datasets/{sessions,toolcalls,edits,longctx,security}
        └── schema/result.schema.json
```

## 2. Root configuration (key excerpts)

**`package.json`**
```json
{
  "name": "rylow-monorepo",
  "private": true,
  "type": "module",
  "workspaces": ["packages/*"],
  "engines": { "node": ">=22.19.0" },
  "scripts": {
    "build": "npm run build -w @rylow/cli",
    "dev": "node --watch packages/cli/dist/cli.js",
    "typecheck": "tsc -b",
    "lint": "biome check .",
    "format": "biome format --write .",
    "test": "vitest run",
    "test:golden": "vitest run --project tui -t golden",
    "bench": "node packages/cli/dist/cli.js bench",
    "perf:quick": "node scripts/pack-smoke.mjs --perf",
    "gen:schema": "node scripts/gen-schema.mjs",
    "gen:fixtures": "node scripts/gen-fixtures.mjs",
    "check:deps": "node scripts/check-deps.mjs",
    "link:cli": "npm run build && npm link -w @rylow/cli"
  }
}
```

**`packages/cli/package.json`** (published)
```json
{
  "name": "@rylow/cli",
  "version": "0.0.0",
  "type": "module",
  "bin": { "rylow": "dist/cli.js" },
  "files": ["dist", "README.md", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"],
  "engines": { "node": ">=22.19.0" },
  "dependencies": { },
  "optionalDependencies": { "@napi-rs/keyring": "2.1.2" },
  "publishConfig": { "access": "public", "provenance": true }
}
```
All workspace packages and pure-JS dependencies are **bundled** into `dist/`, so `dependencies` stays minimal. Native, optional and WASM-heavy pieces stay external:
- `@napi-rs/keyring` (optional)
- tree-sitter grammars, fetched on demand
- `@anthropic-ai/sandbox-runtime` (bundled or external per S3, decided in `DECISIONS.md`)

**`tsconfig.base.json`:** `"strict": true, "module": "NodeNext", "moduleResolution": "NodeNext", "target": "ES2023", "verbatimModuleSyntax": true, "noUncheckedIndexedAccess": true, "exactOptionalPropertyTypes": true, "composite": true`.

**`biome.json`:** recommended rules, plus:
- `noConsole` (except in `cli/headless` and `scripts/`)
- `noRestrictedImports` for layering
- formatter: 2 spaces, line width 100

**`vitest.workspace.ts`:** one project per package. `setupFiles: ["./vitest.setup.ts"]` installs the network guard (any `fetch` to a non-loopback host throws `NETWORK_IN_TEST`).

**`tsdown.config.ts`:** entry `src/cli.ts`, format `esm`, platform `node`, target `node22`, shebang banner `#!/usr/bin/env node`, `noExternal: [/^@rylow\//, …pure-JS deps]`, `external: ["@napi-rs/keyring"]`, code-splitting on for lazy imports.

## 3. Conventions
- **File names:** kebab-case. One exported concept per file where practical.
- **Tests:** `*.test.ts` next to the source for units, and `test/` for integration, contract, security and golden tests.
- **No default exports,** except where a tool requires one (config files).
- **Prompts:** original wording only, kept in `packages/core/src/prompts/` with a version constant. Prompts from reference projects are never copied.
- **Generated files:** `schemas/` and `THIRD_PARTY_NOTICES.md` are regenerated by scripts. CI checks they are up to date (`git diff --exit-code`).
