# Headless runs

`rylow run "<prompt>"` (or `rylow -p "<prompt>"`) runs once with no interface, for scripts and CI.

```
rylow run "fix the failing test" --yes
rylow run "summarize the diff" --json
cat notes.txt | rylow run --stdin "summarize"
rylow run --background "refactor the parser"
```

## Output

- Plain mode: the final answer goes to stdout. Errors and warnings go to stderr.
- `--json`: stdout is NDJSON, one event per line, and nothing else. Warnings go to stderr.
  Live text deltas (`assistant.delta`, `reasoning.delta`) are left out unless you add `--stream`.
- The last line of a `--json` run is always exactly one `run.result` event, even after a usage
  or configuration error.
- Secrets are redacted in every event and in the summary.

Every event has `v` (1), `id`, `ts`, `session`, `agent`, `type` and `data`. The event types and
their fields are the `RylowEvent` schema in `@rylow/protocol` (`getEventJsonSchema()` returns the
JSON Schema). Readers should skip unknown `type` values and events with `v` greater than 1
(`parseEventLenient` does this and reports why).

### The `run.result` line

```json
{"v":1,"id":"evt_...","ts":"...","session":"ses_...","agent":"main","type":"run.result",
 "data":{"status":"success","exitCode":0,"summary":"Task completed.",
         "totalUsage":{"inputTokens":1200,"outputTokens":300,"costUsd":0.004}}}
```

`status` is one of `success`, `error`, `needs_input`, `blocked`, `budget_exceeded`, `cancelled`.
`exitCode` matches the process exit code. `totalUsage` is present when the run started.

## Exit codes

| Code | Status | Meaning |
| --- | --- | --- |
| 0 | `success` | The task is done. |
| 1 | `error` | The run failed (provider error, crash). |
| 2 | `error` | Usage or configuration error (no prompt, bad `--mode`, no model). |
| 3 | `needs_input` | A tool needed approval (add `--yes`), or the turn limit was reached. |
| 4 | `blocked` | The agent was stuck in a loop. |
| 5 | `budget_exceeded` | The cost budget or the time limit was reached. |
| 6 | `blocked` | Policy denied an action (plan mode, a deny rule, a dangerous R3 tool). |
| 130 | `cancelled` | Ctrl+C or SIGTERM. |

A tool that needs approval ends the run (exit 3, or 6 when policy denied it): a headless run
cannot ask anyone, so it stops instead of guessing. Saved allow and deny rules
(`permissions.rules`) apply to headless runs like to the interface.

## Signals

SIGINT and SIGTERM stop the run cleanly: the model call and running tools are cancelled, the
session is saved, `run.result` is written and the process exits 130. A second signal exits at once.

## Background runs

`rylow run --background "<prompt>"` starts a detached worker and prints the session id. It needs
`agents.background: true` or `--allow-background`. The worker stops after
`agents.backgroundTimeoutSec` (default 7200; exit 5). Follow it with `rylow resume <session-id>`
(`--json` streams its events). If the worker dies without finishing, `resume` reports it as an
error (exit 1), never as completed. The worker's log is `background.log` in the session folder.

## Environment

`RYLOW_HOME`, `RYLOW_MODEL`, `RYLOW_MODE`, `RYLOW_EFFORT` and `RYLOW_OFFLINE` apply. A `.env`
file in the working folder is read for provider keys only: it cannot set `RYLOW_*`, `NODE_*`,
`PATH`, `HOME` or loader variables.
