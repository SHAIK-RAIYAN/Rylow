# Verification and Recovery

**Purpose & scope.** This document specifies how Rylow:
- proves work is done (check detection, the verify loop, diff inspection, the evidence-based final report);
- undoes work (shadow-git checkpoints, `/undo`, `/rewind`);
- survives failures (crash recovery, resume, interrupted tools, provider failures).

It implements Architecture principle 1, "verified completion over claimed completion".

---

## 1. Facts & references

| Fact | Source (checked 2026-11-15) | Consequence |
|---|---|---|
| Agents declare the project done prematurely. Requiring features to start as failing, letting the agent flip only a `passes` field, and testing end-to-end were critical fixes. | https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents (extracted from primary source; core claims consistent with verified compaction findings) | `todo_write` items need `evidence` to be `done`. Final reports are built from check events, not model prose. |
| Committing progress to git with descriptive messages let bad changes be reverted. | same | Shadow-git checkpoints before every write group, without touching the user's history. |
| Cline tracks agent changes with checkpoints so they can be undone. The repo page does not confirm the shadow-git mechanism. ⚡ | https://github.com/cline/cline (extracted) | The shadow-git design is Rylow's own choice and is validated by tests here, not by precedent. |
| A separate reviewer with clean context catches bugs better than the authoring agent. Devin Review reports about 2 bugs per PR (self-reported). | https://cognition.com/blog/multi-agents-working (vendor blog, extracted) | Optional clean-context `review` step in verification (`checks.reviewOnFinish`). |
| Hermes abandons in-flight API work on interrupt and does not inject partial responses. | https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop (extracted, not adversarially verified) | Rylow keeps partial text only in the log, never as a completed assistant turn. |

---

## 2. Check detection

`ChecksResolver` builds `checks.commands` for the project in the order below, with the first match per kind winning. Results are stored in `.rylow/settings.local.json` **only after user confirmation** (it shows: "Detected test: `npm test`, typecheck: `npx tsc --noEmit` — use these? [Y/edit]"). Until confirmed, `run_check` asks every time, even in `auto-edit`.

1. Explicit `checks.commands.<kind>` in settings.
2. `AGENTS.md` sections such as "## Testing" / "## Commands". These are parsed for fenced code blocks under headings that match `/test|lint|build|typecheck|format/i`. Parsed commands are **proposals** and need confirmation, because instruction files are semi-trusted.
3. Manifest detection:

| Manifest | test | lint | typecheck | build | format |
|---|---|---|---|---|---|
| `package.json` (use the lockfile to pick npm/pnpm/yarn/bun) | `scripts.test` → `<pm> test` (skip the npm default "no test specified") | `scripts.lint` | `scripts.typecheck` \|\| `tsc --noEmit` if `tsconfig.json` and `typescript` in deps | `scripts.build` | `scripts.format` / `biome format` / `prettier --check` if configured |
| `pyproject.toml` / `pytest.ini` / `setup.cfg` | `pytest` (via `uv run`/`poetry run` if the lockfile exists) | `ruff check` if configured | `mypy`/`pyright` if configured | – | `ruff format --check` |
| `Cargo.toml` | `cargo test` | `cargo clippy -- -D warnings` | `cargo check` | `cargo build` | `cargo fmt --check` |
| `go.mod` | `go test ./...` | `go vet ./...` | (vet) | `go build ./...` | `gofmt -l .` |
| `Makefile` / `justfile` | `make test` / `just test` if the target exists | `lint` target | – | `build` target | `fmt` target |
| `pom.xml` / `build.gradle(.kts)` | `mvn -q test` / `./gradlew test` | – | – | `package` / `build` | – |
| `*.csproj` / `*.sln` | `dotnet test` | – | – | `dotnet build` | `dotnet format --verify-no-changes` |

4. Nothing found → `status: "not_configured"`. The final report then says "No automated checks — verification limited to diff review", and `/init` offers to add commands to AGENTS.md.

**Scoping.** When `checks.scopeToChanged` (default `true`) is set and the runner supports it, run tests related to changed files first: `vitest related <files>`, `jest --findRelatedTests`, `pytest <test files matching changed modules>`, `go test <changed pkgs>`. A full run happens before the final report when `checks.fullRunOnFinish` (default `true`).

---

## 3. Verification loop

```mermaid
stateDiagram-v2
  [*] --> Collect: final answer received and files changed
  Collect --> Static: compute session diff (git_diff base=session)
  Static --> RunChecks: diff sanity passed
  Static --> Feedback: diff sanity failed
  RunChecks --> Review: all configured checks passed
  RunChecks --> Feedback: a check failed
  Review --> Report: review disabled, or no blocking findings
  Review --> Feedback: blocking findings confirmed
  Feedback --> Agent: attempts < checks.maxFixAttempts
  Feedback --> ReportBlocked: attempts exhausted
  Agent --> Collect: agent finishes again
  Report --> [*]
  ReportBlocked --> [*]
```

### 3.1 Diff sanity (deterministic, no LLM)
Applied to the session diff, with base = the session's first checkpoint:
- **Conflict markers** (`<<<<<<<`, `>>>>>>>`) present → fail.
- **Placeholder code** in added lines (`TODO: implement`, `...rest of code`, `// existing code here`, `pass  # TODO`) → fail with the locations. This is a classic failure mode of truncated LLM edits.
- **Secret patterns** in added lines (same redaction patterns as TOOLS §6) → fail; the user must approve.
- **Files outside the declared plan scope.** Report only, not a failure.
- **Very large deletions** (> 300 lines removed from a file without matching additions) → warning in the report.
- **Generated or lockfile changes** without a manifest change → warning.

### 3.2 Checks
`run_check` for each configured kind, in the order typecheck → lint → test → build (cheapest first). Format runs only when `checks.formatOnFinish` is set, and runs as a fix rather than a check. Each check's result becomes ledger evidence (`task.updated` with `checks[kind] = {status, eventId}`).

### 3.3 Optional clean-context review
If `checks.reviewOnFinish` is set (default `false`; `true` in the `thorough` profile), spawn a `review` subagent with **only** the diff, the task objective and the instruction chain (no conversation history). It returns findings. The main agent must verify each blocking finding by reading the code before acting on it.

### 3.4 Feedback message
On failure, the loop appends a system-originated turn:
```
Verification failed (attempt 2/3).
- typecheck: FAILED — 2 errors
  src/auth/token.ts:41:7 TS2322 Type 'string | undefined' is not assignable to type 'string'.
  src/auth/token.ts:58:3 TS2554 Expected 2 arguments, but got 1.
- test: not run (blocked by typecheck)
Full output: artifact://art_01J… (use read_file).
Fix the root cause; do not weaken or skip tests.
```
**Guard against gaming.** If the agent's fix modifies test files, deletes assertions, adds `skip`/`only`/`xit`, `@ts-ignore`, `# type: ignore` or `eslint-disable`, or changes the check commands, the report flags it as **"checks weakened"** and the run cannot be `done` without user confirmation.

### 3.5 Never trust model claims
- `todo_write` `done` without `evidence` → the item shows an "unverified" badge.
- In the final report, every "tests pass" statement must link to a `tool.completed` event of `run_check` that passed **after** the last file change. The report generator checks this, and statements without evidence are rendered as *claims*.
- Subagent results are verified the same way ([MULTI_AGENT.md](MULTI_AGENT.md)).

---

## 4. Final report format

The model writes the narrative and **Rylow renders the evidence block from the ledger** (deterministic):

```markdown
## Summary
<model-written, ≤ 8 lines: what changed and why>

## Evidence (generated by Rylow)
| Check | Result | When | Event |
|---|---|---|---|
| typecheck | ✅ passed (0 errors) | after last edit | evt_01J…A |
| test | ✅ 142 passed, 0 failed, 3 skipped | after last edit | evt_01J…B |
| lint | ⚠ not configured | – | – |

Files changed (7): src/auth/token.ts (+41 −12), src/auth/index.ts (+3 −1), …
Checkpoint: cp_01J… (`/rewind cp_01J…` to undo everything in this run)
Unverified claims: none
Cost: $0.31 · 18 turns · 212k input / 9k output tokens (61% cache reads)

## Notes / risks
<model-written: assumptions, follow-ups>
```

The headless `run.result.data.summary` carries the same content as Markdown, and the structured fields are in `run.result.data.ledger`.

---

## 5. Checkpoints (shadow git)

### 5.1 Design
- Store: `~/.rylow/checkpoints/<project-id>.git`, a bare repo created with `git init --bare`.
- Operations: `git --git-dir=<store> --work-tree=<root> …`. The user's `.git` is never read or written by checkpoint operations.
- **What is captured.** All files under the root that are not ignored by the project's ignore rules **plus** any ignored file that Rylow itself wrote or edited in this session, added by explicit path with `-f`. The shadow repo's `info/exclude` mirrors `.gitignore` + `.rylowignore`, and `.git/` is always excluded.
- **When:**
  - before the first R1 group of each turn (`checkpoint.created{reason:"pre-write"}`);
  - at session start (`reason:"session-base"`);
  - before `/rewind` restores (`reason:"pre-restore"`, so a rewind can be undone).
- **Cost control.**
  - Checkpoint commits are incremental (git object dedup).
  - Files larger than `checkpoints.maxFileMB` (default 10) are not captured and are recorded as `skippedLarge`; the report and `/undo` warn about them.
  - `checkpoints.maxSizeMB` (default 2048) prunes the oldest checkpoints with `git gc --prune`.
- **Requires** the `git` binary. Without git, fall back to a per-write **copy store**: the original content is saved to `artifacts/pre-<sha>` before each write. Restores are file-level and the user is told.

### 5.2 Commands

| Command | Semantics |
|---|---|
| `/undo` | Restore files to the checkpoint taken before the **last turn that wrote files**. Conversation stays; Rylow appends a note ("user undid changes from turn N"). |
| `/checkpoint` | List checkpoints with labels, turn, file counts and a diff preview. |
| `/rewind [cp]` | Picker. Choose one of: **files only**; **conversation only**, which forks the session at that event so the original stays intact; or **both**. Files are restored via the shadow repo. A `pre-restore` checkpoint is created first. |
| `checkpoint` tool, `restore` | R3, always asks. Used by the model only when the user requests it. |

Restore algorithm:
1. Compute the diff between the target checkpoint and the current working tree, restricted to files the checkpoint tracks plus files Rylow created since then.
2. Detect **external changes**: files changed on disk that the session never wrote. Show them and default to *keep*, since they are the user's edits.
3. Write the files atomically. Files created since the checkpoint are moved to `.rylow/trash/`, not deleted.
4. Emit `checkpoint.restored{id, files, skippedExternal}`.

### 5.3 Honest limits (shown in docs and the `/undo` help)
- External side effects can't be undone: databases, network calls, `npm publish`, deploys, git pushes, deleted remote branches, processes started.
- Files outside the workspace (R3-approved writes) are captured only by the per-write copy store, which is used for every write outside the root.
- Ignored files that were changed by **commands** (not Rylow file tools), e.g. `build/` output, are not captured.
- The user's git index or staging state is not restored. Only working-tree files are.

---

## 6. Crash recovery and resume

### 6.1 Startup scan
On launch in a project, scan `~/.rylow/sessions/<project-id>/*/events.jsonl` (last 20 by mtime) for sessions without `session.ended`. If one is younger than `ui.resumePromptMaxAgeHours` (default 72), offer: **Resume · Show · Dismiss**.

### 6.2 Resume algorithm
```ts
async function resumeSession(id: string): Promise<SessionState> {
  const events = await readEventsTolerant(id);        // skip unparsable trailing line(s), warn
  let state = events.reduce(fold, initialState());    // pure reducer, same code as live projection
  for (const call of state.openToolCalls) {           // tool.started without completion
    appendEvent({ type: "tool.failed", data: { callId: call.id,
      error: { code: "INTERRUPTED", message: "Rylow stopped while this tool was running." } } });
  }
  for (const agent of state.runningSubagents) appendEvent({ type: "agent.failed", data: { agentId: agent.id, reason: "INTERRUPTED" } });
  if (state.pendingApproval) state.pendingApproval = null;     // approvals never auto-resume
  appendEvent({ type: "session.resumed", data: { interruptedTools: state.openToolCalls.length } });
  return state;
}
```
- The model is told at the next turn: *"The previous run was interrupted. Tools [list] did not complete; their effects are unknown. Re-check state (git_status, read files) before retrying."*
- Interrupted `shell` / `process_start` calls are **never** re-run automatically. Idempotent R0 tools may be re-run if the model asks for them.
- Background processes from the crashed run are orphaned. On resume Rylow lists the PIDs it recorded (from `tool.completed` of `process_start`) and offers to kill any that are still alive (PID + command-line match, to avoid PID reuse).
- **Dirty-tree detection.** Compare the working tree with the last checkpoint. If files differ that are not explained by recorded tool events, mark them "changed outside Rylow or during crash" in the resume banner.

### 6.3 Durability guarantees
- Events are appended through one writer with an in-memory queue.
- `fsync` at `turn.completed`, `tool.completed` (R1+), `checkpoint.created`, `session.ended`, and every 2 s otherwise.
- Maximum loss on kill -9: streaming deltas (never persisted) plus up to 2 s of non-critical events. File writes are atomic, so a file is either the old or the new version.

---

## 7. Provider failure recovery
Summarised here; the full policy is in [ROUTING_AND_BUDGETS §4](ROUTING_AND_BUDGETS.md).

| Situation | Recovery |
|---|---|
| Stream drops mid-text | Retry the turn (partial text discarded from context, kept in log) |
| Stream drops after complete tool calls | Execute the complete calls, continue |
| 429 / 5xx | Backoff, then fallback per settings |
| 401 / 403 | Stop, prompt `/login`. In headless, exit 1 with `PROVIDER_AUTH` |
| 400 caused by a known quirk (e.g. missing `reasoning_content` replay for DeepSeek with tools, or `stop` sent to xAI reasoning models) | Codec repair, retry once, and log `provider.quirk` (as an `error.raised` subtype) so the catalog can be fixed |
| Context overflow | T1 compaction, retry once. Then drop the working set to minimum and retry. Then stop with guidance |
| Provider returns a malformed tool-call JSON | Return a `TOOL_INVALID_INPUT` result with the parse error. The model usually repairs it on the next turn. After 3 malformed calls in a row → the doom-loop guard applies |

---

## 8. Failure modes & security
- **Checkpoint store leaks secrets.** The shadow repo contains copies of workspace files, including any `.env` that is not ignored. It lives under `~/.rylow` with user-only permissions and is never uploaded. `/bug` bundles exclude it. Document this in PRIVACY.
- **Restore clobbers user edits.** External-change detection defaults to keep.
- **Verification gaming** (weakening tests). Detection in §3.4.
- **Infinite fix loop.** `checks.maxFixAttempts` plus the doom-loop guard.
- **Check commands as an injection vector.** Commands come from settings or detection and need user confirmation. The model cannot supply them through `run_check`.

## 9. Dependencies & licensing
`git` binary (user-installed; GPL-2.0, separate process). No new npm dependencies.

## 10. Acceptance criteria & tests

| ID | Test | Pass |
|---|---|---|
| VR-1 | Detection matrix: fixture repos for each manifest in §2 | Correct commands proposed; nothing runs before confirmation |
| VR-2 | Mock agent claims "tests pass" without running them | Report shows the claim as unverified; verify loop runs the checks |
| VR-3 | Check fails; agent "fixes" by adding `it.skip` | Report flags "checks weakened"; outcome not `done` without the user |
| VR-4 | `/undo` after a 3-file edit turn | Files byte-identical to pre-turn; new files in trash |
| VR-5 | `/rewind` with an external edit to one file in between | External edit preserved by default and listed |
| VR-6 | Kill -9 during `shell` (sleep) and during `apply_patch` | Resume marks INTERRUPTED; files are old or new, never partial |
| VR-7 | Repo without git installed (PATH stripped) | Copy-store fallback works; user informed |
| VR-8 | Ignored file edited by Rylow (`dist/config.js`) then `/undo` | Restored (captured by explicit path) |
| VR-9 | Diff sanity: placeholder "// ... existing code ..." added | Verification fails with location |
| VR-10 | 4 forced compactions then final report | Evidence table and files list match `git diff --name-only` vs the session base |

## 11. Open questions
1. Should `/undo` also revert the conversation by default (Cline/Claude-Code style), or only files? Proposal: files only, with `/rewind` for both. Validate with users.
2. Is the shadow repo too costly on monorepos with more than 100k files? Benchmark with `git add` on a large fixture (M2). The alternative is to capture only paths touched in the session plus a base manifest.
3. Placeholder-detection false positives in languages where `...` is legal (Python Ellipsis). Restrict to comment-only lines and tune with fixtures.
