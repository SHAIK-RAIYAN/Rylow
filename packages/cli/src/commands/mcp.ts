import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  getMcpPreset,
  listMcpPresets,
  McpManager,
  type McpServerConfig,
} from "@rylow/integrations";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

interface McpSettingsFile {
  mcp?: {
    enabled?: boolean;
    servers?: Record<string, McpServerConfig>;
    approvedProjectServers?: Record<string, boolean>;
  };
}

/** Rylow's per-user directory from the given env: RYLOW_HOME, else <HOME>/.rylow. */
function rylowHomeFromEnv(env: NodeJS.ProcessEnv): string {
  if (env.RYLOW_HOME) return path.resolve(env.RYLOW_HOME);
  return path.join(env.HOME ?? env.USERPROFILE ?? os.homedir(), ".rylow");
}

async function loadUserSettings(
  rylowHome: string,
): Promise<{ filePath: string; settings: McpSettingsFile }> {
  const filePath = path.join(rylowHome, "settings.json");
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return { filePath, settings: JSON.parse(raw) as McpSettingsFile };
  } catch {
    return { filePath, settings: {} };
  }
}

async function saveUserSettings(filePath: string, settings: McpSettingsFile): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(settings, null, 2), "utf8");
}

export function formatMcpHelp(): string {
  return `Usage:
  rylow mcp [list]                       List configured MCP servers
  rylow mcp presets                      List tested MCP server recipes (docker, postgres, redis, github, vercel)
  rylow mcp add <name> --preset <id>     Add pre-configured tested recipe
  rylow mcp add <name> --stdio "<cmd>"   Add a stdio server
  rylow mcp add <name> --http <url>      Add an HTTP server
  rylow mcp remove <name>                Remove an MCP server
  rylow mcp enable <name>                Enable a server
  rylow mcp disable <name>               Disable a server
  rylow mcp test <name>                  Test connection and list tools
  rylow mcp login <name>                 Perform OAuth login for HTTP server
  rylow mcp logout <name>                Logout and revoke tokens
  rylow mcp import --from <path>         Import from generic mcpServers JSON
`;
}

/**
 * Runs the 'rylow mcp' CLI command.
 */
export async function runMcpCommand(args: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const rylowHome = rylowHomeFromEnv(env);

  const isMcpCmd = args.command === "mcp";
  const subcmd = (
    isMcpCmd ? (args.positionals[0] ?? "list") : (args.command ?? args.positionals[0] ?? "list")
  ).toLowerCase();

  const targetName = isMcpCmd ? args.positionals[1] : args.positionals[0];

  if (args.flags.help || subcmd === "help") {
    stdout.write(formatMcpHelp());
    return 0;
  }

  const { filePath, settings } = await loadUserSettings(rylowHome);
  const mcpSection = settings.mcp ?? {};
  const servers = mcpSection.servers ?? {};

  // 1. List
  if (subcmd === "list") {
    const names = Object.keys(servers);
    if (names.length === 0) {
      stdout.write("No MCP servers configured.\nUse 'rylow mcp add <name> ...' to add a server.\n");
      return 0;
    }

    stdout.write("Configured MCP Servers:\n\n");
    stdout.write(
      `${"NAME".padEnd(20)}${"TYPE".padEnd(10)}${"PERMISSION".padEnd(12)}ENDPOINT / COMMAND\n`,
    );
    stdout.write(`${"-".repeat(70)}\n`);

    for (const name of names.sort()) {
      const cfg = servers[name];
      if (!cfg) continue;
      const type = cfg.type;
      const perm = cfg.permission ?? "ask";
      const target =
        cfg.type === "stdio" ? `${cfg.command} ${(cfg.args ?? []).join(" ")}`.trim() : cfg.url;
      stdout.write(`${name.padEnd(20)}${type.padEnd(10)}${perm.padEnd(12)}${target}\n`);
    }
    return 0;
  }

  // 1b. Presets / Recipes
  if (subcmd === "presets" || subcmd === "recipes") {
    const presets = listMcpPresets();
    stdout.write("Tested MCP Recipes & Presets:\n\n");
    stdout.write(`${"ID".padEnd(12)}${"NAME".padEnd(30)}${"MODE".padEnd(14)}DESCRIPTION\n`);
    stdout.write(`${"-".repeat(80)}\n`);

    for (const p of presets) {
      const modeStr = p.readOnly ? "read-only" : "read-write";
      stdout.write(`${p.id.padEnd(12)}${p.name.padEnd(30)}${modeStr.padEnd(14)}${p.description}\n`);
    }
    stdout.write("\nAdd a recipe: rylow mcp add <name> --preset <id>\n");
    return 0;
  }

  // 2. Add
  if (subcmd === "add") {
    const presetFlag = args.flags.preset as string | undefined;
    let name = targetName;

    if (!name && presetFlag) {
      name = presetFlag;
    }

    if (!name) {
      stderr.write("Error: Missing server name. Usage: rylow mcp add <name> [flags]\n");
      return 1;
    }

    let serverConfig: McpServerConfig;

    if (presetFlag) {
      const preset = getMcpPreset(presetFlag);
      if (!preset) {
        stderr.write(
          `Error: Unknown MCP preset '${presetFlag}'. Available presets: ${listMcpPresets()
            .map((p) => p.id)
            .join(", ")}\n`,
        );
        return 1;
      }
      serverConfig = { ...preset.config };
    } else {
      const stdioCmd = args.flags.stdio as string | undefined;
      const httpUrl = args.flags.http as string | undefined;

      if (!stdioCmd && !httpUrl) {
        stderr.write(
          "Error: Must specify either --preset <id>, --stdio '<command>', or --http '<url>'\n",
        );
        return 1;
      }

      if (stdioCmd) {
        const parts = stdioCmd.trim().split(/\s+/);
        const command = parts[0] ?? "";
        const sArgs = parts.slice(1);
        serverConfig = {
          type: "stdio",
          command,
          args: sArgs,
          permission: "ask",
        };
      } else if (httpUrl) {
        serverConfig = {
          type: "http",
          url: httpUrl,
          auth: args.flags.oauth
            ? { type: "oauth" }
            : args.flags["bearer-env"]
              ? { type: "bearer", tokenEnv: String(args.flags["bearer-env"]) }
              : undefined,
          permission: "ask",
        };
      } else {
        stderr.write("Error: Invalid server configuration\n");
        return 1;
      }
    }

    servers[name] = serverConfig;
    settings.mcp = { ...mcpSection, servers };
    await saveUserSettings(filePath, settings);

    stdout.write(`Added MCP server '${name}' (${serverConfig.type}) to user settings.\n`);
    return 0;
  }

  // 3. Remove
  if (subcmd === "remove") {
    const name = targetName;
    if (!name || !servers[name]) {
      stderr.write(`Error: MCP server '${name}' not found.\n`);
      return 1;
    }

    delete servers[name];
    settings.mcp = { ...mcpSection, servers };
    await saveUserSettings(filePath, settings);
    stdout.write(`Removed MCP server '${name}'.\n`);
    return 0;
  }

  // 4. Test
  if (subcmd === "test") {
    const name = targetName;
    if (!name || !servers[name]) {
      stderr.write(`Error: MCP server '${name}' not found.\n`);
      return 1;
    }

    stdout.write(`Testing MCP server '${name}'...\n`);
    const cfg = servers[name];
    if (!cfg) {
      stderr.write(`Error: MCP server '${name}' not found.\n`);
      return 1;
    }
    const mgr = new McpManager();
    try {
      const conn = mgr.addServer(name, cfg);
      await conn.start();
      const tools = await conn.listTools();
      stdout.write(
        `[✓] Connection successful: state='${conn.state}', revision='${conn.revision ?? "unknown"}', tools=${tools.length}\n`,
      );
      for (const t of tools) {
        stdout.write(`    - ${t.name}: ${t.description ?? "(no description)"}\n`);
      }
      return 0;
    } catch (err) {
      stderr.write(`[✗] Connection test failed: ${(err as Error).message}\n`);
      return 1;
    } finally {
      await mgr.stopAll().catch(() => {});
    }
  }

  // 5. Import
  if (subcmd === "import") {
    const fromPath = args.flags.from as string | undefined;
    if (!fromPath) {
      stderr.write("Error: Missing --from <path> flag. Usage: rylow mcp import --from <path>\n");
      return 1;
    }

    try {
      const raw = await fs.readFile(fromPath, "utf8");
      const parsed = JSON.parse(raw) as {
        mcpServers?: Record<
          string,
          {
            command?: string;
            args?: string[];
            env?: Record<string, string>;
            url?: string;
          }
        >;
      };

      if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") {
        stderr.write("Error: File does not contain a valid 'mcpServers' object.\n");
        return 1;
      }

      let count = 0;
      for (const [sName, sDef] of Object.entries(parsed.mcpServers)) {
        if (sDef.url) {
          servers[sName] = {
            type: "http",
            url: sDef.url,
            permission: "ask",
          };
          count++;
        } else if (sDef.command) {
          servers[sName] = {
            type: "stdio",
            command: sDef.command,
            args: sDef.args ?? [],
            env: sDef.env,
            permission: "ask",
          };
          count++;
        }
      }

      settings.mcp = { ...mcpSection, servers };
      await saveUserSettings(filePath, settings);
      stdout.write(`Successfully imported ${count} MCP server(s) from '${fromPath}'.\n`);
      return 0;
    } catch (err) {
      stderr.write(`Error importing MCP configuration: ${(err as Error).message}\n`);
      return 1;
    }
  }

  stderr.write(`Unknown mcp subcommand '${subcmd}'. Run 'rylow mcp help' for usage.\n`);
  return 1;
}
