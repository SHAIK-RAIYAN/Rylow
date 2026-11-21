# Developer Workflow

**Purpose:** Explain how to set up, build, test, debug and contribute to Rylow at zero cost.
**Audience:** The owner, contributors, and the AI implementer (Gemini Flash in Antigravity).

---

## 1. Local setup

| Requirement | Version | Notes |
|---|---|---|
| Node.js | **24 LTS recommended** (`.nvmrc`); ≥ 22.19.0 supported | Node LTS lines on 2026-11-15 were 26, 24 and 22 (https://nodejs.org/en/about/previous-releases, checked 2026-11-15) |
| npm | Ships with Node | Workspaces are built in, so no pnpm or yarn is needed |
| git | ≥ 2.40 | Needed for worktrees and the shadow-git checkpoints |
| ripgrep (`rg`) | Optional | The `grep` tool falls back to a JS implementation |
| Bun | Optional, ≥ 1.3 | Only for Bun compatibility testing |
| Ollama | Optional | Free local model for real end-to-end testing |
| bubblewrap + socat | Optional (Linux) | Needed for the OS sandbox, spike S3 / M2 |

```bash
git clone <your-repo-url> rylow && cd rylow
npm ci
npm run build
npm test
npm run link:cli        # makes `rylow` on PATH point to your local build
rylow doctor
rylow --model mock/scripted run "hello"   # zero-cost smoke test
```

**Free real-model testing:**
```bash
ollama pull <a tool-calling coder model>     # pick from Ollama library; document what you used
rylow provider add ollama                      # defaults to http://localhost:11434
rylow --model ollama/<model> "explain this repo"
```

## 2. Scripts

| Script | Purpose |
|---|---|
| `npm run build` | tsdown bundle into `packages/cli/dist/` |
| `npm run dev` | rebuild on change (tsdown `--watch`) and run with `node --watch` |
| `npm test` | all vitest projects, offline |
| `npm test -- -t "<name>"` / `--project core` | run a filtered subset |
| `npm run test:golden` / `-- -u` | TUI golden frames, check or update |
| `npm run lint` / `npm run format` | Biome |
| `npm run typecheck` | `tsc -b` |
| `npm run bench -- ci` | offline benchmark subset |
| `npm run perf:quick` | P1/P2/P19 quick perf gate |
| `npm run gen:schema` / `gen:fixtures` | regenerate generated files |
| `npm run check:deps` | enforce package layering |

## 3. Branching and commits

- **Trunk-based.** Branch from `main` using `feat/<task-id>-<slug>`, for example `feat/M1-T11-edit-tools`. Use one task from [TASK_BREAKDOWN.md](TASK_BREAKDOWN.md) per branch and PR.
- **Conventional Commits:** `feat(tools): add apply_patch atomic apply (M1-T11)`. Allowed types: `feat`, `fix`, `test`, `refactor`, `perf`, `docs`, `build`, `ci` and `chore`.
- Keep commits small and real. **Never** create empty or fake commits, and never commit with failing tests on `main`.
- Squash-merge the PR. The squash title must be a Conventional Commit.

## 4. PR checklist (copied into `.github/pull_request_template.md`)

- [ ] Task ID and link. Scope is limited to that task.
- [ ] Tests added or updated. Paste the `npm test` summary output (real, not paraphrased).
- [ ] `npm run lint && npm run typecheck` pass.
- [ ] No new runtime dependency, or a `DECISIONS.md` entry exists covering license, size, maintenance and why.
- [ ] No network or paid API in tests. No secrets in fixtures. Canary tests still pass.
- [ ] Golden-frame diffs reviewed if the TUI changed.
- [ ] `IMPLEMENTATION_STATUS.md` updated, and `KNOWN_ISSUES.md` if needed.
- [ ] Docs updated (user docs and/or blueprint section if behavior diverged).
- [ ] Security-relevant change? The threat-model entry was checked and a SEC test added.

## 5. Recording provider fixtures

The default is fixtures **handwritten from official docs** (`source: "handwritten-from-docs"` plus the docs URL).

Recording real traffic is **owner-authorized only**:
```bash
RYLOW_ALLOW_PAID=1 rylow dev record-fixture --provider deepseek --case tool-call-reasoning --model <id>
```
- The recorder strips `Authorization`, `x-api-key`, cookies and any configured secret, and refuses to write if a canary or key pattern is still present.
- Review the fixture diff by hand before committing it.
- Local providers (Ollama) can be recorded freely without `RYLOW_ALLOW_PAID`.

## 6. Debugging

- **Logs:** `RYLOW_LOG_LEVEL=debug rylow …`, then `tail -f ~/.rylow/logs/rylow-<date>.log`. Logs are redacted.
- **Event stream:** `rylow run --json "…" | jq -c 'select(.type|startswith("tool."))'`.
- **Session inspection:** `rylow sessions show <id> --events`, or read `~/.rylow/sessions/<project-id>/<session-id>/events.jsonl` directly.
- **TUI debugging:**
  - `RYLOW_TUI_DEBUG=1` writes each frame's raw bytes to `~/.rylow/logs/frames-<pid>.bin`. Replay them with `node scripts/replay-frames.mjs` into `@xterm/headless` and print the result.
  - Run the golden harness for a single screen: `npm run test:golden -- -t "approval dialog"`.
  - Test without a terminal emulator: `RYLOW_TEST_TTY=1 COLUMNS=80 LINES=24`.
  - When the terminal is left in a broken state after a crash, run `rylow doctor --reset-terminal`. It pops the kitty keyboard mode, disables mouse and bracketed paste, and shows the cursor. The manual fix is `printf '\e[<u\e[?2004l\e[?25h'`.
- **Node inspector:** `node --inspect-brk packages/cli/dist/cli.js …`. Source maps are enabled in dev builds.

## 7. Working with the AI implementer
See [../handoff/ANTIGRAVITY_WORKFLOW.md](../handoff/ANTIGRAVITY_WORKFLOW.md). Summary: one task per session or PR. The owner reviews each PR before the next task starts, and the status files are the shared memory between sessions.
