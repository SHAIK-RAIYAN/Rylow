---
name: packaging-and-performance
description: Handle Rylow distribution and performance — @rylow-ai/cli package shape (bin, engines, files, optionalDependencies), tsdown bundling, npx/bunx/global install on Windows/macOS/Linux, npm trusted publishing with provenance via GitHub Actions OIDC, CI matrices, update notices, and performance budgets (startup, frame time, memory, bundle size). Use for release, CI, bundling, or perf work.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Packaging and performance (Rylow)

## When to activate
- `packages/cli/package.json`, `tsdown.config.ts`, `.github/workflows/*`, `scripts/pack-smoke.mjs`, release work, or any change that might affect startup, memory or bundle size.

## Read first
1. `packages/cli/package.json` (`bin`, `files`, `engines`, `optionalDependencies`) and `packages/cli/tsdown.config.ts`
2. `scripts/pack-smoke.mjs` and `.github/workflows/` (`ci.yml`, `platform.yml`, `release.yml`)
3. `DECISIONS.md` (bundling and dependency decisions)

## Facts (checked 2026-11-15; the command lines were re-checked 2026-12-13)
- Correct commands: `npx -y @rylow-ai/cli`, `bunx @rylow-ai/cli`, `npm install -g @rylow-ai/cli`. **Never** `npx install`.
- npm creates the Windows `.cmd`/`.ps1` shims from the `bin` field. The shebang is `#!/usr/bin/env node`.
- Trusted publishing needs npm CLI ≥ 11.5.1 and Node ≥ 22.14.0, `permissions: id-token: write`, and GitHub-hosted runners. Provenance is automatic only for a public repo with a public package. Configs created after 2026-09-03 default to `npm stage publish` (https://docs.npmjs.com/trusted-publishers/).
- Node LTS lines: 26, 24 and 22. 20 is EOL (https://nodejs.org/en/about/previous-releases).

## Workflow
1. Keep the published package to one bundle. Workspace packages and pure-JS deps are bundled. The only optional native dependency is `@napi-rs/keyring`. Nothing is fetched at install or first run except the model catalog refresh (`rylow model refresh`, opt-out with `RYLOW_OFFLINE=1`). tree-sitter was removed (DEC-0097); `repo_map` is regex-based.
2. Any dependency change: check unpacked size with `npm pack --dry-run --json` (10 MB budget, enforced in release.yml), and add a license entry to `DECISIONS.md`.
3. Startup: use lazy `import()` for everything not needed by the current command. Measure with `npm run bench -- startup` (build first). No CI job enforces a startup regression gate; compare by hand and record the numbers in the PR.
4. CI: `ci.yml` runs lint, check:deps, typecheck, build and the full test suite on ubuntu, macos and windows × Node 22.19.0 and 24. `platform.yml` runs `scripts/pack-smoke.mjs` on ubuntu, macos and windows × Node 22, 24 and 26, plus a Bun job on the same three systems that installs the **packed tarball** (`npx --package`, `bunx --package`, `npm i -g --ignore-scripts`, then `rylow doctor --json`). None of these workflows has been seen running on a real runner from this repair; only Windows was run locally.
5. Updates: a cached "update available" notice (opt-out `update.checkOnStartup=false` or `RYLOW_NO_UPDATE_CHECK=1`). `rylow update --check` checks for a newer release. Never self-modify files inside `node_modules` ad hoc.
6. Release: `release.yml` runs on a `v*` tag, repeats the gates, publishes with provenance to the `next` dist-tag for a prerelease version (to `latest` for a stable one), then a follow-up step points `latest` at the prerelease. That step needs an `NPM_TOKEN` repository secret, because trusted publishing only authorizes `npm publish`. Never push a tag or publish without the owner's explicit go-ahead.

## Constraints
- No postinstall scripts. Installs must work with `--ignore-scripts`.
- No telemetry and no network on startup, except the opt-out update check, which goes only to the npm registry and only when the cache is older than 24 h.

## Definition of done
- Workflows green, tarball size within the 10 MB budget (`npm pack --dry-run -w @rylow-ai/cli` lists only `dist/*.mjs`, `README.md`, `LICENSE`, `package.json`), docs updated if the process changed.
