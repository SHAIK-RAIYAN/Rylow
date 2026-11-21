# Optional Developer Tools: Docker, PostgreSQL, Redis

**Purpose and scope.** This document covers how Rylow supports container and database inspection **without** building and maintaining native integrations, per the owner's guidance ("Use MCP where appropriate, but retain native integrations for core operations like Git and filesystem access").

**Decision summary.**
- **No native Docker, PostgreSQL or Redis tools.** Support comes through:
  1. **MCP servers** the user adds (preferred for databases, because they give structured results and read-only modes), and
  2. the **`shell` tool** with command classification for CLIs (`docker`, `psql`, `redis-cli`).
- Defaults are **read-only / dry-run**, and every mutation requires approval.

> **Verification status.** Specific MCP server packages for Postgres, Redis and Docker, and their read-only flags, were **not verified** in research (2026-11-15). Presets in `rylow mcp add --preset` are filled in M5 after checking official sources. Everything below that names a server is UNVERIFIED.

---

## 1. Docker

| Operation class | Examples | Risk |
|---|---|---|
| Inspect | `docker ps`, `docker images`, `docker logs <c> --tail 200`, `docker inspect`, `docker compose ps`, `docker compose config` | **R2** (execute; non-destructive) |
| Build/run (creates resources) | `docker build`, `docker run`, `docker compose up` | **R2**, but **ask** by default via the built-in rule `shell.rules` → `docker (build\|run\|compose up)` = ask |
| Destructive | `docker rm`, `rmi`, `system prune`, `volume rm`, `compose down -v`, `--privileged`, `-v /:/host`, `--network host` | **R3** |

- The classifier treats `docker run` with host-root bind mounts, `--privileged`, `--pid host`, or `/var/run/docker.sock` mounts as **R3**, because these are effectively host root.
- The Docker socket is never exposed to sandboxed processes (srt/Gemini-CLI precedent: deny container-runtime sockets in the sandbox profile; see [security/SANDBOXING.md](../security/SANDBOXING.md)). Docker commands therefore run **outside** the OS sandbox and always go through approval unless allowlisted by the user.
- Output caps apply (`shell.maxOutputBytes`). `docker logs` defaults to `--tail 200` if the model omits it (argument normalizer).

## 2. PostgreSQL

- **Preferred:** a Postgres MCP server in **read-only** mode, connected with a **read-only database role**. Rylow's guidance and `/doctor` hint: create a role with `SELECT` only on the needed schemas (e.g. `CREATE ROLE rylow_ro LOGIN PASSWORD …; GRANT USAGE ON SCHEMA public TO rylow_ro; GRANT SELECT ON ALL TABLES IN SCHEMA public TO rylow_ro;`). This is standard Postgres SQL; adapt as needed.
- **Defense in depth:** a read-only server flag (if the server has one; UNVERIFIED) + a read-only role + Rylow policy:
  - MCP tools whose names match `*execute*|*query*|*write*|*insert*|*update*|*delete*|*migrate*` default to **ask**.
  - The approval card shows the full SQL text.
- **Via shell:** `psql -c "<sql>"` is classified by the statement keyword:
  - `SELECT`/`EXPLAIN`/`\d` → R2
  - `INSERT/UPDATE/DELETE/ALTER/DROP/TRUNCATE/GRANT/CREATE` → **R3**
  - Multi-statement or unparseable SQL → R3
  - Interactive `psql` (no `-c`/`-f`) is refused, because the tool has no TTY.
- **Connection strings are secrets:** stored as `${secret:<name>}` (keychain) and injected via env (`DATABASE_URL`, `PGPASSWORD`) only into the specific MCP server or command. They are never shown in the context or approval UI (shown as `postgres://rylow_ro:****@host/db`).
- Results are capped (default 200 rows / 100 KB) and wrapped as untrusted (rows may contain injection text).

## 3. Redis

- Preferred: a Redis MCP server (UNVERIFIED) with an ACL user restricted to read commands (`+@read -@write -@dangerous`; standard Redis ACL syntax, verify for the target Redis version).
- Via shell: `redis-cli` classification:
  - `GET, MGET, HGETALL, LRANGE, SCAN, TYPE, TTL, INFO, DBSIZE, MEMORY USAGE, XRANGE` → R2
  - `KEYS` → R2 with a warning (blocking on large DBs); suggest `SCAN`
  - `SET/DEL/FLUSH*/CONFIG SET/EVAL/SCRIPT/SHUTDOWN/DEBUG/MIGRATE` → **R3**
- Secrets: `REDISCLI_AUTH` env injected only into the command, and the URL is redacted.

## 4. Generic rules for any data store

1. Read-only by default; mutations are R3 with the exact statement shown.
2. Use least-privilege credentials, documented in `/doctor` hints.
3. Never send secrets to the model; redact connection strings everywhere.
4. Results are untrusted, size-capped, and row-capped.
5. Production targets: if a connection host matches `db.productionHosts` patterns (user setting), even reads ask, and the UI shows a red `PROD` badge.

## 5. Settings introduced

`db.productionHosts` (`[]`). **Note:** the `db.*` namespace is **not** in CANONICAL_SPEC §9. Proposed for addition; until then use `shell.productionHosts`. This conflict is recorded in the audit notes. Shell classifier rules for docker/psql/redis-cli live in the built-in `shell.rules` set (see security docs).

## 6. Failure modes and security

| Threat | Mitigation |
|---|---|
| Model runs a destructive SQL/Redis command | R3 classification + approval; read-only role/ACL |
| Container escape via privileged run | R3 classification of privileged flags/mounts |
| Credential leakage via command echo, logs or errors | Env injection, redaction patterns for URLs with credentials |
| Huge result sets blow up the context | Row/byte caps; summarize-first pattern |
| Injection via data content | Untrusted wrapper |

## 7. Dependencies and licensing

None in Rylow. The user-installed CLIs and MCP servers carry their own licenses.

## 8. Acceptance criteria and tests

- Classifier table tests: ≥ 60 cases across docker/psql/redis-cli, including tricky ones (`psql -c "select 1; drop table x"` → R3; `docker run -v /:/h alpine` → R3; `redis-cli --scan` → R2).
- Redaction tests for `postgres://u:p@h/db`, `redis://:p@h:6379`, and `PGPASSWORD=…` in output.
- With an MCP mock "db" server: tools named `execute_sql` default to ask, and the approval shows the full SQL.

## 9. Open questions

1. Which Postgres/Redis/Docker MCP servers to preset, and do they have enforced read-only flags? (M5)
2. Should Rylow parse SQL with a real parser for classification? Currently the first-keyword approach plus R3-on-doubt is used. Deferred.
