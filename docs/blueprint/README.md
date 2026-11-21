# Rylow Blueprint

This folder is the research-first implementation blueprint for **Rylow**. Rylow is a cross-platform AI coding agent that runs in the terminal, works with many model providers, and is distributed as **`@rylow/cli`**. The command it installs is `rylow`.

- **Research date:** 2026-11-15.
- **Status:** the blueprint is complete, and **implementation has not started**. Implementation is meant to be done incrementally by Gemini Flash in Google Antigravity (see [handoff/](handoff/)).

```bash
# Target install UX (after the first publish at the end of M1)
npm install -g @rylow/cli && rylow
npx -y @rylow/cli
bunx @rylow/cli
```

## Reading order

1. [EXECUTIVE_SUMMARY.md](EXECUTIVE_SUMMARY.md): the decisions on one page.
2. [CANONICAL_SPEC.md](CANONICAL_SPEC.md): **the source of truth for every name**: packages, paths, commands, tools, events, settings namespaces, exit codes.
3. [ARCHITECTURE.md](ARCHITECTURE.md) → [TECH_STACK_DECISION.md](TECH_STACK_DECISION.md) → [ADR/](ADR/) (0001–0008).
4. [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md): every requested feature with its priority, milestone and acceptance test.
5. Subsystems, as needed:

| Area | Documents |
|---|---|
| Agent harness | [agent/AGENT_LOOP.md](agent/AGENT_LOOP.md) · [agent/TOOLS.md](agent/TOOLS.md) · [agent/CONTEXT_ENGINEERING.md](agent/CONTEXT_ENGINEERING.md) · [agent/LONG_SESSIONS_AND_COMPACTION.md](agent/LONG_SESSIONS_AND_COMPACTION.md) · [agent/MULTI_AGENT.md](agent/MULTI_AGENT.md) · [agent/ROUTING_AND_BUDGETS.md](agent/ROUTING_AND_BUDGETS.md) · [agent/VERIFICATION_AND_RECOVERY.md](agent/VERIFICATION_AND_RECOVERY.md) · [agent/PROJECT_MEMORY_AND_SESSIONS.md](agent/PROJECT_MEMORY_AND_SESSIONS.md) |
| Providers | [providers/PROVIDER_MATRIX.md](providers/PROVIDER_MATRIX.md) · [providers/PROVIDER_ADAPTERS.md](providers/PROVIDER_ADAPTERS.md) · [providers/AUTH_AND_CREDENTIALS.md](providers/AUTH_AND_CREDENTIALS.md) · [providers/MODEL_CATALOG.md](providers/MODEL_CATALOG.md) · [providers/PROVIDER_NOTES.md](providers/PROVIDER_NOTES.md) (one section per provider) |
| Terminal UI | [tui/TUI_ARCHITECTURE.md](tui/TUI_ARCHITECTURE.md) · [tui/DESIGN_SYSTEM_AND_THEMES.md](tui/DESIGN_SYSTEM_AND_THEMES.md) · [tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md](tui/TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md) |
| Integrations | [integrations/MCP.md](integrations/MCP.md) · [integrations/ACP_AND_LSP.md](integrations/ACP_AND_LSP.md) · [integrations/SKILLS.md](integrations/SKILLS.md) · [integrations/GITHUB_VERCEL_WEB.md](integrations/GITHUB_VERCEL_WEB.md) · [integrations/OPTIONAL_DEV_TOOLS.md](integrations/OPTIONAL_DEV_TOOLS.md) |
| Security | [security/THREAT_MODEL.md](security/THREAT_MODEL.md) · [security/PERMISSIONS_AND_APPROVALS.md](security/PERMISSIONS_AND_APPROVALS.md) · [security/SANDBOXING.md](security/SANDBOXING.md) · [security/SECRETS_PRIVACY_AUDIT.md](security/SECRETS_PRIVACY_AUDIT.md) |
| Product | [product/COMMANDS.md](product/COMMANDS.md) · [product/SETTINGS.md](product/SETTINGS.md) (full schema + precedence) · [product/INSTALLATION_AND_RELEASE.md](product/INSTALLATION_AND_RELEASE.md) · [product/ERROR_TAXONOMY.md](product/ERROR_TAXONOMY.md) |
| Quality | [quality/TEST_STRATEGY.md](quality/TEST_STRATEGY.md) · [quality/BENCHMARKS.md](quality/BENCHMARKS.md) · [quality/PERFORMANCE_BUDGETS.md](quality/PERFORMANCE_BUDGETS.md) |
| Implementation | [implementation/ROADMAP.md](implementation/ROADMAP.md) · [implementation/TASK_BREAKDOWN.md](implementation/TASK_BREAKDOWN.md) · [implementation/REPOSITORY_STRUCTURE.md](implementation/REPOSITORY_STRUCTURE.md) · [implementation/DEV_WORKFLOW.md](implementation/DEV_WORKFLOW.md) · [implementation/RELEASE_CHECKLIST.md](implementation/RELEASE_CHECKLIST.md) |
| Gemini / Antigravity handoff | [handoff/GEMINI_IMPLEMENTATION_PROMPT.md](handoff/GEMINI_IMPLEMENTATION_PROMPT.md) · [handoff/AGENT_RULES.md](handoff/AGENT_RULES.md) · [handoff/ANTIGRAVITY_WORKFLOW.md](handoff/ANTIGRAVITY_WORKFLOW.md) · [handoff/REQUIRED_SKILLS.md](handoff/REQUIRED_SKILLS.md) · [handoff/skills/](handoff/skills/) (13 Agent-Skills-compliant `SKILL.md`) |
| Learning | [learning/LEARNING_GUIDE.md](learning/LEARNING_GUIDE.md) (**[PDF](learning/LEARNING_GUIDE.pdf)**, 87 pages) · [learning/LEARNING_PATH.md](learning/LEARNING_PATH.md) · [learning/GLOSSARY.md](learning/GLOSSARY.md) · [learning/HANDS_ON_EXERCISES.md](learning/HANDS_ON_EXERCISES.md) · [learning/FURTHER_READING.md](learning/FURTHER_READING.md) |
| Research evidence | [COMPETITIVE_ANALYSIS.md](COMPETITIVE_ANALYSIS.md) · [SOURCE_REGISTER.md](SOURCE_REGISTER.md) · [RESEARCH_LOG.md](RESEARCH_LOG.md) · [research/VERIFIED_FINDINGS.md](research/VERIFIED_FINDINGS.md) · [research/AGENT_A…F](research/) · [research/raw/](research/raw/) (raw workflow outputs) |
| Audit | [GAP_ANALYSIS.md](GAP_ANALYSIS.md) (consistency audit + remaining gaps) · [_audit/](_audit/) (per-section writer notes, resolved) |

## Evidence legend (used throughout)

| Mark | Meaning |
|---|---|
| ✅ | Checked by 3 independent verifiers, at least 2 of 3 agreeing (deep-research workflow, 2 passes) |
| 📄 | Taken from an official primary source page, but not checked by the 3 verifiers |
| 🔎 | Checked directly against the npm registry (`npm view`, 2026-11-15) |
| 🖥 | Checked locally on the research machine (Windows 11, Node 24.22, Edge 157) |
| 🧠 | Background knowledge. **Must be re-checked** before you rely on it |
| ⚡ | Fast-changing (model IDs, prices, quotas, auth programs, SDK APIs). Re-check at implementation time |
| UNVERIFIED | No evidence was obtained; a link to where to check is given |

## How the owner uses this folder

1. Read [EXECUTIVE_SUMMARY.md](EXECUTIVE_SUMMARY.md) and confirm the four owner decisions it lists.
2. Create an empty repository named `rylow`. Copy this folder into it as `docs/blueprint/`. Copy §B of `handoff/AGENT_RULES.md` to `AGENTS.md` at the repository root, and copy `handoff/skills/*` to `.agents/skills/`.
3. Open the repository in Google Antigravity with Gemini Flash. Paste the first message from [handoff/GEMINI_IMPLEMENTATION_PROMPT.md §A](handoff/GEMINI_IMPLEMENTATION_PROMPT.md).

## What this blueprint did not do
- No Rylow runtime code was written; this phase was research only.
- No paid APIs, accounts or cloud resources were used.
- Only public web pages, the npm registry and local tools were used.
