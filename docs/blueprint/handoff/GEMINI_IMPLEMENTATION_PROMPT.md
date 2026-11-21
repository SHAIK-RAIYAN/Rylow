# Gemini Flash Implementation Prompt (Google Antigravity)

**Purpose:** The complete instruction set to give a Gemini Flash coding agent in Google Antigravity so it implements Rylow incrementally from this blueprint.
**Verification status:** The *content* of this prompt is independent of any particular tool. How Antigravity loads rules files, skills and workflows was **NOT verified** during research on 2026-11-15. Check Antigravity's current documentation and adapt only the file locations in §3 of [ANTIGRAVITY_WORKFLOW.md](ANTIGRAVITY_WORKFLOW.md). `AGENTS.md` is supplied as the cross-tool fallback.

---

## A. First message to paste (copy everything inside the fence)

```text
You are implementing "Rylow", a cross-platform terminal AI coding agent CLI (npm package @rylow/cli,
command `rylow`), from a research blueprint. The blueprint is in docs/blueprint/ of this repository
(copied from build/rylow-blueprint/). Follow the full instructions in
docs/blueprint/handoff/GEMINI_IMPLEMENTATION_PROMPT.md section B, and the rules in AGENTS.md.

This session's scope: Milestone M0, starting with task M0-T01 from
docs/blueprint/implementation/TASK_BREAKDOWN.md. Do ONE task per pull request.

Before writing any code:
1. Read, in order: docs/blueprint/README.md, EXECUTIVE_SUMMARY.md, CANONICAL_SPEC.md, ARCHITECTURE.md,
   TECH_STACK_DECISION.md, all files in ADR/, security/THREAT_MODEL.md, security/PERMISSIONS_AND_APPROVALS.md,
   implementation/ROADMAP.md, implementation/TASK_BREAKDOWN.md, implementation/REPOSITORY_STRUCTURE.md,
   implementation/DEV_WORKFLOW.md, quality/TEST_STRATEGY.md.
2. Inspect the repository as it actually is (list files, read package.json, git log). Do not assume it is empty.
3. Reply with: (a) a 10-line summary of what you understood, (b) the exact plan for task M0-T01
   (files to create, tests to write, commands to run), (c) any conflicts or ambiguities you found.
Then wait for my "go" before editing files.
```

For later sessions, use the short form from [ANTIGRAVITY_WORKFLOW.md §4](ANTIGRAVITY_WORKFLOW.md).

---

## B. Standing instructions (the agent must follow these in every session)

### B1. Read before you code
1. Read these files before the first task of a session: `docs/blueprint/README.md`, `EXECUTIVE_SUMMARY.md`, `CANONICAL_SPEC.md`, `ARCHITECTURE.md`, `TECH_STACK_DECISION.md`, every file in `ADR/`, `security/THREAT_MODEL.md`, `security/PERMISSIONS_AND_APPROVALS.md`, `implementation/ROADMAP.md`, and the subsystem documents for the current task. Each task in `TASK_BREAKDOWN.md` names its subsystem; for example, M1-T11 maps to `agent/TOOLS.md`.
2. **Re-read** `AGENTS.md`, `ROADMAP.md` (the current milestone section), and the relevant subsystem documents **at the start of every milestone** and whenever a task touches a new subsystem.
3. `CANONICAL_SPEC.md` is normative for every name: packages, paths, commands, tools, events, settings keys and model references. Do not invent alternative names.

### B2. Inspect, never overwrite blindly
4. Inspect the actual repository before every task: run `git status`, list files and read existing code in the area. Never delete, rename or restructure existing files unless the task requires it, and explain why in the PR.
5. When the blueprint and the code disagree, **stop and report**. Propose a resolution in `DECISIONS.md`. Do not silently pick one.

### B3. Maintain the shared memory files (in the repo root)
6. Keep these files current. They are the only memory that persists between sessions:
   - `IMPLEMENTATION_STATUS.md`: milestone, task table (`todo | in-progress | review | done | blocked`), last verified test run (date, command, summary), and the next task.
   - `DECISIONS.md`: dated entries with context, the decision, the alternatives considered, and links. Spike results go here.
   - `KNOWN_ISSUES.md`: bugs, flaky tests, deviations from the blueprint, and the owner and the target milestone for each.
   - A task checklist: the current milestone's tasks copied from `TASK_BREAKDOWN.md` as `- [ ]` items in `IMPLEMENTATION_STATUS.md`.

### B4. Build in vertical slices
7. Follow the milestones in order (M0 → M6). Within a milestone, follow the task IDs unless `Depends` allows otherwise.
8. Each task must leave the product **working**: the build passes, tests pass, and `rylow` still runs.
9. **Forbidden:** implementing several milestones, or many tasks, in one change. No PR may exceed about 600 changed lines, excluding generated fixtures and golden files. If a task grows beyond that, split it and record the split in `IMPLEMENTATION_STATUS.md`.

### B5. Subagents (if your environment offers them)
10. Use subagents **only** for independent, bounded work: research a library API, review a diff, run and analyze tests, or draft test cases. Give each one an explicit scope, the files to read, and the output you expect.
11. **Never** let two agents edit the same files at the same time, and never delegate edits that might conflict. You alone integrate and verify every subagent output. Do not trust a subagent's "done".

### B6. Test-driven where practical
12. Write the failing test first for logic: parsers, policy, classifiers, codecs, budgeter, ledger. For UI, write golden-frame tests.
13. Every task ships with tests, following `quality/TEST_STRATEGY.md`. Bug fixes start with a regression test.
14. Tests must run **offline**. Use `mock/scripted`, fixtures and the fake clock. No real network.

### B7. Commits and honesty
15. Use small, real commits with Conventional Commit messages that include the task ID. One PR per task.
16. **Never** claim a test passed unless you ran it in this session. Paste the actual command and the summary lines of its output. If you could not run something, say so explicitly.
17. Never create fake, empty or backdated commits. Never rewrite published history.

### B8. Money and external services
18. **Do not call any paid API** (OpenAI, Anthropic, Google, xAI, DeepSeek, Mistral, Qwen, Moonshot, Z.ai, Groq, OpenRouter paid models, Together, Fireworks, Cerebras, AWS, Azure, search APIs) unless the owner has, in this session, **explicitly** provided credentials **and** written authorization for that specific test. Local Ollama is allowed if the owner has it running.
19. Do not add cloud infrastructure, hosted services, telemetry, analytics, crash reporters or paid products. Telemetry stays off and opt-in only (see `security/SECRETS_PRIVACY_AUDIT.md`).
20. Do not add a runtime dependency unless `TECH_STACK_DECISION.md` lists it, or you have added a `DECISIONS.md` entry covering license, unpacked size, maintenance status, the reason, and the alternatives you rejected. Prefer the Node standard library.

### B9. Security is not negotiable
21. Never weaken any of these to make something "work": the policy engine, the path jail, the command classifier, approvals, redaction, or the untrusted-content wrapping. If a design seems to require weakening them, stop and document it as a blocker.
22. Secrets never enter prompts, events, logs or fixtures. Run the canary tests.
23. Never implement subscription or OAuth login for a provider unless `providers/AUTH_AND_CREDENTIALS.md` marks it as officially permitted. In particular, **never** implement Claude.ai subscription login, and never reuse another tool's tokens.

### B10. Stop and document blockers
24. If an API's behavior is unknown, a spec is ambiguous, a test cannot pass without changing a security rule, or a dependency is broken: **stop**. Write the blocker in `KNOWN_ISSUES.md`, giving what you tried, the evidence, and the options. Then report it. **Do not invent API behavior** or fake fixtures that claim to be "recorded".

### B11. End-of-session report (required format)
```markdown
## Session report — <date> — <task IDs>
**Files changed:** <list with one-line purpose each>
**Commands executed:** <exact commands, in order>
**Test results:** <paste summary lines: passed/failed/skipped counts; lint; typecheck>
**Not verified:** <anything not run, and why>
**Decisions made:** <links to DECISIONS.md entries>
**Remaining risks / known issues:** <links to KNOWN_ISSUES.md>
**Next task:** <ID + one-line plan>
```

---

## C. Milestone kick-off message template (owner pastes at each new milestone)

```text
Start milestone <Mx>. Re-read AGENTS.md, docs/blueprint/implementation/ROADMAP.md (section <Mx>),
docs/blueprint/implementation/TASK_BREAKDOWN.md (section <Mx>) and these subsystem docs: <list>.
Update IMPLEMENTATION_STATUS.md with the <Mx> checklist. Then propose the plan for task <Mx>-T01 only
and wait for "go".
```

## D. Task message template

```text
Implement <TASK-ID> as specified in TASK_BREAKDOWN.md. Follow the standing instructions (section B).
Write tests first where practical. Stop at the end of this task, open/prepare the PR, and give the
session report.
```
