# ADR-0008: Integration strategy (MCP, ACP, LSP, Skills, GitHub/Vercel/web)

- **Status:** Accepted
- **Date:** 2026-11-15
- **Related:** [integrations/MCP.md](../integrations/MCP.md), [integrations/ACP_AND_LSP.md](../integrations/ACP_AND_LSP.md), [integrations/SKILLS.md](../integrations/SKILLS.md), [integrations/GITHUB_VERCEL_WEB.md](../integrations/GITHUB_VERCEL_WEB.md), [integrations/OPTIONAL_DEV_TOOLS.md](../integrations/OPTIONAL_DEV_TOOLS.md)

## Context

The owner wants broad connectivity (GitHub, Vercel, Docker, Postgres, Redis, web search, MCP, ACP, LSP, installable skills) but explicitly asked not to build integrations unnecessarily. The core loop needs a few integrations to be reliable: git, filesystem, CI check status and diagnostics. Verified facts (2026-11-15):
- MCP 2026-07-28 is stateless and adds MRTR. It deprecates Sampling, Roots, Logging and HTTP+SSE. OAuth requires PRM, PKCE S256 and `iss` validation, and prefers CIMD over DCR. stdio uses env credentials.
- ACP is JSON-RPC over stdio with the editor as client. Its content types are a superset of MCP's. The TS SDK is `@agentclientprotocol/sdk@2.7.0` (Apache-2.0).
- The Agent Skills spec defines SKILL.md frontmatter rules and three-stage progressive disclosure. `allowed-tools` is experimental.

## Decision

1. **MCP is the default extension mechanism** for external services. Rylow is an MCP **client** only:
   - stdio + Streamable HTTP
   - negotiate 2026-07-28, fall back to 2025-11-25
   - no Sampling/Roots/Logging
   - lazy tool exposure above 20 tools
   - project-configured servers never start without workspace trust + per-server, hash-pinned approval
   - all output untrusted
2. **Native integrations are limited to core-loop needs:**
   - git (local), filesystem, shell, checks
   - a minimal GitHub adapter (`gh_pr_create`, `gh_pr_view`, `gh_checks`, `gh_issue_view`) via the `gh` CLI or REST
   - `web_search` (pluggable adapters) and `web_fetch` (with an SSRF guard)
3. **Vercel, Docker, Postgres and Redis** are served by MCP servers and/or the `shell` tool with command classification. Read-only defaults; mutations and deploys are R3.
4. **ACP:** `rylow acp` exposes Rylow as an ACP v1 agent (pinned SDK, stable entry point). Policy still decides approvals, and `yolo` is not exposed over ACP.
5. **LSP:** an internal client uses user-installed servers for post-edit diagnostics and R0 navigation tools (`lsp_symbols`, `lsp_definition`, `lsp_references`, `lsp_workspace_symbols`). No auto-install.
6. **Skills:**
   - follow the Agent Skills spec exactly
   - discover from `.rylow/skills`, `.agents/skills` and user dirs
   - only an index sits in the prompt; bodies load via `skill_load`
   - untrusted until approved (hash-pinned)
   - scripts never auto-run
   - `allowed-tools` is a request capped at R2
   - install from local, git or npm-pack (no lifecycle scripts)
   - the "marketplace" is a curated JSON index in a git repo (zero cost)

## Consequences

- **Positive:** small maintenance surface; breadth via the MCP ecosystem; editor interoperability via ACP; consistent security model (policy engine + untrusted wrappers) across all sources.
- **Negative:** user setup is needed for MCP servers (mitigated by presets in `/mcp` and `doctor`). Dependence on fast-moving specs and SDKs (pinned versions, contract tests with mock servers).
- **Open:** MCP SDK completeness for 2026-07-28. GitHub/Vercel MCP specifics and web-search free tiers are UNVERIFIED and must be resolved at M5 start. Proposed new canonical tools (`lsp_*`, `mcp_search_tools`, `mcp_resource_read`, `gh_*`) must be added to CANONICAL_SPEC §7 by its owner.
