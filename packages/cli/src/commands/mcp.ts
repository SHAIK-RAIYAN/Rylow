import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  getMcpPreset,
  listMcpPresets,
  McpManager,
  type McpServerConfig,
} from "@rylow/integrations";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { deleteSettingsKey, readSettingsFile, updateSettingsFile } from "../runtime/settings-io.js";

/** Same rule the runtime applies when it starts servers: other names never start. */
const SERVER_NAME_RE = /^[a-z0-9-]{1,32}$/;
const NAME_HINT = "Use 1-32 characters of a-z, 0-9 and -.";

/** Splits a command line into words; single or double quotes keep a path with spaces together. */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = "";
  let has = false;
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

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
  // The real environment resolves home like the runtime (os.homedir()); an injected one (tests) uses its own.
  if (env === process.env) return path.join(os.homedir(), ".rylow");
  return path.join(env.HOME ?? env.USERPROFILE ?? os.homedir(), ".rylow");
}

async function loadUserSettings(
  rylowHome: string,
): Promise<{ filePath: string; settings: McpSettingsFile }> {
  const filePath = path.join(rylowHome, "settings.json");
  // Comments, a BOM and trailing commas are fine; a file that cannot be read throws, so it is never overwritten.
  return { filePath, settings: (await readSettingsFile(filePath)) as McpSettingsFile };
}

/** Writes one server entry (a merge, so every other setting stays as it is). */
async function saveServer(
  filePath: string,
  name: string,
  config: McpServerConfig | { enabled: boolean },
): Promise<void> {
  const res = await updateSettingsFile(filePath, { mcp: { servers: { [name]: config } } });
  if (!res.ok) throw new Error(res.error);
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

  let loaded: Awaited<ReturnType<typeof loadUserSettings>>;
  try {
    loaded = await loadUserSettings(rylowHome);
  } catch (err) {
    stderr.write(
      `Error: could not read ${path.join(rylowHome, "settings.json")}: ${(err as Error).message}\nFix the file first; Rylow will not overwrite it.\n`,
    );
    return 1;
  }
  const { filePath, settings } = loaded;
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
    if (!SERVER_NAME_RE.test(name)) {
      stderr.write(`Error: '${name}' is not a valid server name. ${NAME_HINT}\n`);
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
        const parts = splitCommandLine(stdioCmd);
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

    try {
      await saveServer(filePath, name, serverConfig);
    } catch (err) {
      stderr.write(`Error: could not save settings: ${(err as Error).message}\n`);
      return 1;
    }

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

    const removed = await deleteSettingsKey(filePath, ["mcp", "servers", name]);
    if (!removed.ok) {
      stderr.write(`Error: could not save settings: ${removed.error}\n`);
      return 1;
    }
    stdout.write(`Removed MCP server '${name}'.\n`);
    return 0;
  }

  // 3b. Enable / disable
  if (subcmd === "enable" || subcmd === "disable") {
    const name = targetName;
    if (!name || !servers[name]) {
      stderr.write(`Error: MCP server '${name}' not found.\n`);
      return 1;
    }
    try {
      await saveServer(filePath, name, { enabled: subcmd === "enable" });
    } catch (err) {
      stderr.write(`Error: could not save settings: ${(err as Error).message}\n`);
      return 1;
    }
    stdout.write(`${subcmd === "enable" ? "Enabled" : "Disabled"} MCP server '${name}'.\n`);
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
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as {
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
      const imported: Record<string, McpServerConfig> = {};
      for (const [rawName, sDef] of Object.entries(parsed.mcpServers)) {
        // Other tools allow names the runtime rejects; fix them rather than import a server that never starts.
        const sName = rawName
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 32);
        if (!SERVER_NAME_RE.test(sName)) {
          stderr.write(`Skipped '${rawName}': not a valid server name. ${NAME_HINT}\n`);
          continue;
        }
        if (sName !== rawName) stdout.write(`Renamed '${rawName}' to '${sName}'.\n`);
        if (sDef.url) {
          imported[sName] = { type: "http", url: sDef.url, permission: "ask" };
          count++;
        } else if (sDef.command) {
          imported[sName] = {
            type: "stdio",
            command: sDef.command,
            args: sDef.args ?? [],
            env: sDef.env,
            permission: "ask",
          };
          count++;
        }
      }

      const saved = await updateSettingsFile(filePath, { mcp: { servers: imported } });
      if (!saved.ok) throw new Error(saved.error);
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
