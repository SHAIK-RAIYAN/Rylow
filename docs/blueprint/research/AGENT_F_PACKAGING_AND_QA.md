# Workstream F: Packaging, QA, Performance and the Learning Plan

**Scope.** This workstream covers:
- **Packaging:** npm/Bun distribution, runtime minimums, Windows shims, provenance, updates and release CI.
- **Quality:** the test pyramid, offline benchmarks, and performance budgets.
- **Learning:** inputs for the owner's learning curriculum.

**Method.** Findings come from part of the pass-2 angle "TUI libraries, terminal capabilities and npm distribution", the pass-1 trusted-publishing source, **direct npm registry checks** run by the parent session on 2026-11-15, and local checks on the owner's machine (Windows 11, Node 24.22.0).

**Legend.** ✅ verified (3-vote) · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🖥 checked locally · 🧠 background knowledge, needs checking.

---

## 1. Runtime and platform facts

| Fact | Evidence |
|---|---|
| Node LTS lines in mid-Nov 2026: **v26 (Lithium), v24 (Krypton), v22 (Jod)**. v20 is EOL (last update 2026-03-24). v25 is EOL. Latest LTS is v26.13.1; v27.0.0 is in alpha. | 📄 E13 |
| New schedule from v27: one major per year (April), each going LTS in October. Every line becomes LTS. Lifecycle is 6 months alpha, 6 months current, 30 months LTS. v26 reaches EOL in April 2029. The schedule is "not final"; `nodejs/Release schedule.json` is authoritative. | 📄 E14 |
| Bun officially supports Windows 10 1809+ on x64 (Nehalem+) and arm64. A single x64 binary picks AVX2/AVX-512 at runtime. v1.4.4 is current. macOS 13+. Linux kernel ≥ 5.6 recommended. | 📄 C6 |
| Pi requires Node ≥ 22.19 and installs with `npm i -g --ignore-scripts`. | 📄 A1 |
| Owner machine: Node **v24.22.0**; `node:sqlite` with **FTS5 works**; `Intl.Segmenter` is available; `--permission` flags are present. | 🖥 |

**Decision:** `engines.node >= 22.19.0`, matching pi-tui and undici. CI matrix covers Node 22, 24 and 26. Raise the floor to 24 when Node 22 reaches EOL.

## 2. npm distribution

| Fact | Evidence |
|---|---|
| `@rylow/cli` is unclaimed (`npm view` returns E404). The `@rylow` org must be created; npm orgs are free for public packages (🧠). | 🔎 |
| Scoped CLI precedent: OpenCode v2 uses `@opencode/cli` 2.3.0. Native-binary precedents: `opencode-ai` 1.19.5 (os/cpu fields), Cline (platform binaries via optionalDependencies), OpenTUI (8 optionalDependencies). | ✅ / 📄 / 🔎 |
| npm `bin` creates `.cmd` and `.ps1` shims on Windows and symlinks on POSIX. `npx -y <pkg>` runs the package's bin. `bunx <pkg>` respects the `#!/usr/bin/env node` shebang unless `--bun` is passed. | 🧠, verify in spike S2 |
| **Trusted publishing (OIDC)** requires **npm CLI ≥ 11.5.1 and Node ≥ 22.14.0** in the publish job, plus `permissions: id-token: write`. It works on GitHub-hosted runners, GitLab.com shared runners and CircleCI cloud (no self-hosted runners). dist-tag management needs npm ≥ 11.21.0 or ≥ 12.2.0. | 📄 E12 |
| Provenance is generated **automatically** with trusted publishing from GitHub Actions or GitLab, but only when **both the repository and the package are public**. | 📄 E12 |
| Trusted publisher config: org/user, repo, workflow filename (.yml), optional environment. npm does not validate these fields. Max 10 per package. A new config **expires after 2 days** without a successful publish. | 📄 E12 |
| **Configs created after 2026-09-03 default to `npm stage publish`**, which needs a maintainer to approve. Recommended setting: "Require two-factor authentication and disallow tokens". npm's example workflow runs on version tags with Node 24 and does `npm ci → build → test → publish`. | 📄 E12 |
| GitHub Actions is free for public repositories. | 🧠 |

**Decisions:**
- Publish a single `@rylow/cli` package containing a bundled ESM `dist/`. Its only native dependency is the *optional* `@napi-rs/keyring`.
- No `postinstall` script, so `--ignore-scripts` installs work.
- Release from a tag-triggered GitHub Actions workflow with OIDC. Expect the `stage publish` approval step.

## 3. Dependency register (checked directly on npm) 🔎

See TECH_STACK_DECISION §5 and RESEARCH_LOG Entry 6. Highlights:
- **Licenses:** all permissive (MIT, Apache-2.0, ISC, BSD-3-Clause).
- **BSD-3-Clause:** `diff` 9.0.0 requires attribution in a NOTICE file.
- **Node floors:** string-width, chalk, supports-color, execa and better-sqlite3 now need Node ≥ 22. undici needs ≥ 22.19.0. `@anthropic-ai/sandbox-runtime` needs ≥ 22.12.0. vitest needs `^22.12 || ^24 || >=26`. tsdown needs `^22.18 || ^24.11 || >=26`.
- **Rejected:** keytar (stale), `@vscode/ripgrep` (postinstall download), better-sqlite3 (native), execa and simple-git (not needed).

## 4. QA strategy inputs

| Layer | Tooling | Notes |
|---|---|---|
| Unit | vitest 5 | Pure functions: codecs, classifier, jail, budgeter, ledger projections |
| Contract | vitest + recorded fixtures | Provider wire fixtures, cross-checked against official SDK types as devDependencies (openai 7.57.0, @anthropic-ai/sdk 1.8.0, @google/genai 3.3.0) |
| Integration | `mock/scripted` provider + fixture repos | Full loop offline |
| TUI golden | `@xterm/headless` 6.0.0 | Feed renderer output into a headless xterm and snapshot the screen buffer at fixed sizes. pi-tui itself uses @xterm/headless for tests (📄). |
| Security | Canary secrets, traversal and symlink corpus, injection corpus | Run in CI on every OS |
| Platform | GitHub Actions matrix: windows-latest, macos-latest, ubuntu-latest × Node 22/24/26 | `npx`, `bunx` and global-install smoke tests |
| Benchmarks | `@rylow/bench` | Offline by default; paid runs only with `--allow-paid` and a cost prompt |

## 5. Learning-plan inputs
The owner wants to understand every technology used. The curriculum (learning/) follows the build order: terminal basics → TypeScript and Node → HTTP and streaming → providers and auth → the agent loop and tools → security and sandboxing → context engineering → multi-agent → protocols (MCP, ACP, LSP, Skills) → packaging and CI. Each topic gets a zero-cost exercise.

## 6. Gaps
- Exact `bunx` behavior with scoped packages on Windows.
- Windows shim behavior with ESM bin files.
- `update-notifier` patterns (none researched; Rylow uses a built-in check, see product/INSTALLATION_AND_RELEASE.md).
- Whether GitHub Actions macOS arm64 runners are free for public repos (🧠).
- Crash-reporting privacy practices of the reference tools (not researched).
