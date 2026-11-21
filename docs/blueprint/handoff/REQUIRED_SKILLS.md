# Required Skills (for the implementer)

**Purpose:** Index of the repo-local skills that guide the AI implementer. Each skill is a real, spec-compliant Agent Skill: a folder with `SKILL.md`, YAML frontmatter `name` + `description`, and a body under 500 lines.
**Spec:** https://agentskills.io/specification (checked 2026-11-15). The required fields are `name` (1–64 chars, lowercase a-z, 0-9 and `-`, no leading, trailing or double hyphens, and it must match the folder name) and `description` (1–1024 chars). Loading is progressive: about 100 tokens of metadata at startup, then the body on activation, then resources only when needed.
**Validate:** use the `skills-ref validate <dir>` reference tool from github.com/agentskills/agentskills (named in the spec; usage not tested here). Rylow's own validator lands in M4-T06.

| Skill | Activate when |
|---|---|
| [typescript-cli-engineering](skills/typescript-cli-engineering/SKILL.md) | Any code in `packages/cli`, arg parsing, lazy imports, exit codes, bundling |
| [terminal-ui-engineering](skills/terminal-ui-engineering/SKILL.md) | `packages/tui`, rendering, themes, terminal capabilities, key handling |
| [provider-adapter-engineering](skills/provider-adapter-engineering/SKILL.md) | `packages/ai`: codecs, providers, catalog, usage/cost |
| [agent-loop-and-tools](skills/agent-loop-and-tools/SKILL.md) | `core/loop`, `core/tools`, `packages/tools` |
| [context-engineering](skills/context-engineering/SKILL.md) | `core/context`, ledger, compaction, recall, repo map, memory |
| [multi-agent-orchestration](skills/multi-agent-orchestration/SKILL.md) | `core/orchestrator`, delegate, worktrees |
| [secure-fs-and-shell](skills/secure-fs-and-shell/SKILL.md) | `packages/sandbox`, path jail, classifier, process runner, policy |
| [mcp-acp-lsp-integration](skills/mcp-acp-lsp-integration/SKILL.md) | `packages/integrations` (MCP, ACP, LSP) |
| [credential-security](skills/credential-security/SKILL.md) | auth, keychain, credential files, OAuth (where permitted), redaction |
| [git-and-worktrees](skills/git-and-worktrees/SKILL.md) | git tools, checkpoints (shadow git), worktrees |
| [testing-and-benchmarks](skills/testing-and-benchmarks/SKILL.md) | writing tests, mock scenarios, goldens, `rylow bench` |
| [packaging-and-performance](skills/packaging-and-performance/SKILL.md) | npm packaging, CI, releases, perf budgets |
| [docs-and-adrs](skills/docs-and-adrs/SKILL.md) | `DECISIONS.md`, ADR updates, user docs, status files |

## Installing into the implementation repo
```bash
# from the implementation repo root, after copying the blueprint to docs/blueprint/
mkdir -p .agents/skills
cp -r docs/blueprint/handoff/skills/* .agents/skills/
# Once Rylow itself can load skills (M4), it also reads .agents/skills/, so no second copy is needed.
# If you want them Rylow-only instead:  cp -r docs/blueprint/handoff/skills/* .rylow/skills/
```
On Windows PowerShell:
```powershell
New-Item -ItemType Directory -Force .agents\skills | Out-Null
Copy-Item -Recurse docs\blueprint\handoff\skills\* .agents\skills\
```
⚠️ Whether Google Antigravity discovers skills in `.agents/skills/` automatically was **UNVERIFIED** on 2026-11-15. If it does not, add a line to the session message: "Load and follow .agents/skills/<name>/SKILL.md for this task."

## Maintenance
- Keep each `SKILL.md` under 500 lines. Move long references to `references/*.md` inside the skill folder, one level deep.
- When a blueprint document changes, update the "Read first" lists in the affected skills during the same PR.
