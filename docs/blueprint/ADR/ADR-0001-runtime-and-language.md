# ADR-0001: Runtime and language — TypeScript on Node.js (≥ 22.19), Bun best-effort

- **Status:** Accepted (pending M0 spike S2 packaging confirmation)
- **Date:** 2026-11-15
- **Deciders:** Project owner (approval), blueprint author (proposal)

## Context
Rylow has to:
- install and run with `npx -y @rylow/cli`, `bunx @rylow/cli` and `npm i -g @rylow/cli` on Windows, macOS and Linux;
- integrate MCP, ACP and LSP;
- talk to many LLM providers;
- be implementable incrementally by Gemini Flash in Google Antigravity;
- cost nothing to develop.

Reference projects split by language:
- **TypeScript:** Pi, OpenCode (Bun) and Cline.
- **Rust:** Codex.
- **Python:** Hermes and OpenHands.

Verified ecosystem facts (npm registry, 2026-11-15):
- **MCP SDK:** the official TypeScript packages are `@modelcontextprotocol/client@2.4.0` (Apache-2.0, Node ≥ 20) and `@modelcontextprotocol/sdk@1.32.2` (MIT).
- **ACP SDK:** the official package is `@agentclientprotocol/sdk@2.7.0` (Apache-2.0).
- **Node engine floors:** pi-tui needs Node ≥ 22.19.0, Ink 8 needs Node ≥ 22, and `@opentui/core` needs Node ≥ 26.4.0.
- **Node LTS lines** (nodejs.org, extracted): v22, v24 and v26 are LTS, and v20 is end-of-life. Starting with Node 27 there is one major release per year.

## Decision
- **Language:** TypeScript, strict, ESM only.
- **Supported runtime:** Node.js ≥ 22.19.0 (`engines.node: ">=22.19.0"`). CI covers Node 22, 24 and 26.
- **Bun:** best-effort. A CI job runs the test suite and smoke tests under Bun ≥ 1.3. Runtime-specific code is isolated behind tiny adapters, for example `node:sqlite` vs `bun:sqlite`.
- **Shipping:** a single bundled ESM package `@rylow/cli` with a `#!/usr/bin/env node` shebang. There are no required native dependencies. Native extras such as the OS keychain are `optionalDependencies` with pure-JS fallbacks.

## Alternatives considered
| Option | Why not (now) |
|---|---|
| Bun-only (like OpenCode) | Excludes the large Node-only user base. `bunx` still works on our Node bundle. |
| Rust (like Codex) | Slower AI-assisted iteration. Fewer official provider SDKs. Release cross-compilation burden. Would still need a TS layer for MCP and ACP SDK parity. |
| Python (like Hermes, OpenHands) | No `npx` distribution. Packaging virtual environments for CLI users is harder. TUI options are weaker for our goals. |
| Go | Good binaries, but no official ACP SDK in the verified list, and the team skill fit (Gemini Flash, TS docs) is weaker. |

## Consequences
- ✅ One language end to end. Official SDKs exist. Fast iteration. `npx` just works.
- ✅ The mock-provider-driven tests run anywhere Node runs.
- ⚠️ Cold start must be engineered: lazy-load shiki, tree-sitter and MCP, and bundle with tsdown. Target is ≤ 300 ms to first frame.
- ⚠️ CPU-heavy work such as indexing and highlighting happens on the main thread unless moved to workers. Profile in M2.
- ⚠️ When Node 22 reaches end-of-life, raise the floor to 24 (minor release, announced in the changelog).

## Validation (M0 spike S2)
`npx -y @rylow/cli --version` and the interactive start work on GitHub Actions `windows-latest`, `macos-latest` and `ubuntu-latest` with Node 22, 24 and 26. The same holds for `bunx @rylow/cli --version`. Record whether bunx executes under Node or Bun on each OS.
