# Antigravity Workflow (owner + Gemini Flash)

**Purpose:** A practical, session-by-session process for building Rylow with Gemini Flash in Google Antigravity at zero cost. It also defines review gates so the owner keeps control.
**Verification note:** None of Antigravity's features (rules, skills, workflows, multi-agent "manager" views, model selection, quotas) were verified during research on 2026-11-15. Steps marked ⚠️ depend on Antigravity specifics, so confirm them in its current docs. The process itself works with any coding agent. Research also notes that Google replaced Gemini CLI with Antigravity CLI on 2026-06-18 for unpaid-tier and Google One users (https://geminicli.com/docs/cli/sandbox/, checked 2026-11-15). That suggests a free tier exists, but **quotas are not verified**.

---

## 1. One-time setup

1. **Create the implementation repo.** Use a new folder, for example `C:\rylow\rylow`, and run `git init`. Create a GitHub repository, public for free Actions minutes and npm provenance.
2. **Copy the blueprint in:** `build/rylow-blueprint/` → `docs/blueprint/`. Treat it as read-only. Change it only through PRs that update `DECISIONS.md`.
3. **Install the rules:** copy §B of [AGENT_RULES.md](AGENT_RULES.md) to `AGENTS.md` at the repo root. ⚠️ Also register it with Antigravity's rules mechanism.
4. **Install the skills:** copy `docs/blueprint/handoff/skills/*` to `.agents/skills/` ([REQUIRED_SKILLS.md](REQUIRED_SKILLS.md)). ⚠️ Check whether Antigravity reads `.agents/skills/`, or another path, or needs a manual mention per session.
5. Create empty `IMPLEMENTATION_STATUS.md`, `DECISIONS.md` and `KNOWN_ISSUES.md`, or let task M0-T01 create them.
6. Optionally install Ollama with one tool-calling model. This gives free real-model testing from M1 onward.

## 2. Session rhythm

```mermaid
flowchart LR
  A[Owner: paste task message] --> B[Gemini: read docs + inspect repo]
  B --> C[Gemini: propose plan]
  C --> D{Owner: plan OK?}
  D -->|no| C
  D -->|go| E[Gemini: tests first, implement]
  E --> F[Gemini: run lint/typecheck/tests, report]
  F --> G{Owner review gate}
  G -->|changes| E
  G -->|approve| H[Merge PR, CI green]
  H --> I[Gemini updates IMPLEMENTATION_STATUS.md]
  I --> A
```

- **One task per session where practical.** Fresh sessions avoid context drift. The status files carry memory between sessions.
- Keep sessions short. If the agent's context gets long, for example after many failed attempts, end the session. Ask for the session report, then start fresh from the status files.

## 3. Owner review gates

| Gate | When | What the owner checks (≈10 min) |
|---|---|---|
| G1 Plan | before code | Files and tests match the task. No scope creep. No new dependencies without a reason. |
| G2 PR | after each task | CI green on all OSes. Tests actually exercise the behavior. Diff ≤ ~600 lines. Status files updated. |
| G3 Security | any change in `sandbox/`, `core/policy/`, credentials, MCP, or shell | SEC tests added. No rule weakened. Secrets path untouched. |
| G4 Milestone | end of each milestone | Exit criteria in [ROADMAP.md](../implementation/ROADMAP.md) are met with evidence. Manual demo done. Bench baselines committed (M2+). |
| G5 Release | before any npm publish | [RELEASE_CHECKLIST.md](../implementation/RELEASE_CHECKLIST.md) |

**Quick verification the owner can always run:**
```bash
git pull && npm ci && npm run lint && npm run typecheck && npm test && npm run build && node packages/cli/dist/cli.js doctor
```

## 4. Message templates

**Continue (normal session start):**
```text
Continue Rylow. Read AGENTS.md and IMPLEMENTATION_STATUS.md, then the docs for the next task listed there.
Inspect the repo. Propose the plan for that single task and wait for "go".
```
**Milestone start / task:** see [GEMINI_IMPLEMENTATION_PROMPT.md §C–D](GEMINI_IMPLEMENTATION_PROMPT.md).

**Review request (optional second opinion, fresh session):**
```text
Review the diff of branch <name> against docs/blueprint (CANONICAL_SPEC, the task in TASK_BREAKDOWN, and
security docs). Do not edit files. List: correctness bugs, spec deviations, missing tests, security issues,
each with file:line and a concrete fix.
```

## 5. When Gemini gets stuck

| Symptom | Owner action |
|---|---|
| Same test fails after 3 attempts | Stop the session. Ask for a `KNOWN_ISSUES.md` entry with the failing output. Start a fresh session to diagnose only that failure, with no new code until the cause is identified. |
| Agent proposes weakening a security check | Reject it. Point to AGENT_RULES "Never". Ask for an alternative design or a blocker entry. |
| Agent invents an API field or param | Ask for the official docs URL. If there is none, have it mark the field `UNVERIFIED` in code comments and `KNOWN_ISSUES.md` and write a handwritten fixture from docs. |
| PR is too large | Ask it to split along task boundaries. Merge nothing until the split is done. |
| Drift from CANONICAL_SPEC names | Ask for a rename PR before continuing. |
| Flaky test | Quarantine it per [TEST_STRATEGY §13](../quality/TEST_STRATEGY.md) and log it. |
| Free-tier quota exhausted ⚠️ | Pause, or switch to a smaller model for docs and tests work. Never switch to paid APIs without deciding to explicitly. |
| Spike result contradicts the blueprint (e.g., S1 favors Ink) | That is expected and fine. Record it in `DECISIONS.md`, update the affected ADR in `docs/blueprint/ADR/` via PR, then continue. |

## 6. Using parallel agents (if Antigravity offers them) ⚠️
Safe to parallelize:
- research a library API
- write golden-frame tests for an already-merged component
- review a PR
- draft docs

Never parallelize edits to the same package or to shared files (`protocol`, settings schema, status files). Only the main session merges.
