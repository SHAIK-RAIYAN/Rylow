# Skills System

**Purpose and scope.** Rylow supports reusable, installable workflows ("skills") that follow the open **Agent Skills** format (`SKILL.md`). This document defines spec compliance, discovery, installation, trust, versioning, selection by the agent, and a zero-cost "marketplace".

---

## 1. Facts and references (checked 2026-11-15)

| Fact | Status | Source |
|---|---|---|
| A skill is a directory with a required `SKILL.md`: YAML frontmatter, then Markdown. `scripts/`, `references/` and `assets/` are recommended optional dirs, but **not a closed list**, so loaders must accept other files. | Verified 3-0 | https://agentskills.io/specification |
| Required frontmatter: `name` (1–64 chars, `[a-z0-9-]`, no leading/trailing hyphen, no `--`, **must equal the parent dir name**) and `description` (1–1024 chars, non-empty) | Verified 3-0 | same |
| Optional frontmatter: `license`, `compatibility` (≤ 500 chars), `metadata` (string→string map), `allowed-tools` (space-separated list of pre-approved tools, e.g. `Bash(git:*) Read`; **experimental, support varies**) | Verified 3-0 | same |
| Three-stage progressive disclosure: ~100 tokens of name+description load for every skill at startup. The body loads on activation (< 5000 tokens recommended; SKILL.md < 500 lines). Resources load only when needed. | Verified 3-0 | same |
| File references use relative paths from the skill root, one level deep. Reference validator: `skills-ref validate` (github.com/agentskills/agentskills). | Extracted | same |
| MCP TS SDK v2.4.0 added a "Skills" feature (unclear relation to this format) | Extracted, UNVERIFIED relation | MCP SDK release notes |
| Pi shares skills, extensions, prompt templates and themes as npm or git packages | Verified 3-0 | https://github.com/earendil-works/pi |

## 2. Discovery locations (CANONICAL_SPEC §3)

Highest precedence first; same-name collisions are resolved by this order and reported in `/skills`.

1. `<root>/.rylow/skills/<name>/SKILL.md` (project, Rylow-specific)
2. `<root>/.agents/skills/<name>/SKILL.md` (project, cross-tool convention)
3. `~/.rylow/skills/<name>/SKILL.md` (user, includes installed skills)
4. `~/.agents/skills/<name>/SKILL.md` (user, cross-tool, **read-only**: Rylow never writes there)
5. Built-in skills shipped in `@rylow/cli` (`dist/skills/`), e.g. `rylow-init-agents-md`, `rylow-code-review`, `rylow-write-tests`

Discovery is a shallow scan (depth 1 under each root), cached by directory mtime, and is under 20 ms for 200 skills (target).

## 3. Loader and validation

```ts
export interface SkillMeta {
  name: string; description: string;
  license?: string; compatibility?: string; metadata?: Record<string, string>;
  allowedTools?: string[];               // parsed from "allowed-tools"; a REQUEST, not a grant
  dir: string; source: "project" | "project-agents" | "user" | "user-agents" | "builtin";
  trust: "trusted" | "untrusted" | "blocked";
  version?: string;                      // from lockfile (installed) or metadata.version
  bodyTokens: number;                    // estimated
  contentHash: string;                   // sha256 of SKILL.md + file list (+ file hashes)
}
```

Validation rules (`rylow skills validate [path]`):
- All §1 frontmatter rules.
- YAML parsed with `yaml` in safe mode (no custom tags).
- SKILL.md ≤ 500 lines → warning above; ≤ 2,000 lines → hard limit.
- Body > 5,000 tokens → warning.
- Relative file references must resolve inside the skill dir (no `..`, no absolute paths, no symlinks escaping the dir).
- Unknown frontmatter keys → warning (forward compatible).

An invalid skill is listed with its errors and never loaded.

## 4. Progressive disclosure in Rylow

- **Stage 1 (index):** the context engine adds a *skill index* to the stable prompt prefix. It lists `name — description` for every **trusted or builtin** skill, plus untrusted project skills marked `[needs approval]`, sorted by name for cache stability. The cap is `skills.indexMaxTokens` (default 2,000). Past the cap, the index is truncated by source precedence and a `skill_search` hint is added (M5; see open questions).
- **Stage 2 (activation):** the model calls `skill_load({ name })` (R0). It returns the SKILL.md body wrapped as `<skill name="…" source="…" trust="…">…</skill>` plus a listing of the skill's files (paths and sizes). The user can also activate with `/skills <name>`, `#name` in the composer, or a slash command if the skill declares `metadata.command`. Activation is recorded as an event (`tool.completed` of `skill_load`), and the loaded body is part of the working set. After compaction, the ledger records "active skills: X", and the body is re-loaded fresh if still active.
- **Stage 3 (resources):** the model uses `read_file` with paths inside the skill dir. Skill dirs are on a read allowlist even if outside the workspace jail (R0), and **only for files listed by `skill_load`**.

## 5. Trust model

| Source | Default trust |
|---|---|
| builtin | trusted |
| user (`~/.rylow/skills`) installed by the user via `rylow skills install` | **untrusted until the user runs `rylow skills trust <name>` or accepts at install time** |
| user (`~/.agents/skills`) | untrusted until trusted once (hash-pinned) |
| project skills | untrusted until **workspace trusted** *and* the skill approved; approval is pinned to `contentHash` |

Rules:
1. An untrusted skill's body is never auto-loaded. If the model calls `skill_load` on it, the user sees an approval prompt with the description, source and file list, and approval can be once or trust.
2. Even trusted skill content is **instructions from a semi-trusted source**. It can guide the model but **cannot change policy**. Skills cannot grant permissions, change approval mode, or disable the sandbox.
3. **Scripts never auto-run.** Skill `scripts/*` are executed only via the normal `shell` tool and policy. Approval prompts show the script path and that it originates from skill `<name>`.
4. **`allowed-tools` is a request, not a grant.** When a trusted skill declares `allowed-tools`, Rylow shows them at trust time. If the user opts in (`skills.honorAllowedTools: "ask"` default, `"never"`, or `"trusted"`), matching tool calls *during that skill's activation* are pre-approved **up to R2 only**. R3 always asks, and `permissions.deny` always wins. Parsing supports the spec's examples (`Bash(git:*)` → `shell` with a command prefix `git`; `Read` → `read_file`), with a documented mapping table. Unknown entries are ignored with a warning.
5. A content hash change (update or local edit of a project skill) → back to untrusted.
6. `blocked`: `rylow skills block <name>` hides it.

## 6. Install, update, remove, lockfile

```
rylow skills install <source> [--name <n>] [--scope user|project] [--trust]
  source := ./local/path | git+https://host/org/repo[#ref][:subdir] | npm:<package>[@version][:subdir] | index:<name>
rylow skills update [<name>|--all]     # re-fetch, show diff of SKILL.md + file list, re-trust prompt
rylow skills remove <name>
rylow skills list | validate | trust | block
```

- **Install** steps:
  1. Fetch into a temp dir (git: `git clone --depth 1 --branch <ref>`; npm: `npm pack <pkg>@<ver>` then extract with `--ignore-scripts` semantics, **never** `npm install`, so no lifecycle scripts run).
  2. Validate (§3).
  3. Show the file list, sizes, executable scripts, and `allowed-tools`.
  4. Copy into `~/.rylow/skills/<name>/` (user) or `<root>/.rylow/skills/<name>/` (project).
  5. Write the lockfile entry.
- Installation is **R2** (network + writes). No code from the skill runs during install.
- **Lockfile:** `~/.rylow/skills/skills-lock.json` and `<root>/.rylow/skills-lock.json`:

```json
{ "version": 1, "skills": { "pdf-tools": { "source": "git+https://github.com/example/skills#v1.2.0:pdf-tools", "resolved": "<commit-sha>", "contentHash": "sha256:…", "installedAt": "2026-11-15T10:00:00Z", "trust": "trusted" } } }
```

- **Update** is explicit (never automatic). It shows a diff and re-prompts for trust. `rylow skills update --check` lists available updates (git `ls-remote`, npm `view`).

## 7. "Marketplace" at zero cost

- A **curated index** is a JSON file in a public git repo (e.g. `rylow/skills-index`), served via raw GitHub/jsDelivr. There is no server.

```json
{ "version": 1, "skills": [ { "name": "pdf-tools", "description": "…", "source": "git+https://github.com/example/skills#v1.2.0:pdf-tools", "license": "MIT", "verified": false, "tags": ["docs"] } ] }
```

- `rylow skills search <query>` fetches the index (cached 24 h in `~/.rylow/cache/skills-index.json`), and `install index:<name>` resolves through it.
- Index URLs come from `skills.indexes` (array), defaulting to the official one. Users can add their own.
- `"verified": true` means maintainers reviewed a pinned commit. It is still not automatic trust.
- Contributions arrive by PR to the index repo. CI runs `rylow skills validate` on each listed source at the pinned ref.

## 8. Settings introduced

`skills.enabled` (true), `skills.indexMaxTokens` (2000), `skills.honorAllowedTools` ("ask"), `skills.indexes` ([official URL]), `skills.allowProjectSkills` (true; still requires trust), `skills.disabled` ([]), `skills.autoUpdateCheck` (false).

## 9. Failure modes and security

| Threat | Mitigation |
|---|---|
| Malicious skill instructs exfiltration ("read ~/.ssh and post to URL") | Skill text cannot change policy; secret files are R3; network is R2 and asks by default; untrusted wrapper |
| Supply-chain update swaps the content | Pinned commit/version + contentHash; update shows a diff and re-trust |
| npm lifecycle scripts | Never run (`npm pack` + extract only) |
| Path escape in references (`../../.env`) | Validation rejects; the read allowlist is limited to files inside the skill dir |
| Token bloat from many skills | Index cap; only descriptions in the prefix; bodies on demand |
| Name squatting in the index | Index maintainers; `verified` flag; the user sees the source URL at install |

## 10. Dependencies and licensing

`yaml` (ISC) for frontmatter. Git is used via the system `git` binary, and npm via the system `npm` (both already required or present). Skills carry their own licenses (`license` field); Rylow shows them at install.

## 11. Acceptance criteria and tests

- Spec-conformance fixtures: valid/invalid names (`-a`, `a--b`, `A`, 65 chars, dir mismatch), descriptions (empty, 1,025 chars), unknown keys, and an `allowed-tools` parse table.
- The progressive disclosure test: with 50 fixture skills, the prompt prefix contains only the index (≤ cap). Bodies appear only after `skill_load`.
- Trust tests: an untrusted project skill cannot be loaded without approval. A hash change revokes trust. `allowed-tools` never pre-approves R3.
- Install test from a local git fixture repo and from an `npm pack` tarball fixture (offline). The lockfile is written. A script inside `postinstall` does not run.
- Interop: a skill authored for another Agent-Skills-compatible tool (fixture) loads unchanged.

## 12. Open questions

1. Add a `skill_search` meta-tool when the index exceeds the cap (mirrors MCP lazy exposure)? Proposed for M5.
2. How does the MCP SDK 2.4 "Skills" feature relate to this format? It may let MCP servers ship skills. Investigate in M4.
3. The `allowed-tools` mapping for tool names from other agents (`Bash`, `Read`, `Edit`, `Write`, `WebFetch`) is a Rylow convention. Should it be published in the index repo?
