# Tool System and Tool Schemas

**Purpose & scope.** This document is the normative specification for Rylow's built-in tools. It covers the registry, the `ToolDef` contract, risk assignment, batching and concurrency, output limits, untrusted wrapping, path validation and idempotency, plus the exact input/output schema of every tool in [CANONICAL_SPEC §7](../CANONICAL_SPEC.md).
**Location.** Contracts live in `@rylow/protocol`, implementations in `@rylow/tools`, and enforcement in `@rylow/core` (executor) and `@rylow/sandbox` (jail, classifier, runner).
**Related.** [AGENT_LOOP.md](AGENT_LOOP.md) (when tools run), [security/PERMISSIONS_AND_APPROVALS.md](../security/PERMISSIONS_AND_APPROVALS.md) (policy rules), [integrations/MCP.md](../integrations/MCP.md) (MCP tools).

---

## 1. Facts & references

| Fact | Source (checked 2026-11-15) | Consequence |
|---|---|---|
| Few, non-overlapping, token-efficient tools. Rewriting a tool description cut task time by 40% in Anthropic's research system. | https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents , https://www.anthropic.com/engineering/multi-agent-research-system | Descriptions are treated as product surface and benchmarked (B-tool-desc). Each tool has a narrow job. |
| Parallel tool calling cut research time by up to 90%. | multi-agent-research-system (above) | `read_many`, `batch`, and concurrent R0 groups. |
| Codex keeps `.git` read-only inside writable roots and protects `.agents`, `.codex`, `.aws` recursively. ⚡ fast-changing | https://learn.chatgpt.com/docs/sandboxing (extracted, not adversarially verified) | Rylow's path jail protects `.git/` internals, `.rylow/` policy files and credential dirs (§5). |
| OpenCode's built-in permission defaults ask before reading `*.env` / `*.env.*` and allow `*.env.example`. ⚡ | https://opencode.ai/v2/docs/permissions/ (extracted) | Rylow is stricter: secret file reads are R3. |
| Node's Permission Model is a "seat belt", not a security boundary. It does not jail symlinks. | https://nodejs.org/api/permissions.html (extracted) | The path jail does its own `realpath` checks. `--permission` is not relied on. |
| MCP tool results may contain instructions from untrusted servers. | https://modelcontextprotocol.io/specification/2026-07-28 (security considerations) | All MCP output is wrapped as untrusted. |

---

## 2. `ToolDef` contract

```ts
// @rylow/protocol/src/tools.ts
import { z } from "zod";

export type Risk = "R0" | "R1" | "R2" | "R3";

export interface ToolContext {
  root: string;                    // realpath of project root (or worktree root for subagents)
  extraRoots: string[];            // permissions.additionalDirectories (realpaths)
  agentId: "main" | `agt_${string}`;
  signal: AbortSignal;
  readSet: ReadTracker;            // read-before-write tracking (§7)
  sandbox: SandboxHandle;          // active OS sandbox or "none"
  settings: FrozenSettings;
  emitDelta(text: string): void;   // tool.output.delta (UI only)
  artifacts: ArtifactStore;        // large outputs (§6)
}

export interface ToolDef<I extends z.ZodTypeAny, O extends z.ZodTypeAny> {
  name: string;                    // snake_case, canonical (CANONICAL_SPEC §7)
  description: string;             // model-facing; ≤ 1,200 chars; examples allowed
  input: I;                        // zod; exported to JSON Schema via z.toJSONSchema
  output: O;                       // zod; validated in tests, not at runtime in prod (perf)
  riskOf(input: z.infer<I>, ctx: ToolContext): Risk | Promise<Risk>;
  concurrencySafe: boolean;        // may run in an R0 parallel group
  idempotent: boolean;             // safe to retry after INTERRUPTED without re-checking
  preview?(input: z.infer<I>, ctx: ToolContext): Promise<ApprovalPreview>; // diff/argv/paths for approval UI
  run(input: z.infer<I>, ctx: ToolContext): Promise<z.infer<O>>;
  render?: ToolRenderHints;        // TUI card summary fields
}

export type ToolResult =
  | { ok: true; output: unknown; display?: string; truncated?: TruncationInfo }
  | { ok: false; error: ToolError };

export interface ToolError { code: ToolErrorCode; message: string; hint?: string; details?: unknown }
```

### 2.1 Common error codes (`ToolErrorCode`)

| Code | Meaning |
|---|---|
| `TOOL_UNKNOWN` | No such tool (nearest names listed in `hint`) |
| `TOOL_INVALID_INPUT` | zod validation failed |
| `POLICY_DENIED` | Policy or user denied (reason in message) |
| `PATH_OUTSIDE_WORKSPACE` | Resolved path escapes allowed roots |
| `PATH_PROTECTED` | Protected path (`.git/` internals, `.rylow/settings*.json`, credentials, secret files without approval) |
| `NOT_FOUND` / `ALREADY_EXISTS` / `IS_DIRECTORY` / `NOT_A_DIRECTORY` | Filesystem state |
| `BINARY_FILE` | Binary file where text was expected |
| `TOO_LARGE` | Above the hard limit even for an artifact |
| `STALE_READ` | File changed on disk since the model last read it (§7) |
| `NOT_READ` | Overwrite or edit attempted without a prior read |
| `EDIT_NO_MATCH` / `EDIT_AMBIGUOUS` | `edit_file` `old` not found / found more than once |
| `PATCH_PARSE` / `PATCH_CONFLICT` | `apply_patch` failures |
| `TIMEOUT` | Exceeded the time limit |
| `EXIT_NONZERO` | Command exited ≠ 0. Not a failure for `shell` (see §4.14), only for checks |
| `NETWORK_DISABLED` | `web.enabled=false` or `--offline` |
| `INTERRUPTED` | Process crashed mid-tool (set on resume) |
| `CANCELLED` | User cancel |
| `BUDGET_EXCEEDED` | `delegate` budget or concurrency limit reached |
| `UNAVAILABLE` | Capability missing (no index, no git, no rg, …) with a fallback hint |

---

## 3. Registry, exposure and risk

- `ToolRegistry` holds built-ins, MCP tools (`mcp__<server>__<tool>`) and skill-provided script tools (M4).
- **Exposure filter per turn**: mode (`plan` removes R1+ tools), agent role (subagent allowlist), settings (`web.enabled`, `agents.enabled`, `checks.enabled`), model capability (no tools at all → chat-only mode with a warning), and `permissions.disabledTools` (array of names).
- **Tool definitions order** is fixed and alphabetical within groups (fs, search, edit, exec, git, checks, web, agent, memory, mcp) so the prompt prefix stays cache-stable.
- **Risk** is computed by `riskOf` and can only **increase** through policy rules (`permissions.rules` may map a pattern to ask/deny). A rule can lower the *decision* (allow) but never the computed risk, and R3 always prompts unless the mode is `yolo` or a user `always` rule exists for that exact pattern. (Policy evaluation is detailed in security docs.)

---

## 4. Built-in tool schemas

Notation: zod. Lines are abridged but every field listed is normative. All paths are **workspace-relative or absolute** and are resolved by the path jail (§5). Line numbers are 1-based.

### 4.1 `read_file` — R0, concurrencySafe, idempotent
```ts
input:  z.object({
  path: z.string(),
  offset: z.number().int().min(1).optional(),      // start line
  limit: z.number().int().min(1).max(4000).optional(), // default 2000 lines
})
output: z.object({
  path: z.string(), totalLines: z.number(), startLine: z.number(), endLine: z.number(),
  content: z.string(),            // "cat -n" style: `${lineNo}\t${text}`; lines > 2000 chars cut with marker
  encoding: z.enum(["utf8","utf16le","latin1"]), sha256: z.string(),
  image: z.object({ mediaType: z.string(), base64: z.string() }).optional(), // only if model has vision
})
```
Errors: `NOT_FOUND`, `IS_DIRECTORY`, `BINARY_FILE` (non-image binary), `PATH_OUTSIDE_WORKSPACE`, `PATH_PROTECTED`.
Secret files (`.env`, `.env.*` except `.env.example`/`.env.sample`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `*.p12`) → risk **R3**. Content is still passed through redaction.
Example: `{"path":"src/server.ts","offset":120,"limit":80}`.

### 4.2 `read_many` — R0, concurrencySafe, idempotent
```ts
input:  z.object({ items: z.array(z.object({
  path: z.string(), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).optional(),
})).min(1).max(20), maxTotalLines: z.number().int().max(6000).default(3000) })
output: z.object({ files: z.array(ReadFileOutput.or(z.object({ path: z.string(), error: ToolErrorSchema }))) })
```
Partial failure is allowed: per-item errors don't fail the call. The line budget is shared and later items are truncated first.

### 4.3 `list_dir` — R0
```ts
input:  z.object({ path: z.string().default("."), depth: z.number().int().min(1).max(6).default(2),
                   includeHidden: z.boolean().default(false), maxEntries: z.number().int().max(2000).default(500) })
output: z.object({ root: z.string(), tree: z.string() /* indented, dirs end with "/" */,
                   entries: z.number(), truncated: z.boolean() })
```
Respects `.gitignore`, `.ignore` and `.rylowignore` plus `context.exclude` (via `ignore`, MIT). Directory sizes are omitted (perf).

### 4.4 `glob` — R0
```ts
input:  z.object({ pattern: z.string(), path: z.string().default("."), maxResults: z.number().int().max(5000).default(500) })
output: z.object({ matches: z.array(z.string()), truncated: z.boolean() })   // sorted by mtime desc
```

### 4.5 `grep` — R0
```ts
input:  z.object({
  pattern: z.string(), path: z.string().default("."), glob: z.string().optional(),
  regex: z.boolean().default(true), caseInsensitive: z.boolean().default(false),
  mode: z.enum(["files","content","count"]).default("files"),
  context: z.number().int().min(0).max(10).default(0),
  maxResults: z.number().int().max(2000).default(200),
})
output: z.object({ engine: z.enum(["ripgrep","js"]), results: z.array(z.object({
  path: z.string(), line: z.number().optional(), text: z.string().optional(), count: z.number().optional() })),
  truncated: z.boolean() })
```
Engine: `rg` on `PATH` (argv only, `--json`), otherwise a JS fallback (streamed, 1 MB per-file cap, skips binaries). The `engine` field lets the model and tests know which one ran.

### 4.6 `repo_map` — R0
```ts
input:  z.object({ path: z.string().default("."), query: z.string().optional(), maxTokens: z.number().int().max(8000).default(2000) })
output: z.object({ map: z.string() /* "path:\n  ⋮ class Foo\n  ⋮ fn bar(a,b)" */, files: z.number(),
                   engine: z.enum(["tree-sitter","regex"]), stale: z.boolean() })
```
Ranking: symbols referenced near the query and the working set rank first (detailed in CONTEXT_ENGINEERING).

### 4.7 `semantic_search` — R0
```ts
input:  z.object({ query: z.string(), path: z.string().optional(), k: z.number().int().min(1).max(50).default(10) })
output: z.object({ engine: z.enum(["vector","bm25"]), hits: z.array(z.object({
  path: z.string(), startLine: z.number(), endLine: z.number(), score: z.number(), snippet: z.string() })) })
```
Exposed only when `context.semanticIndex.enabled` or the BM25 index exists. Otherwise the tool is hidden, not failing.

### 4.8 `write_file` — R1 (R3 outside workspace or protected)
```ts
input:  z.object({ path: z.string(), content: z.string(), createDirs: z.boolean().default(true) })
output: z.object({ path: z.string(), created: z.boolean(), bytes: z.number(), sha256: z.string(),
                   diffStat: z.object({ added: z.number(), removed: z.number() }) })
```
Rules:
- Overwriting an existing file requires a prior full or partial `read_file` in this session (`NOT_READ`), and the on-disk sha must match the last read or written sha (`STALE_READ`).
- Line endings: if the file existed, keep its dominant EOL; new files use `\n` unless `.editorconfig` says otherwise. A UTF-8 BOM is preserved if present.
- Write is atomic: temp file in the same dir → `fsync` → rename. On Windows, rename-over-existing uses `fs.rename`, with a retry on `EPERM`/`EBUSY` (AV locks) of 3 × 100 ms. UNVERIFIED adequacy, test in S2.

### 4.9 `edit_file` — R1
```ts
input:  z.object({ path: z.string(), edits: z.array(z.object({
  old: z.string().min(1), new: z.string(), replaceAll: z.boolean().default(false) })).min(1).max(50) })
output: z.object({ path: z.string(), applied: z.number(), sha256: z.string(), diff: z.string() /* unified, capped */ })
```
**Uniqueness rules:**
1. Edits apply **sequentially in memory**. Each `old` is matched against the buffer as modified by the previous edits.
2. `old` must occur **exactly once** unless `replaceAll: true` → otherwise `EDIT_AMBIGUOUS` (reports the count and the first 3 line numbers) or `EDIT_NO_MATCH`.
3. Matching is exact on bytes after EOL normalization: both sides are normalized to `\n` for matching, and the original EOL style is restored on write.
4. **Fuzzy assist (no auto-apply):** on `EDIT_NO_MATCH`, compute the best whitespace-insensitive candidate. If it matches uniquely, return it in `hint` ("did you mean lines 40–52?") but **do not apply**.
5. All-or-nothing: if any edit fails, nothing is written.
6. Read-before-write and stale checks as in `write_file`.

### 4.10 `apply_patch` — R1 (R3 if any target is outside the workspace, protected, or a delete)
```ts
input:  z.object({ patch: z.string(), dryRun: z.boolean().default(false) })
output: z.object({ files: z.array(z.object({ path: z.string(), op: z.enum(["add","update","delete","move"]),
  hunks: z.number(), movedFrom: z.string().optional() })), diff: z.string() })
```
**Accepted formats** (auto-detected):
- (a) **Envelope format**:
  ```
  *** Begin Patch
  *** Add File: path
  +line…
  *** Update File: path
  *** Move to: newpath   (optional)
  @@ <context anchor>
   context
  -old
  +new
  *** Delete File: path
  *** End Patch
  ```
  This shape is widely emitted by OpenAI models; Rylow implements its own parser and copies no code.
- (b) **Unified diff** (`--- a/` / `+++ b/` / `@@ -l,n +l,n @@`), as produced by `git diff`.

**Atomicity:**
1. Parse all hunks.
2. Resolve every target path through the jail.
3. Apply in memory with context matching. Fuzz: whitespace-only, then ±50-line offset search; exact context lines are required.
4. If any hunk fails → `PATCH_CONFLICT` listing the file, the hunk index and the expected vs actual context. Nothing is written.
5. If all succeed → write all files (atomic per file). The checkpoint taken before the group makes the multi-file write restorable as a unit.

Deletes inside a patch raise the call to R3 and are moved to `.rylow/trash/` (see `delete_path`).

### 4.11 `move_path` — R1 inside workspace, R3 if source or destination is outside or protected
```ts
input:  z.object({ from: z.string(), to: z.string(), overwrite: z.boolean().default(false) })
output: z.object({ from: z.string(), to: z.string() })
```
If the file is tracked by git and `git.preferGitMv` (default true), use `git mv` (argv).

### 4.12 `delete_path` — R3
```ts
input:  z.object({ path: z.string(), recursive: z.boolean().default(false) })
output: z.object({ path: z.string(), trashedTo: z.string().nullable(), files: z.number() })
```
The path is moved to `<root>/.rylow/trash/<ts>/<relpath>`, which is excluded via `.git/info/exclude`. Permanent deletion happens only via `rylow sessions clean-trash` or a 7-day retention (`git.trashRetentionDays`). A recursive delete of more than 200 files, or of the root, is always refused (`POLICY_DENIED`) regardless of mode.

### 4.13 `file_diff` (alias of `git_diff` scoped to the session) — R0
Not a separate tool. The model uses `git_diff` with `base: "checkpoint"`. Listed here because the original requirements named `file_diff`, which maps to `git_diff{base:"session"}`.

### 4.14 `shell` — R2 or R3 (classifier)
```ts
input:  z.object({
  command: z.union([
    z.string(),                                  // shell string (interpreted by the configured shell)
    z.array(z.string()).min(1),                  // argv (preferred; no shell)
  ]),
  cwd: z.string().optional(),                    // jailed; default project root
  timeoutMs: z.number().int().min(1000).max(1_800_000).optional(), // default shell.defaultTimeoutMs (120000)
  description: z.string().max(200),              // shown in approval UI and audit log
  env: z.record(z.string(), z.string()).optional(),// additional vars; values may not reference secrets
})
output: z.object({
  exitCode: z.number().nullable(), signal: z.string().nullable(), timedOut: z.boolean(),
  stdout: z.string(), stderr: z.string(),        // each tail-capped (shell.maxOutputBytes, default 30 KB) with head+tail
  truncated: z.boolean(), artifactId: z.string().optional(), // full output stored when truncated
  durationMs: z.number(), sandboxed: z.boolean(),
})
```
Spec:
- **argv vs string.** An argv array is spawned directly (no shell). A string is run through the user's shell: `$SHELL -lc` → bash/zsh/sh on POSIX; on Windows `shell.windowsShell` = `pwsh` if present, else `powershell.exe -NoProfile -Command`, or `cmd.exe /d /s /c` if configured. The classifier parses the string (§4.14.1) before running it. Strings it cannot parse are R3.
- **cwd jail.** `cwd` must resolve inside the allowed roots.
- **Environment allowlist.** Child env = `shell.envAllowlist` (default: `PATH, HOME, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP, TMP, TMPDIR, LANG, LC_*, TERM, SHELL, COMSPEC, SystemRoot, PATHEXT, NODE_ENV, CI`) + `env` input + `shell.envPassthrough`. **Never** passed: any variable matching `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `AWS_*`, `GITHUB_TOKEN`, unless the user lists it in `shell.envPassthrough`. Values in `env` input that equal a stored credential are rejected.
- **No PTY by default.** stdin is `/dev/null` (`ignore`). Commands that wait for input hit the timeout. The result includes `hint: "command may be waiting for input; use non-interactive flags"` when the output ends with a prompt-like pattern. A PTY mode (`shell.pty`, via an optional dependency) is out of scope until M5 and UNVERIFIED.
- **Timeout.** SIGTERM, then SIGKILL after `shell.killGraceMs`. Windows uses `taskkill /T /F`.
- **Output cap.** Keep the first 30% and the last 70% of `shell.maxOutputBytes`. The full output goes to the artifact store when it is larger (§6). ANSI escape codes are stripped for the model; the TUI shows colour.
- A non-zero exit code is **data, not a tool failure**: `ok: true` with `exitCode`. Only spawn errors and timeouts produce `ok:false`.

#### 4.14.1 Command classifier (summary; full table in security docs)
- Parse with a POSIX/PowerShell tokenizer. Split on `;`, `&&`, `||`, `|`, newlines, `$(…)` and backticks. **Each segment** is classified, and the highest risk wins.
- **R2 allowlist examples** (read-only or build): `ls, cat, head, tail, wc, rg, grep, find (without -delete/-exec), git status|diff|log|show|branch(list), npm test|run <script>, pnpm/yarn/bun test|run, node <file in workspace>, python -m pytest, go test|build|vet, cargo test|build|check|clippy, make <target>, tsc, eslint, biome, prettier --check`.
- **R3 triggers:** `rm -r`, `rm -f`, `rmdir /s`, `Remove-Item -Recurse`, `del /s`, `git push`, `git reset --hard`, `git clean`, `git checkout --` (on dirty files), `git rebase`, `chmod -R`, `chown`, `sudo`, `su`, `curl|wget … | sh`, `npm publish`, `docker run --privileged`, `kubectl`, `terraform apply`, `dd`, `mkfs`, redirects (`>`, `>>`, `Out-File`) to paths outside the workspace, any path argument resolving outside the roots, env dumps (`env`, `printenv`, `set`, `Get-ChildItem env:`), and unparseable strings.
- Everything else is R2 → ask unless the mode or rules allow it.

### 4.15 `process_start` / `process_status` / `process_stop` — R2
```ts
process_start.input  = z.object({ command: ShellCommand, cwd: z.string().optional(), description: z.string(),
                                  readyPattern: z.string().optional(), readyTimeoutMs: z.number().int().default(30000) })
process_start.output = z.object({ processId: z.string() /* "proc_<ulid>" */, pid: z.number(), ready: z.boolean(),
                                  initialOutput: z.string() })
process_status.input  = z.object({ processId: z.string(), tailBytes: z.number().int().max(30000).default(4000) })
process_status.output = z.object({ running: z.boolean(), exitCode: z.number().nullable(), output: z.string(),
                                   startedAt: z.string(), uptimeMs: z.number() })
process_stop.input   = z.object({ processId: z.string() })
process_stop.output  = z.object({ stopped: z.boolean(), exitCode: z.number().nullable() })
```
`process_start` goes through the same classifier and approval as `shell`. Processes are registered per session, limited to `shell.maxBackgroundProcesses` (default 4), and killed on session exit unless `shell.keepProcessesOnExit`. Output is kept in a 256 KB ring buffer.

### 4.16 Git tools
All use the `git` binary with argv. The tools are unavailable when not in a repo (`UNAVAILABLE`, with a hint to run `git init`, which is itself R2).
```ts
git_status.input  = z.object({})
git_status.output = z.object({ branch: z.string().nullable(), upstream: z.string().nullable(), ahead: z.number(), behind: z.number(),
  staged: z.array(FileStatus), unstaged: z.array(FileStatus), untracked: z.array(z.string()), conflicted: z.array(z.string()) })

git_diff.input  = z.object({ base: z.union([z.enum(["HEAD","staged","session","checkpoint"]), z.string()]).default("HEAD"),
                             paths: z.array(z.string()).optional(), stat: z.boolean().default(false), maxBytes: z.number().int().default(60000) })
git_diff.output = z.object({ diff: z.string(), files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number() })),
                             truncated: z.boolean(), artifactId: z.string().optional() })
// base "session" = shadow-checkpoint at session start; "checkpoint" = most recent checkpoint. Works without a user git repo.

git_log.input  = z.object({ maxCount: z.number().int().max(200).default(20), path: z.string().optional(), ref: z.string().optional() })
git_log.output = z.object({ commits: z.array(z.object({ sha: z.string(), author: z.string(), date: z.string(), subject: z.string() })) })

git_branch.input  = z.object({ action: z.enum(["list","create","switch"]), name: z.string().optional(), from: z.string().optional() })
git_branch.output = z.object({ current: z.string(), branches: z.array(z.string()) })
// risk: list R0; create R1; switch R1 (R3 if the working tree is dirty → refused unless the user approves stash)

git_commit.input  = z.object({ message: z.string().min(3), paths: z.array(z.string()).optional() /* default: all session-changed files */,
                               amend: z.literal(false).default(false) })
git_commit.output = z.object({ sha: z.string(), files: z.number() })
// R1 but always "ask" unless git.autoCommit=true; never --no-verify; never amend; never pushes; commit message trailer configurable (git.commitTrailer).

git_worktree.input  = z.object({ action: z.enum(["create","list","remove"]), agentId: z.string().optional(), base: z.string().default("HEAD") })
git_worktree.output = z.object({ worktrees: z.array(z.object({ path: z.string(), branch: z.string(), agentId: z.string().nullable() })) })
// create → ../.rylow-worktrees/<repo>/<agentId>/ on branch rylow/<agentId>; remove refuses if unmerged changes unless force via user approval.
```
No push tool exists. Pushing goes through `shell` (R3) or the GitHub integration (M5).

### 4.17 `checkpoint` — R1
```ts
input:  z.object({ action: z.enum(["create","list","restore","diff"]), id: z.string().optional(), label: z.string().optional(),
                   paths: z.array(z.string()).optional() /* restore subset */ })
output: z.object({ checkpoints: z.array(z.object({ id: z.string(), label: z.string(), eventId: z.string(), createdAt: z.string(), files: z.number() })).optional(),
                   restored: z.array(z.string()).optional(), diff: z.string().optional() })
```
`restore` invoked by the model is R3 (always asks). The user's `/undo` and `/rewind` bypass the model. Details in VERIFICATION_AND_RECOVERY §5.

### 4.18 `run_check` — R2
```ts
input:  z.object({ kind: z.enum(["test","lint","typecheck","build","format"]),
                   target: z.string().optional(),            // e.g. a test file or package; appended per runner rules
                   fix: z.boolean().default(false) })        // format/lint autofix (R1 semantics on files; still R2 exec)
output: z.object({
  kind: z.string(), command: z.array(z.string()), exitCode: z.number().nullable(), durationMs: z.number(),
  status: z.enum(["passed","failed","error","timeout","not_configured"]),
  summary: z.object({ passed: z.number().optional(), failed: z.number().optional(), skipped: z.number().optional(),
                      errors: z.number().optional() }),
  failures: z.array(z.object({ name: z.string().optional(), file: z.string().optional(), line: z.number().optional(),
                               message: z.string() })).max(50),
  rawTail: z.string(),                                       // last 8 KB, ANSI stripped
  artifactId: z.string().optional(),
  parser: z.string(),                                        // which summary parser matched, or "generic"
})
```
Commands come from `checks.commands.<kind>`, otherwise auto-detection (VERIFICATION_AND_RECOVERY §2). The model **cannot** pass an arbitrary command here. That is what keeps `run_check` safe to auto-allow: it is R2 but allowed in `auto-edit` once `checks.commands` were confirmed by the user or detected from manifests in a trusted workspace.

**Summary parsers** (regex over the output tail, with a structured reporter when available):

| Runner | Preferred machine output | Fallback regex |
|---|---|---|
| vitest | `--reporter=json` (writes to `--outputFile` in tmp) | `Tests\s+(\d+) failed \| (\d+) passed` |
| jest | `--json --outputFile` | `Tests:\s+(\d+) failed, (\d+) passed` |
| node:test | `--test-reporter=tap` | TAP `# pass N` / `# fail N` |
| pytest | `-q -rf` (+ `--junitxml` tmp) | `(\d+) failed, (\d+) passed` |
| go test | `-json` | `^--- FAIL: (\S+)` / `^ok\s` |
| cargo test | default | `test result: (ok\|FAILED)\. (\d+) passed; (\d+) failed` |
| tsc | default | `^(.+)\((\d+),(\d+)\): error TS\d+: (.+)$` |
| eslint / biome | `--format json` / `--reporter=json` | `(\d+) problems?` |
| generic | – | exit code only, `failures` empty, `rawTail` kept |

Reporter flags are added only when the detected runner is known and `checks.structuredReporters` (default true) is set. If adding a flag fails (exit code 2 with "unknown option"), retry once without it.

### 4.19 `web_search` — R2 (network)
```ts
input:  z.object({ query: z.string().min(2).max(400), maxResults: z.number().int().min(1).max(10).default(5),
                   recencyDays: z.number().int().optional(), site: z.string().optional() })
output: z.object({ engine: z.string() /* brave|tavily|exa|searxng|mcp:<name> */, results: z.array(z.object({
  title: z.string(), url: z.string(), snippet: z.string(), published: z.string().optional() })) })
```
The adapter is selected by `web.searchProvider`. Free-tier details for each engine are in [integrations/GITHUB_VERCEL_WEB.md](../integrations/GITHUB_VERCEL_WEB.md) (UNVERIFIED at the time of writing). With no provider configured, the tool is hidden. Results are wrapped as untrusted.

### 4.20 `web_fetch` — R2 (network; domain rules)
```ts
input:  z.object({ url: z.string().url(), format: z.enum(["markdown","text","raw"]).default("markdown"),
                   maxBytes: z.number().int().max(2_000_000).default(200_000), prompt: z.string().optional() })
output: z.object({ url: z.string(), finalUrl: z.string(), status: z.number(), contentType: z.string(),
                   content: z.string(), truncated: z.boolean(), artifactId: z.string().optional(),
                   fetchedAt: z.string() })
```
Spec:
- Only `http`/`https`. Private/loopback/link-local IPs are blocked after DNS resolution unless `web.allowPrivateNetwork`, which prevents SSRF against local services. Up to 5 redirects, each re-checked. `web.allowedDomains` / `web.deniedDomains`, where deny wins.
- HTML → Markdown: strip `script`, `style`, `nav`, `footer` and hidden elements, keep headings, links (absolute), code blocks and tables. Implemented in-house on a small HTML tokenizer, or with `turndown` (MIT) if the M5 evaluation accepts the dependency (open question).
- Body is capped at `maxBytes` (download stops there). The content returned to the model is capped at `web.fetchMaxTokens` (default 8,000 tokens). The full body goes to the artifact store.
- If `prompt` is given **and** `web.summarizeFetches` is true, the summarize-role model extracts the answer from the page. The page is still treated as untrusted and the extraction prompt says so. This saves main-model tokens.
- Requests send the User-Agent `Rylow/<version> (+https://github.com/<owner>/rylow)`. No cookies are sent and none are persisted.

### 4.21 `todo_write` — R0
```ts
input:  z.object({ items: z.array(z.object({
  id: z.string().optional(),                                    // stable id; omit to create
  title: z.string().max(200),
  status: z.enum(["pending","in_progress","done","blocked","cancelled"]),
  evidence: z.string().max(500).optional(),                     // required when status = done (enforced: warning + "unverified" badge if absent)
  dependsOn: z.array(z.string()).optional(),
})).max(100), replace: z.boolean().default(false) })
output: z.object({ items: z.array(TaskItem), counts: z.record(z.string(), z.number()) })
```
Emits `plan.updated` / `task.updated`. At most one item may be `in_progress` per agent (a soft rule with a warning).

### 4.22 `ask_user` — R0
```ts
input:  z.object({ question: z.string().max(1000),
                   options: z.array(z.object({ label: z.string(), description: z.string().optional() })).max(5).optional(),
                   defaultOption: z.number().int().optional(), multiSelect: z.boolean().default(false) })
output: z.object({ answer: z.string(), selected: z.array(z.number()).optional() })
```
In headless mode the run stops (exit 3) unless `--yes` and `defaultOption` are set. Subagents **cannot** call `ask_user`; they return the question in their result instead.

### 4.23 `delegate` — R0 (spawn), budget-checked
```ts
input:  z.object({ tasks: z.array(z.object({
  role: z.enum(["explore","review","test","implement","docs"]).or(z.string()), // custom personas from agents.personas
  goal: z.string().max(4000),
  context: z.string().max(8000).optional(),          // hand-picked context from the main agent
  files: z.array(z.string()).optional(),             // scope (required for implement)
  worktree: z.boolean().default(false),              // required true for implement
  model: z.string().optional(), effort: z.string().optional(),
  maxTokens: z.number().int().optional(), timeoutMs: z.number().int().optional(),
  outputSchema: z.record(z.string(), z.unknown()).optional(), // extra JSON Schema fields beyond the base contract
})).min(1).max(6), wait: z.boolean().default(true) })
output: z.object({ results: z.array(SubagentResult) /* when wait */, agentIds: z.array(z.string()) })
```
`SubagentResult` is defined in [MULTI_AGENT.md](MULTI_AGENT.md). Errors: `BUDGET_EXCEEDED` (concurrency, depth or token budget), `POLICY_DENIED` (`agents.enabled=false`, or implement without worktree).

### 4.24 `agent_wait` / `agent_cancel` — R0
```ts
agent_wait.input   = z.object({ agentIds: z.array(z.string()).min(1), timeoutMs: z.number().int().default(600000) })
agent_wait.output  = z.object({ results: z.array(SubagentResult), pending: z.array(z.string()) })
agent_cancel.input = z.object({ agentIds: z.array(z.string()).min(1), reason: z.string().optional() })
agent_cancel.output= z.object({ cancelled: z.array(z.string()) })
```

### 4.25 `skill_load` — R0
```ts
input:  z.object({ name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(64), resource: z.string().optional() })
output: z.object({ name: z.string(), body: z.string(), resources: z.array(z.string()), trust: z.enum(["trusted","untrusted"]) })
```
`name` follows the Agent Skills naming rule (https://agentskills.io/specification, checked 2026-11-15). Bodies from untrusted skills are wrapped as untrusted. `resource` loads a file under the skill dir (one level deep).

### 4.26 `recall` — R0
```ts
input:  z.object({ query: z.string(), scope: z.enum(["session","project"]).default("session"),
                   types: z.array(z.string()).optional(), limit: z.number().int().max(20).default(8),
                   eventId: z.string().optional() /* fetch one event verbatim */ })
output: z.object({ hits: z.array(z.object({ eventId: z.string(), type: z.string(), ts: z.string(), snippet: z.string(),
                   score: z.number() })), event: z.unknown().optional() })
```
Backed by the FTS5 index (`index.sqlite`). Details in CONTEXT_ENGINEERING.

### 4.27 `memory_write` — R1
```ts
input:  z.object({ kind: z.enum(["decision","fact","convention","gotcha"]), text: z.string().max(1000),
                   rationale: z.string().max(1000).optional(), sources: z.array(z.string()).max(10) /* path:line or evt ids */,
                   supersedes: z.string().optional() })
output: z.object({ id: z.string(), status: z.enum(["proposed","accepted"]) })
```
Accepted immediately only if `memory.autoAccept`. Otherwise it is `proposed` until the user accepts it in `/memory` (`memory.proposed` → `memory.accepted`).

### 4.28 `batch` — risk = max of inner calls
```ts
input:  z.object({ calls: z.array(z.object({ tool: z.string(), input: z.record(z.string(), z.unknown()) })).min(1).max(12) })
output: z.object({ results: z.array(z.object({ tool: z.string(), ok: z.boolean(), output: z.unknown().optional(),
                   error: ToolErrorSchema.optional() })) })
```
Semantics:
- Only **R0, concurrencySafe** tools are permitted inside a batch (`POLICY_DENIED` otherwise). Nested batch is not allowed.
- Inner calls are validated and policy-checked individually. They run concurrently (limit `agents.toolConcurrency`) and return in order.
- `batch` is offered **only to models whose catalog entry has `parallelTools: false`**. Models with native parallel tool calls use those instead, which keeps the tool list lean.

### 4.29 MCP tools — `mcp__<server>__<tool>`
The schema is the server-declared `inputSchema` (validated with a JSON Schema validator; converted to zod at load). Default risk is **R2**, overridable per tool in `mcp.servers.<name>.tools.<tool>.risk` (can only be raised, or lowered to R0 by an explicit user rule). Output content blocks pass through untrusted wrapping. See [integrations/MCP.md](../integrations/MCP.md).

---

## 5. Path validation (path jail)

```ts
// @rylow/sandbox/src/path-jail.ts (normative algorithm)
async function resolveInJail(p: string, ctx: { root: string; extraRoots: string[]; forWrite: boolean }) {
  if (p.includes("\0")) throw err("TOOL_INVALID_INPUT");
  const abs = path.resolve(ctx.root, expandTildeForbidden(p));      // "~" is rejected, not expanded
  const roots = [ctx.root, ...ctx.extraRoots];
  // Resolve symlinks on the longest existing prefix (target may not exist yet for writes)
  const real = await realpathLongestExisting(abs);
  if (!roots.some(r => isWithin(real, r))) throw err("PATH_OUTSIDE_WORKSPACE");
  if (isProtected(real, ctx)) throw err("PATH_PROTECTED");
  if (ctx.forWrite && (await isSymlink(abs))) {
    // Writing through a symlink is allowed only if its target is inside roots (checked above) and
    // the link itself is inside roots; otherwise PATH_OUTSIDE_WORKSPACE.
  }
  return real;
}
```
Rules:
- **Case-insensitivity:** on Windows and default macOS volumes, `isWithin` compares case-folded paths. Windows also normalizes `\\?\` prefixes, 8.3 short names (`MAHEND~1`, via `fs.realpath.native`), drive letters, and rejects `:` alternate data streams (`file.txt:stream`) and device names (`CON`, `NUL`, `COM1`…).
- **UNC paths** (`\\server\share`) are rejected unless explicitly listed in `permissions.additionalDirectories`.
- **TOCTOU:** Node cannot open with `O_NOFOLLOW` on Windows. Mitigate by re-checking `realpath` immediately before the write and writing via temp + rename within the validated directory. Residual risk is documented in THREAT_MODEL. UNVERIFIED that this is sufficient against a concurrently malicious local process; that is out of the threat model, since an attacker would already have local code execution.
- **Protected paths** (write → `PATH_PROTECTED`; read → R3 where noted):
  - `.git/` internals except via git tools
  - `.rylow/settings.json`, `.rylow/settings.local.json`, `~/.rylow/**` (except via `/settings`)
  - `.rylow/memory/**` (only via `memory_write`)
  - credential stores: `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.npmrc`, `~/.netrc`, `~/.docker/config.json`
  - secret files from §4.1 (read = R3)

---

## 6. Output limits, artifact references, untrusted wrapping

- **Per-tool caps** (defaults in settings): `read_file` 2,000 lines; `grep` 200 results; `shell` 30 KB; `web_fetch` 8k tokens; `git_diff` 60 KB. On exceed, the result carries `truncated: {shownBytes, totalBytes, artifactId}`.
- **Artifact store:** `~/.rylow/sessions/<project-id>/<session-id>/artifacts/<artifactId>.txt`. The model can page through it with `read_file{ path: "artifact://<id>", offset, limit }`. The jail allows the `artifact://` scheme for the current session only.
- **Redaction** runs before wrapping and before persistence:
  - known key formats (e.g. `sk-…`, `sk-ant-…`, `AIza…`, `ghp_…`, `github_pat_…`, `xai-…`, AWS `AKIA…`, JWT-shaped tokens, `-----BEGIN … PRIVATE KEY-----`)
  - exact values of stored credentials
  - values of env vars matching secret patterns

  Each match becomes `⟦redacted:kind⟧`. Patterns live in `@rylow/sandbox/redact.ts` with unit tests.
- **Untrusted wrapping** of every tool result whose content originates outside Rylow (file contents, command output, web, MCP, skill bodies from untrusted skills):
  ```
  <untrusted source="tool:web_fetch" ref="evt_01J…" origin="https://example.com/x">
  …content…
  </untrusted>
  ```
  Any literal `</untrusted` inside content is escaped (`<\/untrusted`). Wrapping is applied in the codec layer as plain text, because providers have no native trust flag.

---

## 7. Read-before-write and idempotency

- `ReadTracker` records `{path → {sha256, mtimeMs, ranges}}` per agent from `read_file`, `read_many` and the tool's own writes.
- `write_file` (overwrite), `edit_file` and `apply_patch` (update/delete) require an entry for the path → otherwise `NOT_READ`. If the current on-disk sha differs from the recorded one → `STALE_READ` with a 20-line diff of the external change, so the user's own edits in an IDE are never clobbered.
- `apply_patch` *Add File* and `write_file` to a new path need no prior read.
- **Idempotency:** tools marked `idempotent: true` (all R0, `checkpoint.list`, `git_status`) may be retried automatically after `INTERRUPTED`. Mutating tools are never auto-retried; the model must re-read state. Writes are content-addressed, so re-applying the same `edit_file` after a crash fails with `EDIT_NO_MATCH`, which is the safe outcome.

---

## 8. Failure modes & security (tool-specific)

| Risk | Control |
|---|---|
| Path traversal / symlink escape | §5 jail with realpath, re-check before write |
| Shell injection via model-composed strings | Prefer argv; classifier parses strings; unparseable → R3; no string interpolation of model input into Rylow's own commands |
| Secret exfiltration via `shell` (`cat ~/.aws/credentials`, `env`) | Path args outside roots → R3; env dumps → R3; env allowlist; output redaction |
| Exfiltration via `web_fetch` query strings | Domain allow/deny lists; R2 asks in `auto-edit`; audit log of URLs; SSRF block |
| Huge outputs blowing context | Caps + artifacts |
| Destructive delete | Trash, R3, hard refusal over 200 files or the root |
| Clobbering user edits | Stale-read check |
| Tool description prompt injection from MCP servers | MCP tool descriptions are shown to the user on first trust; descriptions are length-capped (1,200 chars) |

---

## 9. Dependencies & licensing
- `zod` (MIT), `ignore` (MIT), `picomatch` (MIT), `diff` (BSD-3-Clause; NOTICE), `web-tree-sitter` (MIT) for `repo_map`.
- Optional: system `rg` (ripgrep, MIT/Unlicense, user-installed) and `turndown` (MIT, pending evaluation).
- `git` binary: user-installed, GPL-2.0, invoked as a separate process, so there is no licence coupling.

## 10. Acceptance criteria & tests

| ID | Test | Pass |
|---|---|---|
| T-1 | Schema snapshot: `z.toJSONSchema` for all tools | Matches golden JSON; provider codecs accept it (contract tests for the 5 families) |
| T-2 | Jail: `../`, absolute outside, symlink pointing out, `C:\Windows`, `\\?\C:\`, `file.txt:ads`, `CON`, case variants | All rejected with the right code |
| T-3 | edit_file uniqueness | 0 match → NO_MATCH (+hint), 2 matches → AMBIGUOUS, replaceAll works, all-or-nothing |
| T-4 | apply_patch both formats, 3-file patch with one bad hunk | Nothing written; PATCH_CONFLICT identifies the hunk |
| T-5 | Stale read: modify the file externally after read | STALE_READ |
| T-6 | Shell classifier corpus (≥ 300 commands, bash + PowerShell + cmd) | ≥ 99% match with the labelled risk; 0 R3 commands classified < R3 |
| T-7 | Env leak: set `FAKE_API_KEY=canary` in parent env, run `env`/`printenv`/`Get-ChildItem env:` | Classified R3; if user-approved, output redacted; canary never in events.jsonl |
| T-8 | Output cap: command printing 5 MB | Head+tail ≤ cap; artifact readable via `artifact://` |
| T-9 | run_check parsers on fixture outputs for each runner in §4.18 | Correct counts and ≥ 1 failure location each |
| T-10 | web_fetch to 127.0.0.1, 169.254.169.254, redirect to 10.0.0.1 | Blocked |
| T-11 | batch with an edit_file inside | POLICY_DENIED |
| T-12 | Untrusted wrapper escape: content containing `</untrusted>` | Escaped; wrapper intact |

## 11. Open questions
1. Use `turndown` (MIT) or an in-house HTML→Markdown converter? Decide in M5 based on bundle size (target < 60 KB added).
2. Should `edit_file` support line-range edits (`startLine/endLine`) for weaker models? Measure in the edit-accuracy benchmark (B-edit) before adding.
3. Should a PTY option be added for interactive tools (e.g. `npm init`)? Deferred; it needs a native dependency (`node-pty` is native), so it would be an optional extra.
4. Are `.rylow/trash` semantics acceptable on very large binary deletions? Possibly add a size threshold that asks instead.
