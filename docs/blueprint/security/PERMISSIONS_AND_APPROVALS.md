# Permissions & Approvals — Policy Engine Spec

**Purpose & scope.** Exact rules for deciding whether a proposed tool call runs, asks, or is denied. Covers rule schema & evaluation, risk classification, the shell command classifier, approval UX, workspace trust, plan/yolo modes, filesystem boundaries and approval auditing. Lives in `@rylow/core` (`policy/`) and `@rylow/sandbox` (`jail/`, `classifier/`).
**Normative identifiers:** risk levels `R0–R3` and modes `plan · ask · auto-edit · auto · yolo` from [CANONICAL_SPEC §6](../CANONICAL_SPEC.md). Research date 2026-11-15.

---

## 1. Facts & references

| Fact | Source (checked 2026-11-15) |
|---|---|
| OpenCode V2 rules: `{action, resource, effect}`, effect `allow/ask/deny`, **last matching rule wins**, no match ⇒ `ask`; saved "always" approvals never override a configured deny; its shell scanner parses Bash/Zsh/POSIX sh/PowerShell and refuses commands it can't analyze. *Fast-changing.* | https://opencode.ai/v2/docs/permissions/ |
| Codex: sandbox modes `read-only / workspace-write / danger-full-access`; approval policies `on-request`, `never` (older `untrusted` retired); `.git` kept read-only and `.agents`, `.codex`, `.aws` protected in writable roots; may start read-only until a directory is trusted. *Fast-changing.* | https://learn.chatgpt.com/docs/sandboxing · https://learn.chatgpt.com/docs/agent-approvals-security.md |
| Cline Plan mode can read/search but not modify files or run commands; Act mode can. | https://docs.cline.bot/core-workflows/plan-and-act |
| Agent Skills `allowed-tools` is experimental and agent-specific. | https://agentskills.io/specification |

## 2. Inputs and outputs of the policy engine

```ts
// @rylow/core/policy
interface PolicyInput {
  tool: string;                         // canonical tool name or "mcp__server__tool"
  args: unknown;                        // already schema-validated
  agent: { id: string; role: AgentRole; isSubagent: boolean; writeScope?: string[]; worktree?: string };
  mode: ApprovalMode;                   // effective mode (after trust + sandbox adjustments)
  workspace: { root: string; additionalDirectories: string[]; trusted: boolean };
  sandbox: { active: boolean; kind: "seatbelt" | "bwrap" | "srt-windows" | "container" | "none"; network: "off" | "allowlist" | "on" };
  provenance: string[];                 // event ids of untrusted content read in this turn (for approval UI)
}

type Decision =
  | { effect: "allow"; risk: Risk; reason: string; matchedRule?: RuleRef }
  | { effect: "ask";   risk: Risk; reason: string; prompt: ApprovalPrompt; matchedRule?: RuleRef }
  | { effect: "deny";  risk: Risk; reason: string; code: PolicyErrorCode; matchedRule?: RuleRef };
```

Evaluation pipeline (pure function, unit-testable, no I/O except `realpath` via injected FS):

```mermaid
flowchart TD
  A[Proposed call] --> B[Resolve targets: paths realpath, command parse, URL, MCP server]
  B --> C[Classify risk R0-R3 + flags]
  C --> D{Any DENY rule matches?}
  D -->|yes| X[deny]
  D -->|no| E{Hard invariants violated?}
  E -->|yes| X
  E -->|no| F{Mode table says?}
  F -->|deny| X
  F -->|auto| G{ASK rule matches?}
  G -->|yes| Q[ask]
  G -->|no| OK[allow]
  F -->|ask| H{ALLOW rule or saved approval matches?}
  H -->|yes, risk R0-R2| OK
  H -->|yes, risk R3 and rule is user/managed scope| OK
  H -->|no| Q
```

## 3. Rule schema and evaluation semantics

```jsonc
// settings: permissions.rules (user | project | local | managed scopes)
{
  "permissions": {
    "rules": [
      { "effect": "deny",  "tool": "shell",      "pattern": "git push --force*" },
      { "effect": "deny",  "tool": "read_file",  "path": "**/secrets/**" },
      { "effect": "allow", "tool": "shell",      "pattern": "npm test" },
      { "effect": "allow", "tool": "shell",      "pattern": "npm run lint*" },
      { "effect": "ask",   "tool": "web_fetch",  "domain": "*.example.com" },
      { "effect": "allow", "tool": "mcp__github__get_issue" }
    ]
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `effect` | `"allow" \| "ask" \| "deny"` | |
| `tool` | string, glob over tool names (`mcp__github__*`, `*`) | required |
| `pattern` | string (for `shell`): matched against **each parsed simple command** normalized as `argv.join(" ")`; `*` wildcard at token granularity end only (`npm run lint*`) | optional |
| `path` | glob relative to workspace root (or absolute) for fs tools; matched against **realpath** | optional |
| `domain` | host glob for `web_fetch`/`web_search`/network | optional |
| `scope` | set by loader (`user/project/local/session/managed`) — not user-writable | — |

**Semantics: deny-wins, then mode, then most-specific allow/ask.** We deliberately differ from OpenCode V2's last-match-wins:

| Property | Last-match-wins (OpenCode V2) | **Deny-wins (Rylow)** |
|---|---|---|
| Order sensitivity across merged scopes | High — a later project rule can silently override a user deny | None for denies |
| Safety under malicious project config | Requires careful scope ordering | A deny anywhere (user, managed, project) cannot be undone by any allow |
| Expressiveness ("deny dir except one file") | Natural | Use `ask`/`allow` on the file + narrower deny glob; documented pattern |
| Explainability | "rule #7 matched last" | "denied by user rule X" — simpler mental model |

Justification: Rylow merges rules from up to five scopes including untrusted-ish project config; a monotonic **deny-wins** guarantee is easier to reason about and test (SEC-MS-002). Among non-deny rules, the **most specific** match wins (specificity = literal characters in pattern/path/domain; ties → `ask` beats `allow`). No match ⇒ fall through to the mode table.

**Hard invariants (cannot be changed by any rule):**
1. Writes to protected paths (§7) are R3 and never auto-allowed except through Rylow's own git/checkpoint tools.
2. A subagent may not write outside its declared `writeScope` and worktree.
3. `delegate` beyond `agents.maxDepth` is denied.
4. Reading `~/.rylow/credentials.json` or keychain stores is denied (not even askable).
5. Secrets detected in outbound URLs/queries ⇒ deny (`POLICY_SECRET_IN_URL`).
6. Project-scope rules cannot `allow` an R3 operation (loader drops them with a warning).

## 4. Risk classification

### 4.1 Per-tool base risk
From [CANONICAL_SPEC §7](../CANONICAL_SPEC.md); modifiers:

| Modifier | Effect |
|---|---|
| Target path outside `workspaceRoot ∪ permissions.additionalDirectories` | read → R3 (ask), write → R3 |
| Target path is protected (§7) | R3 |
| Target matches secret-path set ([THREAT_MODEL §5.2](THREAT_MODEL.md)) | R3 for read |
| `write_file` overwrite of a file not read this session / changed since | not a risk change — rejected with `STALE_READ` |
| Network to domain not in `web.allowedDomains` and `web.requireApprovalForNewDomains` | ask (in any mode except yolo) |
| MCP tool marked by user as `readOnly: true` in `mcp.servers.<n>.tools` | R0; else R2; tools whose MCP `annotations.destructiveHint` is true ⇒ R3 (annotations are untrusted hints — they can only **raise** risk, never lower it) |

### 4.2 Command classifier (`@rylow/sandbox/classifier`)

**Step 1 — dialect.** `shell.dialect`: `auto` ⇒ `pwsh`/`powershell` on Windows if available else `cmd`; `bash` if `$SHELL` is bash/zsh/sh-like on POSIX. The `shell` tool executes in the same dialect it was parsed in.

**Step 2 — parse** into a list of *simple commands* with operators:
- **POSIX/bash:** tokenizer handling quotes, escapes, `;` `&&` `||` `|` `&`, redirections (`>`, `>>`, `2>`, `<`, here-docs), subshells `( )`, command substitution `$( )` and backticks (recursively parsed), process substitution `<( )`, variable expansion (`$VAR` treated as unknown token), `eval`, `source`/`.`.
- **PowerShell:** pipelines `|`, statement separators `;`, `&&`/`||` (pwsh 7), script blocks `{ }`, call operator `&`, `iex`/`Invoke-Expression`, `-EncodedCommand`, subexpressions `$( )`.
- **cmd:** `&`, `&&`, `||`, `|`, `^` escapes, `%VAR%`, `call`, `for /f`, `cmd /c`.
- Implementation: hand-written tokenizer per dialect in TS (no dependency); target ≤ 1 ms for typical commands. Fuzz-tested.
- **Unparseable / ambiguous constructs ⇒ R3** (e.g., unbalanced quotes, here-docs feeding interpreters, `eval`, `iex`, `-EncodedCommand`, `[ScriptBlock]::Create`, `bash -c "<dynamic>"` with variable content).

**Step 3 — classify each simple command; overall risk = max.**

| Class | Examples | Risk |
|---|---|---|
| Known read-only | `ls`, `dir`, `cat`, `type`, `head`, `tail`, `wc`, `pwd`, `echo` (no redirect), `which`, `where`, `rg`, `grep`, `find` (without `-exec`/`-delete`), `git status/diff/log/show/branch --list`, `node --version`, `Get-ChildItem`, `Get-Content`, `Select-String`, `Test-Path` | R0* |
| Build/test/dev (project-local effects) | `npm test`, `npm run <script>`, `pnpm …`, `yarn …`, `bun test`, `pytest`, `go test`, `cargo test/build`, `make`, `tsc`, `eslint`, `biome`, `prettier --check`, `dotnet test` | R2 |
| Package install | `npm install/i/ci`, `pip install`, `cargo add`, `go get`, `brew install`, `winget`, `apt` | R2 (network + supply chain); global flags (`-g`, `--global`, `sudo`) ⇒ R3 |
| Network-capable | `curl`, `wget`, `nc`, `ssh`, `scp`, `rsync`, `ftp`, `Invoke-WebRequest`, `iwr`, `irm`, `Invoke-RestMethod`, `git fetch/pull/clone` | R2; with upload flags (`-d @file`, `-T`, `--upload-file`, `-F`, `scp local remote`) ⇒ R3 |
| Interpreter on dynamic input | `sh -c`, `bash -c`, `python -c`, `node -e`, `powershell -Command`, piping into `sh`/`bash`/`python`/`node`/`iex` | R3 |
| Destructive | `rm -r/-rf/-f`, `rmdir /s`, `del /s /q`, `Remove-Item -Recurse/-Force`, `git reset --hard`, `git clean -f*`, `git checkout -- .`, `git restore .`, `git push` (any), `git push --force/-f/--force-with-lease`, `git branch -D`, `git rebase`, `git filter-*`, `dd`, `mkfs`, `format`, `diskpart`, `chmod -R`, `chown -R`, `shutdown`, `kill -9` on non-child PIDs, `docker rm/rmi/system prune/volume rm`, `kubectl delete`, `terraform apply/destroy`, `vercel remove`, `npm publish`, `npm unpublish`, SQL `DROP|TRUNCATE|DELETE` via CLI clients | R3 |
| Privilege | `sudo`, `su`, `doas`, `runas`, `Start-Process -Verb RunAs` | R3 (and denied in `auto` even with sandbox) |
| Unknown binary | anything not in tables | R2 if sandbox active and no redirection outside workspace, else R3 |

*R0 commands become R2 if they write via redirection (`>`, `>>`, `Out-File`, `Set-Content`) — redirect target is path-jailed; outside workspace ⇒ R3.

Classifier output:
```ts
interface CommandAnalysis {
  dialect: "bash" | "pwsh" | "cmd";
  commands: { argv: string[]; risk: Risk; class: string; redirects: { op: string; target: string; inJail: boolean }[] }[];
  risk: Risk;                 // max
  parseOk: boolean;
  flags: ("network" | "destructive" | "privilege" | "interpreter" | "global-install" | "outside-jail")[];
  explanation: string;        // shown in approval UI, e.g. "2 commands; `curl … | sh` pipes network content into an interpreter"
}
```

Tables are data (`classifier/rules/*.json`) so they can be extended without code; user additions via `shell.safeCommands` (R0-ify, user/managed scope only) and `shell.dangerousCommands`.

## 5. Mode table and adjustments

Base table: [CANONICAL_SPEC §6](../CANONICAL_SPEC.md). Effective-mode adjustments, applied in order:

1. **Workspace untrusted ⇒ `plan`** (regardless of requested mode) until trusted.
2. **`auto` without active OS sandbox ⇒ behaves as `auto-edit`** for R2 (asks), with a one-time status-line notice "sandbox unavailable — commands will ask". (Windows default.)
3. **`yolo` requires** `permissions.allowYolo: true` in **user or managed** scope **and** explicit `--mode yolo` on this launch (or `/mode yolo` + typed confirmation `yolo`). Never persisted as default. Hard invariants (§3) still apply; banner stays visible in status line in error color.
4. **Headless (`rylow run`)**: anything resolving to `ask` ⇒ if `--yes`, auto-approve **only R1–R2 within the mode's permitted set** (never R3); anything else that needs approval (R3, or any `ask` without `--yes`) stops the run with outcome `needs_input` (**exit 3**, per [agent/AGENT_LOOP.md §8](../agent/AGENT_LOOP.md)) after emitting `tool.approval.requested`, so a CI wrapper can see exactly which call needed approval. R3 is auto-allowed headless only if an explicit `allow` rule from **user or managed** scope matches.
5. **Subagents** inherit the parent's effective mode **capped** at `agents.subagentMode` (default `auto-edit` for worktree writers, `plan` for read-only roles). Subagent approvals bubble up to the main UI with the agent label.
6. **Managed policy** (`/etc/rylow/managed-settings.json`, `%ProgramData%\Rylow\managed-settings.json`, `/Library/Application Support/Rylow/managed-settings.json`) may set `permissions.maxMode` (e.g., `auto-edit`) and lock keys.

## 6. Workspace trust

- Trust store: `~/.rylow/trust.json` → `{ "<realpath>": { "trustedAt": ISO, "settingsHash": sha256 } }`.
- First launch in an untrusted dir: show a trust dialog listing what trusting enables: project settings summary (rules, MCP servers with commands, check commands, skills count), with choices **Trust** / **Trust read-only (stay in plan)** / **Quit**. Headless: untrusted ⇒ `plan` unless `--trust` flag.
- If `.rylow/settings.json` hash changes after trust, show a diff and re-confirm before applying new values (old trusted values keep applying meanwhile).
- `$HOME` itself and filesystem roots (`/`, `C:\`) cannot be trusted as workspaces (warn: "open a project directory").

## 7. Filesystem boundaries

- **Jail roots:** `workspace.root` = git toplevel of cwd if inside a repo, else cwd (realpath). Plus `permissions.additionalDirectories` (user/local scope only; project scope may *propose*, shown in trust dialog). Temp dir (`os.tmpdir()/rylow-<session>`) is always writable.
- **Resolution:** `resolveInJail(p)`: `abs = path.resolve(root, p)`; if exists → `fs.realpathSync.native(abs)`; else realpath of nearest existing ancestor + remaining segments (reject `..` in remainder). Membership via `isWithin(real, root)` using `path.relative` (no `startsWith` string tests), case-insensitive on win32/darwin-default.
- **Protected paths** (writes R3 always; reads as noted):

| Path | Read | Write |
|---|---|---|
| `.git/**` (dir or `gitdir:` pointer file) | R0 | only via `git_*`/`checkpoint` tools |
| `.rylow/settings.json`, `.rylow/settings.local.json`, `.rylow/skills/**`, `.rylow/commands/**` | R0 | R3 (permission escalation vector) |
| `.agents/**`, `AGENTS.md`, `RYLOW.md` | R0 | R1 normally; R3 if `permissions.protectInstructions=true` (default true) |
| `.env`, `.env.*` (not `.env.example`/`.env.sample`), `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc` | R3 | R3 |
| `~/.ssh/**`, `~/.aws/**`, `~/.config/gcloud/**`, `~/.azure/**`, `~/.kube/**`, `~/.docker/config.json`, `~/.rylow/**` | R3 (credentials file: deny) | R3 |
| `.vscode/settings.json`, `.idea/**`, `.github/workflows/**`, `.husky/**`, git hooks via `core.hooksPath` | R0 | R3 (code-execution/CI vectors) |

## 8. Approval UX

Approval widget (reserved region, cannot be drawn by untrusted text — [THREAT_MODEL T-TE-3](THREAT_MODEL.md)):

```
╭─ Approval needed · R3 dangerous · shell ─────────────────────────────╮
│ $ git push --force origin main                                        │
│ why: destructive (force push); proposed after reading: issue #42 (web)│
│ cwd: ~/proj   sandbox: none   network: on                             │
│ [y] once  [s] this session  [a] always (project-local)  [n] deny  [e] edit │
╰───────────────────────────────────────────────────────────────────────╯
```

| Choice | Persistence | Constraints |
|---|---|---|
| `y` once | none | — |
| `s` session | in-memory for session (also restored on `resume`) | pattern = exact parsed argv per simple command |
| `a` always | appended to `.rylow/settings.local.json` `permissions.rules` (local scope, git-ignored) as `allow` with **suggested generalized pattern** shown and editable (e.g., `npm run test*`) | **not offered for R3** (only once/session); never overrides any deny; disabled for subagent-originated prompts unless parent agent role=main |
| `n` deny | reason optional (fed to model as `POLICY_DENIED_BY_USER` + text) | |
| `e` edit | user edits command/args; edited call re-runs classification | marks event `edited: true` |

Diffs: R1 approvals (in `ask` mode) show the unified diff with syntax highlighting; batch approval for a multi-file `apply_patch` shows a file list + expandable per-file diffs; "approve all in this patch" is one decision.

Timeouts: interactive approvals don't time out; headless see §5.4. Multiple pending approvals from parallel subagents are queued FIFO, each labeled with agent id.

## 9. Plan mode

`plan` = read-only investigation + `todo_write` + `ask_user` + `delegate` (read-only roles only) + allowlisted R0 shell. Exit via `/plan` toggle, `Shift+Tab` mode cycle, or approving the plan (`[Enter] approve plan & switch to auto-edit`). The approved plan is written to the task ledger (`plan.updated`).

## 10. Audit of decisions

Every decision produces `tool.approval.requested`/`tool.approval.resolved` (if asked) and an audit line ([SECRETS_PRIVACY_AUDIT §6](SECRETS_PRIVACY_AUDIT.md)) with: tool, redacted args digest, risk, effect, matched rule (scope+index), mode, sandbox kind, decided-by (`policy|user|managed`), provenance event ids.

## 11. Failure modes

| Failure | Handling |
|---|---|
| Classifier bug under-classifies | Defense in depth: OS sandbox + checkpoints; classifier rules have golden tests (≥ 300 commands per dialect) |
| `realpath` fails (permissions) | Treat as outside jail (R3) |
| Rules file invalid | Ignore that scope's rules, show error, **keep denies from other scopes**; managed invalid ⇒ fail closed (`plan`) |
| User fatigue → always `a` | "always" not offered for R3; `/permissions` view to review/remove saved rules |

## 12. Dependencies & licensing
Pure Rylow code; no external parser dependency (avoid supply-chain & license complexity). `picomatch` (MIT) for globs.

## 13. Acceptance criteria & tests
- Unit: decision table tests for every (mode × risk × rule) combination (5×4×4 = 80 cases) — exhaustive.
- Classifier golden corpus: `classifier/__fixtures__/{bash,pwsh,cmd}.jsonl` ≥ 300 cases each incl. adversarial (`ls;rm -rf /`, `` `curl x` ``, `$(…)`, `iex (iwr …)`, `cmd /c "del /s"`), expected risk & flags; 100% must pass.
- Fuzz: random token sequences never crash; unparseable ⇒ R3.
- SEC-MS-002: project `allow shell(*)` + user `deny shell(rm *)` ⇒ `rm -rf x` denied.
- SEC-SB-003: Windows, no sandbox, mode `auto` ⇒ `npm test` asks.
- Trust: untrusted fixture repo forces plan; settings hash change triggers re-confirm.

## 14. Open questions
1. Should `a` (always) suggestions be learned across projects (user scope)? Proposed: no — local scope only in v1.
2. PowerShell AST-grade parsing could use `pwsh -NoProfile -Command [System.Management.Automation.Language.Parser]::ParseInput` when pwsh exists — more accurate but spawns a process (~150 ms). Evaluate in M2.
3. Specificity tie-breaking may confuse users; `/permissions explain <command>` command should show the full evaluation trace (added to notes).
