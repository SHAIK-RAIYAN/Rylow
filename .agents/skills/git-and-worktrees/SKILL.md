---
name: git-and-worktrees
description: Implement Rylow's git features — read tools (git_status, git_diff, git_log), branch/commit with approval, shadow-git checkpoints that never touch the user's repo history (/undo, /rewind), and git worktrees for isolated subagent writers. Use for packages/tools/src/git, core/src/session/checkpoints.ts, and orchestrator worktree code.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Git and worktrees (Rylow)

## When to activate
- Git tools, checkpoints, `/undo`, `/rewind`, `/diff`, `/git`, `git_worktree`, and subagent merges.

## Read first
1. `packages/core/src/session/checkpoints.ts` (shadow-git checkpoints)
2. `packages/tools/src/git/` (git tool schemas)
3. `packages/core/src/orchestrator/worktree.ts` and `merge.ts` (writer subagent worktrees)
4. `DECISIONS.md`

## Workflow
1. Run the `git` binary with argument arrays (`spawn("git", ["-C", root, "status", "--porcelain=v2", "-z"])`). Use machine-readable formats (`--porcelain=v2 -z`, `--numstat`, `--format=%H%x00…`). Never parse human-readable output.
2. **Checkpoints (shadow git):**
   - Use `GIT_DIR=~/.rylow/checkpoints/<project-id>.git GIT_WORK_TREE=<root> git add -A && git commit` with a fixed Rylow author and the event id in the message.
   - Do this before the first R1 call of each batch.
   - Respect `.gitignore`, but explicitly add ignored files that Rylow itself edits.
   - Restoring means checking out the tree into the worktree, then reporting files that changed externally since the checkpoint.
3. Never modify the user's `.git` for checkpoints. Never run `git stash`, `reset --hard`, `clean -fd` or `push` without R3 approval.
4. `git_commit` is R1 and asks unless `git.autoCommit` is true. Its default is false. It uses the user's git identity. Rylow never edits git config.
5. **Worktrees:** `git worktree add <root>/../.rylow-worktrees/<repo>/<agent-id> -b rylow/<agent-id> <base-sha>`.
   - The subagent's jail is that path.
   - On completion, produce a diff against `base-sha`.
   - The main agent applies it with `apply_patch`.
   - Remove the worktree and branch with `git worktree remove --force` and `git branch -D`, unless the user keeps them via `agents.keepWorktrees`.
6. Run `git worktree prune` on startup to clean up orphans from crashes.

## Constraints
- Checkpoints do not restore changes made outside Rylow after the checkpoint without warning. Detect them and report them. Never claim a full restore of untracked files that were ignored and not tracked by Rylow.
- Large repos: enforce `checkpoints.maxSizeMB` and prune the oldest checkpoints with a notice.
- Handle repos without git: checkpoints still work through the shadow repo, and git tools return "not a git repository".

## Definition of done
- Fixture-repo tests cover checkpoint create/restore including untracked files, the user's repo log is unchanged, a worktree lifecycle runs, a conflict is detected, and orphan worktree prune works.
