---
name: typescript-cli-engineering
description: Build and modify the Rylow CLI entry point and commands in TypeScript (packages/cli) — argument parsing, command routing, lazy imports for fast startup, headless/NDJSON output, exit codes, and tsdown bundling. Use for any task touching packages/cli, startup time, or the published package shape.
license: Apache-2.0
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# TypeScript CLI engineering (Rylow)

## When to activate
- Tasks in `packages/cli/**`: `cli.ts`, `args.ts`, `commands/*`, `interactive/*`, `headless/*`.
- Startup performance (budgets P1–P3), bundling (`tsdown.config.ts`), and `bin`/`engines` in `packages/cli/package.json`.

## Read first
1. `docs/blueprint/CANONICAL_SPEC.md` §1, §4, §5, §12 (commands, slash commands, env vars)
2. `docs/blueprint/product/COMMANDS.md` (flags, exit codes)
3. `docs/blueprint/implementation/REPOSITORY_STRUCTURE.md` (cli package layout, tsdown config)
4. `docs/blueprint/quality/PERFORMANCE_BUDGETS.md` (P1–P3, P19)

## Workflow
1. Check the command or flag name against CANONICAL_SPEC. Never add an undocumented command without a `DECISIONS.md` entry.
2. Parse arguments first. Then load the command implementation with `await import("./commands/x.js")`. The `--version` and `--help` paths must not import the TUI, providers, sqlite or tree-sitter.
3. Detect TTY. If stdout is not a TTY, or `rylow run` is used, take the headless path (plain text or `--json` NDJSON). Do not render escape sequences when `NO_COLOR` is set or `TERM=dumb`.
4. Exit codes: `0` success, `1` error, `2` usage error, `3` blocked/needs input (headless `ask_user`), `130` interrupted (SIGINT). Keep this in sync with `product/COMMANDS.md`.
5. Handle signals. The first SIGINT cancels the current turn. A second SIGINT within 2 s exits. Always restore the terminal: pop the kitty keyboard mode, disable bracketed paste and mouse, and show the cursor. Do this in a `finally` block and in a `process.on("exit")` handler.
6. Write tests: unit tests for argument parsing (table-driven), and e2e tests using `RYLOW_TEST_TTY=1` with `mock/scripted`.
7. Build with `npm run build`, then verify `node packages/cli/dist/cli.js --version` and measure P1 with `npm run perf:quick`.

## Constraints
- ESM only. Target Node ≥ 22.19.0. Use built-in `fetch`, `node:util.parseArgs` (or a tiny parser) and `node:sqlite`, and prefer them over dependencies.
- The published package contains only `dist/`, README, LICENSE, NOTICE and THIRD_PARTY_NOTICES. `optionalDependencies` holds only `@napi-rs/keyring`.
- Never print secrets. Never echo the value of `--api-key`-style flags.
- The shebang is `#!/usr/bin/env node`. npm creates the Windows `.cmd`/`.ps1` shims, so don't write your own.

## Definition of done
- Tests pass (paste output). `--version` p95 is within budget. `npm pack --dry-run` file list is unchanged or justified.
- Help text and `product/COMMANDS.md` agree.
