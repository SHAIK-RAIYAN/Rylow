# Troubleshooting

Start with:

```bash
rylow doctor           # terminal capabilities, sandbox state; add --json for scripts
rylow auth status      # which providers have a key, and from where
rylow provider test <id>
rylow --version
```

| Symptom | Likely cause and fix |
| --- | --- |
| `Missing Key` in `rylow provider list` | Set the provider's environment variable or run `rylow auth login <id>` (see `PROVIDERS.md`). |
| First run asks for setup again, or "none (run /setup)" | No model is saved. Run `/setup`, or set `model.main` in `settings.json`. |
| Ollama is "Not running" | Start `ollama serve`, then check `http://localhost:11434`. Rylow uses the first installed model if none is set. |
| Tool calls do nothing with llama.cpp | Start `llama-server` with `--jinja`. |
| `/recall` says the index is unavailable | Recall needs `node:sqlite` with FTS5 (Node 22.5 or newer). |
| Keys are not in the keychain | The optional `@napi-rs/keyring` package is missing or failed; Rylow falls back to a `0600` file under `~/.rylow/` and warns. |
| A project MCP server never starts | Approve it with `/mcp approve <name>`. See `MCP.md`. |
| `web_search` says "no parsable results" | The keyless DuckDuckGo backend failed (KI-010). Set a Brave, Tavily, Exa or SearXNG backend in `web.searchProvider`. |
| Shell commands ask every time | Normal in `ask` mode and in untrusted workspaces. Use `/mode auto-edit` or add an allow rule. |
| `vercel_*` tools unavailable on Windows | The Vercel CLI backend cannot start `.cmd` shims; set `VERCEL_TOKEN` to use the REST fallback (KI-011). |
| Garbled colors or boxes | Try `--ascii`, `--plain`, or `ui.theme: "rylow-mono"`. |
| Screen clears, or scrollback looks empty while Rylow runs | Rylow is fullscreen by default and prints the conversation when you leave. Use `--no-alt-screen` or `ui.screen: "inline"` to keep the terminal scrollback. |
| Settings ignored | Look for a "settings: ... was ignored" warning at startup; the named file is invalid JSON. |

Wiping state: `rylow uninstall --purge`. Session data is under `~/.rylow/` (or `$RYLOW_HOME`).

When reporting a bug, include the output of `rylow --version` and `rylow doctor --json`, with keys removed.
