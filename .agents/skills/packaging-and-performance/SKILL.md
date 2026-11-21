---
name: packaging-and-performance
description: Handle Rylow distribution and performance — @rylow/cli package shape (bin, engines, files, optionalDependencies), tsdown bundling, npx/bunx/global install on Windows/macOS/Linux, npm trusted publishing with provenance via GitHub Actions OIDC, CI matrices, update notices, and performance budgets (startup, frame time, memory, bundle size). Use for release, CI, bundling, or perf work.
license: Apache-2.0
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Packaging and performance (Rylow)

## When to activate
- `packages/cli/package.json`, `tsdown.config.ts`, `.github/workflows/*`, `scripts/pack-smoke.mjs`, release work, or any change that might affect startup, memory or bundle size.

## Read first
1. `docs/blueprint/product/INSTALLATION_AND_RELEASE.md`
2. `docs/blueprint/implementation/RELEASE_CHECKLIST.md`
3. `docs/blueprint/quality/PERFORMANCE_BUDGETS.md`
4. `docs/blueprint/TECH_STACK_DECISION.md` §4–§6

## Facts (checked 2026-11-15)
- Correct commands: `npx -y @rylow/cli`, `bunx @rylow/cli`, `npm install -g @rylow/cli`. **Never** `npx install`.
- npm creates the Windows `.cmd`/`.ps1` shims from the `bin` field. The shebang is `#!/usr/bin/env node`.
- Trusted publishing needs npm CLI ≥ 11.5.1 and Node ≥ 22.14.0, `permissions: id-token: write`, and GitHub-hosted runners. Provenance is automatic only for a public repo with a public package. Configs created after 2026-09-03 default to `npm stage publish` (https://docs.npmjs.com/trusted-publishers/).
- Node LTS lines: 26, 24 and 22. 20 is EOL (https://nodejs.org/en/about/previous-releases).

## Workflow
1. Keep the published package to one bundle. Workspace packages and pure-JS deps are bundled. The only optional native dependency is `@napi-rs/keyring`. Grammars and other large assets are fetched on demand into `~/.rylow/cache/`.
2. Any dependency change: check unpacked size with `npm pack --dry-run --json` (P19 ≤ 10 MB), regenerate `THIRD_PARTY_NOTICES.md`, and add a license entry to `DECISIONS.md`.
3. Startup: use lazy `import()` for everything not needed by the current command. Measure with `npm run perf:quick`. A regression over 20% fails CI unless the PR is labeled `perf-accepted` with a justification.
4. CI matrix: ubuntu, macos and windows × Node 22, 24 and 26, plus a Bun job. The platform workflow tests the **packed tarball** (`npm i -g`, `npx -y`, `bunx`, `--ignore-scripts`, keyring absent).
5. Updates: show a cached daily "update available" notice (opt-out `update.checkOnStartup=false`). `rylow update` prints or runs the right command for the detected install method (npm global, npx, bunx). Never self-modify files inside `node_modules` ad hoc.

## Constraints
- No postinstall scripts. Installs must work with `--ignore-scripts`.
- No telemetry and no network on startup, except the opt-out update check, which goes only to the npm registry and only when the cache is older than 24 h.

## Definition of done
- Platform workflow green, P1/P2/P19 within budget, release checklist items updated if the process changed.
