# Installation, Distribution & Release

**Purpose and scope.** How users install, run, update and uninstall `@rylow/cli` on Windows, macOS and Linux with npm, npx, Bun or pnpm. Also covers how the owner publishes releases with zero-cost CI and npm trusted publishing. The package identifiers come from [CANONICAL_SPEC §1](../CANONICAL_SPEC.md), and the runtime floor from [TECH_STACK_DECISION §6](../TECH_STACK_DECISION.md).
**Research date:** 2026-11-15. Version floors and npm policies here change quickly, so re-check them before M6.

---

## 1. Facts and references

| Fact | Source (checked 2026-11-15) |
|---|---|
| `@rylow/cli` was not registered on npm (`npm view @rylow/cli` returned 404). | npm registry |
| Node LTS lines as of mid-Nov 2026: **v26 (LTS), v24, v22**. v20 is EOL. Node 27 is Alpha under the new schedule of one major release per year (April release, October LTS). | https://nodejs.org/about/releases/ · https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule (extracted; *fast-changing*) |
| npm **trusted publishing** (OIDC, no long-lived tokens) needs **npm CLI ≥ 11.5.1** and **Node ≥ 22.14.0** in the publishing job, and the workflow needs `id-token: write`. Managing dist-tags through trusted publishing needs npm ≥ 11.21.0 or ≥ 12.2.0. | https://docs.npmjs.com/trusted-publishers/ (*fast-changing*) |
| Trusted publishing works on GitHub-hosted runners, GitLab.com shared runners and CircleCI cloud. Self-hosted runners are not supported. **Provenance is generated automatically** for public packages published from public repos on GitHub or GitLab. | same |
| A trusted publisher is configured with the org or user, repo, workflow filename and an optional environment, and npm does not validate these fields. There is a maximum of 10 per package. A config with no successful publish within 2 days expires. | same |
| npm recommends "Require two-factor authentication and disallow tokens". **Trusted-publisher configs created after 2026-09-03 default to `npm stage publish`, which needs a maintainer's approval.** | same |
| Bun supports Windows 10 1809+ (x64 and arm64), macOS 13+, and Linux (kernel 5.6+ recommended). Current version is around 1.4.4. | https://bun.com/docs/installation (*fast-changing*) |
| Pi ships through npm with `--ignore-scripts`, curl and PowerShell scripts, and Nix. Cline ships platform binaries via optionalDependencies. OpenCode ships `@opencode/cli` plus brew, AUR, mise and Nix, and renamed its package between 1.x and 2.x. | https://github.com/earendil-works/pi · https://github.com/cline/cline · https://github.com/anomalyco/opencode |

## 2. Package manifest (`packages/cli/package.json`)

```jsonc
{
  "name": "@rylow/cli",
  "version": "0.1.0",
  "description": "Rylow — a terminal-native, multi-provider AI coding agent",
  "license": "Apache-2.0",
  "type": "module",
  "bin": { "rylow": "dist/rylow.js" },
  "files": ["dist/", "schema/", "themes/", "catalog/", "THIRD_PARTY_NOTICES.md", "README.md", "LICENSE"],
  "engines": { "node": ">=22.19.0" },
  "os": ["darwin", "linux", "win32"],
  "optionalDependencies": {
    "@napi-rs/keyring": "2.1.2",
    "@anthropic-ai/sandbox-runtime": "0.0.83"
  },
  "dependencies": {
    // only what tsdown cannot or should not bundle; target: none or near-none
  },
  "publishConfig": { "access": "public", "provenance": true },
  "repository": { "type": "git", "url": "git+https://github.com/<owner>/rylow.git", "directory": "packages/cli" }
}
```

Rules:
- `dist/rylow.js` starts with `#!/usr/bin/env node` and is a single ESM bundle (tsdown) with lazy-loaded chunks (shiki, tree-sitter, MCP, ACP) to meet the startup budget.
- **No `preinstall`, `install` or `postinstall` scripts.** This keeps `npm i --ignore-scripts` and corporate policies working and removes a supply-chain vector. Tree-sitter grammars and other optional assets are fetched lazily at runtime with pinned sha256 checksums.
- Optional native deps are pinned to exact versions and imported dynamically inside `try/catch`. When they fail, Rylow falls back to a credentials file and `sandbox.mode=off` respectively, and `rylow doctor` explains why. Each optional dependency's platform binary arrives through its own nested optionalDependencies (the napi-rs pattern).
- A startup guard checks `process.versions.node`. On a version older than the floor it prints *"Rylow needs Node.js ≥ 22.19 (found X). Install the current LTS from https://nodejs.org"* and exits with code 2, before importing anything heavy.
- A `THIRD_PARTY_NOTICES.md` is generated at build time from the bundled dependencies' licenses (BSD-3-Clause `diff` requires attribution).

## 3. Install and run methods

| Method | Command | Notes |
|---|---|---|
| Global npm | `npm install -g @rylow/cli` then `rylow` | Recommended. npm creates `rylow`, `rylow.cmd` and `rylow.ps1` shims on Windows and a symlink on POSIX |
| One-shot npx | `npx -y @rylow/cli` | Cached in the npx cache. Re-resolves `latest` at most daily (npm behavior; *verify in S2*) |
| One-shot Bun | `bunx @rylow/cli` | **To verify in spike S2:** whether bunx runs the bin under Node (honoring the `#!/usr/bin/env node` shebang when Node is present) or under Bun. `bunx --bun @rylow/cli` forces Bun. Document both outcomes and test both in CI |
| Bun global | `bun add -g @rylow/cli` | Same runtime question |
| pnpm | `pnpm dlx @rylow/cli` · `pnpm add -g @rylow/cli` | |
| Yarn | `yarn dlx @rylow/cli` | best-effort |
| Version pin | `npx -y @rylow/cli@0.4.2` | |

Wrong forms that docs must never show: `npx install @rylow/cli` and `bunx install @rylow/cli`.

**Windows shims:** npm writes `%APPDATA%\npm\rylow.cmd`, `rylow.ps1` and an extensionless shell script. Notes:
- Under PowerShell with a `Restricted` execution policy, `rylow.ps1` is blocked. PowerShell then resolves `rylow.cmd`, *or* the user sees an execution-policy error. `rylow doctor` (run as `rylow.cmd doctor`) prints the fix: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or call `rylow.cmd`. *Exact PowerShell resolution order is UNVERIFIED and must be tested in S2.*
- Ctrl+C through a `.cmd` shim can trigger cmd's "Terminate batch job (Y/N)?" prompt. Mitigation: handle SIGINT in-process (it arrives as a console control event) and exit cleanly before cmd prompts. Test in S2. *UNVERIFIED.*

**Platform matrix:** see [TECH_STACK_DECISION §6](../TECH_STACK_DECISION.md). Tier 1 is Windows 10 1809+/11, macOS 13+ and Linux glibc/musl on x64/arm64, plus WSL2.

## 4. First run

1. Version guard (§2).
2. Create `~/.rylow` with mode `0700` on POSIX.
3. Onboarding (interactive TTY only, roughly 30 seconds, skippable): pick a theme with live preview, then add a provider. The list shows local options first (Ollama detected via `GET http://127.0.0.1:11434/api/tags`), then free-tier options with their caveats, then paid API keys. Then pick a model, then the default approval mode.
4. Write `~/.rylow/settings.json` with `settingsVersion: 1`.
5. Run the workspace trust prompt for the current directory.

Headless without configuration fails with `USAGE_UNKNOWN_MODEL` (exit 2) and a one-line setup hint, or uses `RYLOW_MODEL` and the env keys.

## 5. Updates

- **Check:** `update.checkOnStartup=true` makes one non-blocking `GET https://registry.npmjs.org/-/package/@rylow/cli/dist-tags` at most once every 24 h, after first paint. It is skipped when `--offline`, `CI` is set, or there is no TTY. The result shows in the status line as `↑ 0.5.0 available` and the request has a 2 s timeout. No identifying data is sent beyond the request itself, and the User-Agent is `rylow/<ver>`.
- **Never auto-install.** `rylow update` detects the install method and runs the matching command after confirmation, or prints it:

| Detected via | Command |
|---|---|
| `process.argv[1]` / `realpath` under the npm global prefix (`npm prefix -g`) | `npm install -g @rylow/cli@latest` |
| path under `~/.bun/install/global` | `bun add -g @rylow/cli@latest` |
| path under the pnpm global dir | `pnpm add -g @rylow/cli@latest` |
| path under the npx / bunx / pnpm-dlx cache | No action. Explains that `npx -y @rylow/cli@latest` always fetches the latest version |
| unknown (Nix, Homebrew in future) | Print instructions only |

- `rylow update --check` prints current, latest and changelog URL, and exits 0 even when an update exists.
- **Config migration** runs on first start of a new version ([SETTINGS §4](SETTINGS.md)). Session `events.jsonl` has `v:1` per event, and readers must accept all earlier versions (forward-only migrations happen at read time, never by rewriting history).

## 6. Uninstall

```bash
npm uninstall -g @rylow/cli          # or: bun remove -g @rylow/cli / pnpm remove -g @rylow/cli
rylow auth logout --all              # run BEFORE uninstalling to remove keychain entries
# then optionally remove user data:
#   macOS/Linux: rm -rf ~/.rylow
#   Windows:     Remove-Item -Recurse -Force $env:USERPROFILE\.rylow
```

npm uninstall cannot run cleanup hooks, and Rylow has no lifecycle scripts by design. So `rylow uninstall --purge` (*added command*) does the cleanup instead. It logs out of every provider, deletes keychain entries, optionally deletes `~/.rylow` (sessions, audit and checkpoints, after a typed confirmation listing their sizes), and leaves project `.rylow/` directories alone. It then prints the package-manager uninstall command. Sandbox system changes (the srt-windows user and WFP filters) are removed only with `--purge-sandbox`, which needs elevation and calls srt's documented uninstall if one exists (*UNVERIFIED*).

## 7. Release process (zero cost)

### 7.1 One-time owner steps
1. Create an npm account with 2FA, then create the **npm organization `rylow`** (free for public packages) to own the `@rylow` scope.
2. Create the public GitHub repo `rylow`. Actions minutes are free for public repos (*verify current GitHub policy; UNVERIFIED in this research pass*).
3. Publish `0.0.1` manually once from a trusted machine (`npm publish --access public`), because a trusted publisher can only be attached to an existing package (*UNVERIFIED for scoped packages; the npm docs page should be re-checked*). Alternatively, use npm's "pending trusted publisher" flow if available.
4. In npmjs.com → package → Settings → Trusted publishing, add GitHub Actions with org/user, repo `rylow`, workflow `release.yml` and environment `npm-publish`.
5. Set "Require two-factor authentication and disallow tokens".
6. Note: configs created after 2026-09-03 default to **stage publish**. Either keep it (each release needs a maintainer to approve the staged version on npmjs.com, which is safer) or switch to direct publish.

### 7.2 Versioning
- **SemVer**: 0.x during M0–M5, where minor bumps may break things and the changelog says so. 1.0.0 comes at M6.
- Stable contracts from 1.0: CLI flags and commands, the `--json` event schema (`v` field), settings keys (via migrations), and error codes ([ERROR_TAXONOMY §9](ERROR_TAXONOMY.md)).
- dist-tags: `latest` and `next` (pre-releases `x.y.z-next.N`).
- **Changesets** (`@changesets/cli`, MIT) manages version bumps and `CHANGELOG.md` in the monorepo, publishing only `@rylow/cli`. *License and version to confirm at M0; alternative: hand-written CHANGELOG plus `npm version`.*

### 7.3 CI workflows (GitHub Actions)
`ci.yml` runs on PRs and main:
- matrix `{ubuntu-latest, macos-latest, windows-latest} × node {22.19.x, 24.x, 26.x}` plus one Bun job
- steps: `npm ci` → biome → `tsc` → vitest → TUI golden tests → offline bench smoke → `npm pack` → install the tarball globally → `rylow --version` and `rylow doctor --json` → `npx -y ./rylow-cli-*.tgz --version`

`release.yml` runs on a `v*` tag:

```yaml
name: release
on:
  push:
    tags: ["v*"]
permissions:
  contents: read
  id-token: write          # OIDC for npm trusted publishing (+ automatic provenance)
jobs:
  publish:
    runs-on: ubuntu-latest # GitHub-hosted runner required for trusted publishing
    environment: npm-publish
    steps:
      - uses: actions/checkout@v4          # pin to a full commit SHA in the real file
      - uses: actions/setup-node@v4        # pin to SHA
        with:
          node-version: 24
          registry-url: https://registry.npmjs.org
      - run: npm install -g npm@^11.5.1    # trusted publishing floor
      - run: npm ci
      - run: npm run build && npm test
      - run: npm publish --workspace @rylow/cli --access public   # or: npm stage publish …
```

Action versions are illustrative. Pin every third-party action to a full commit SHA (supply-chain hygiene).

### 7.4 Release checklist (summary; full list in implementation docs)
- All CI green on the full matrix, plus a manual smoke test in Windows Terminal, conhost cmd, macOS Terminal and iTerm2, GNOME Terminal and tmux over SSH.
- `npm pack --dry-run` file list reviewed (no `.env`, no fixtures, no source maps containing secrets).
- Startup budget met ([quality/PERFORMANCE_BUDGETS.md](../quality/PERFORMANCE_BUDGETS.md)).
- CHANGELOG updated. Settings migration tested. `THIRD_PARTY_NOTICES.md` regenerated.
- After publish: `npm audit signatures` in a clean directory shows the provenance attestation, and `npx -y @rylow/cli@<ver> --version` works on all three OSes.

## 8. Failure modes

| Failure | Mitigation |
|---|---|
| User on Node 18/20 | Version guard message (§2). `engines` also warns at install |
| Optional native dep fails (musl, unusual arch) | Fallbacks. Doctor explains |
| Corporate proxy | Honor `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` for provider calls through undici's `EnvHttpProxyAgent` (Node built-in fetch). *Verify Node 22.19 support in S2* |
| npx cache serving a stale version | Document `npx -y @rylow/cli@latest` |
| Name squatting or typosquats | Owner reserves the `@rylow` scope early. README shows the exact package name and provenance check |
| Trusted publishing misconfigured (npm doesn't validate fields) | First release dry-run to `next`. Expiry after 2 days without a publish means it must be redone |

## 9. Dependencies and licensing
Distribution tooling: npm (Artistic-2.0, not bundled), GitHub Actions (free for public repos, *UNVERIFIED current terms*), Changesets (MIT, to verify). Runtime optional deps: see [TECH_STACK_DECISION §5](../TECH_STACK_DECISION.md).

## 10. Acceptance criteria and tests (spike S2 → CI)
- `npm i -g` from the packed tarball, then `rylow --version`, passes on Windows (PowerShell 7, Windows PowerShell 5.1, cmd), macOS and Ubuntu with Node 22.19, 24 and 26.
- `npx -y <tarball> --version` and `bunx <tarball> --version` pass. The runtime used by bunx is recorded.
- Cold `rylow --version` is ≤ 150 ms and first TUI frame ≤ 300 ms (Node 24, CI runner baseline recorded).
- Simulated optional-dependency failure (`npm i --omit=optional`): Rylow runs, and `doctor` reports the keychain and sandbox fallbacks.
- `rylow update` detects npm-global, bun-global and npx installs correctly (unit tests with path fixtures).
- The release workflow publishes to `next` with provenance visible on npmjs.com.

## 11. Open questions
1. Bunx runtime selection (S2).
2. Whether trusted publishing can be configured before the first publish of a new scoped package.
3. Whether to add Homebrew, Scoop or winget, or standalone binaries (`bun build --compile`) later. Deferred past 1.0 because each channel adds maintenance.
4. Free GitHub Actions minutes and macOS runner availability for public repos: confirm the current policy.
