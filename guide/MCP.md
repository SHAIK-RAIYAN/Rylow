# MCP servers

Rylow can connect to Model Context Protocol servers over stdio or Streamable HTTP, with OAuth for HTTP servers. **Only a scripted fake stdio server was used in tests.** No real MCP server was run (KI-012), so treat every setup below as untested.

## Add a server

```bash
rylow mcp add files --stdio "npx -y some-mcp-server"
rylow mcp add remote --http https://example.com/mcp
rylow mcp list
rylow mcp test files       # connects and lists tools
rylow mcp login remote     # OAuth, HTTP servers only
rylow mcp remove files
```

`rylow mcp enable|disable <name>`, `logout <name>` and `import --from <file>` (generic `mcpServers` JSON) also exist. The commands edit `settings.json` in `$RYLOW_HOME` (default `~/.rylow`).

## Presets

`rylow mcp presets` lists the built-in recipes (docker, postgres, redis, github, vercel). Add one with `rylow mcp add <name> --preset <id>`. Presets are read-only by default and ask before each tool call. The npm packages they name have not been checked or run (KI-029).

## Trust prompts

- A server defined in the **project** file (`.rylow/settings.json`) does not start until you approve it with `/mcp approve <name>`. The approval is stored in `mcp.approvedProjectServers`.
- Each server has a `permission` (the presets use `ask`) and `tools.allow` / `tools.deny` lists.
- Tool output from MCP servers is wrapped as untrusted content and capped at `mcp.maxOutputBytes`.
- Tools are exposed to the model as `mcp__<server>__<tool>`.

## Settings

Under `mcp` in `CONFIG.md`: `enabled`, `servers`, `defaultTimeoutMs`, `startupTimeoutMs`, `maxOutputBytes`, `lazyThreshold`, `approvedProjectServers`.
