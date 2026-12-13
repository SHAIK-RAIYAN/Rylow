import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runMcpCommand } from "../src/commands/mcp.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("/mcp Manager & CLI Commands (M4-T12)", () => {
  let tmpHome: string;
  let tmpWorkspace: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcp-home-"));
    tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcp-ws-"));
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpWorkspace, { recursive: true, force: true }).catch(() => {});
  });

  it("lists empty servers message when no MCP servers configured", async () => {
    let out = "";
    const res = await runMcpCommand(parseArgs(["mcp", "list"]), {
      stdout: { write: (msg: string) => (out += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(res).toBe(0);
    expect(out).toContain("No MCP servers configured");
  });

  it("adds and removes an MCP stdio server in user settings", async () => {
    let out = "";
    const addRes = await runMcpCommand(
      parseArgs(["mcp", "add", "my-db", "--stdio", "npx -y pg-mcp --read-only"]),
      {
        stdout: { write: (msg: string) => (out += msg) } as unknown as NodeJS.WritableStream,
        env: { HOME: tmpHome },
      },
    );
    expect(addRes).toBe(0);
    expect(out).toContain("Added MCP server 'my-db'");

    // Verify it appears in list
    let listOut = "";
    await runMcpCommand(parseArgs(["mcp", "list"]), {
      stdout: { write: (msg: string) => (listOut += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(listOut).toContain("my-db");
    expect(listOut).toContain("stdio");

    // Remove
    let rmOut = "";
    const rmRes = await runMcpCommand(parseArgs(["mcp", "remove", "my-db"]), {
      stdout: { write: (msg: string) => (rmOut += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(rmRes).toBe(0);
    expect(rmOut).toContain("Removed MCP server 'my-db'");
  });

  it("imports servers from generic mcpServers JSON configuration", async () => {
    const importFilePath = path.join(tmpWorkspace, "mcp.json");
    await fs.writeFile(
      importFilePath,
      JSON.stringify({
        mcpServers: {
          imported_srv: {
            command: "python",
            args: ["-m", "mcp_server"],
          },
        },
      }),
      "utf8",
    );

    let out = "";
    const res = await runMcpCommand(parseArgs(["mcp", "import", "--from", importFilePath]), {
      stdout: { write: (msg: string) => (out += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(res).toBe(0);
    expect(out).toContain("Successfully imported 1 MCP server");
  });

  it("handles interactive /mcp slash command", async () => {
    const state: InteractiveState = {
      model: "openai/gpt-4o",
      mode: "ask",
      workspaceRoot: tmpWorkspace,
      status: {
        model: "openai/gpt-4o",
        mode: "ask",
        costUsd: 0,
        tokensTotal: 0,
        contextUsagePercent: 0,
        agentsCount: 0,
      },
      agentStatus: "idle",
      isCancelled: false,
    };

    const res = await executeSlashCommand("/mcp list", state);
    expect(res.handled).toBe(true);
    expect(res.message).toBeDefined();
  });

  it("lists tested MCP recipes via rylow mcp presets and adds a preset", async () => {
    let presetsOut = "";
    const listRes = await runMcpCommand(parseArgs(["mcp", "presets"]), {
      stdout: { write: (msg: string) => (presetsOut += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(listRes).toBe(0);
    expect(presetsOut).toContain("docker");
    expect(presetsOut).toContain("postgres");
    expect(presetsOut).toContain("redis");

    let addOut = "";
    const addRes = await runMcpCommand(parseArgs(["mcp", "add", "my-pg", "--preset", "postgres"]), {
      stdout: { write: (msg: string) => (addOut += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(addRes).toBe(0);
    expect(addOut).toContain("Added MCP server 'my-pg'");

    // Check list
    let listOut = "";
    await runMcpCommand(parseArgs(["mcp", "list"]), {
      stdout: { write: (msg: string) => (listOut += msg) } as unknown as NodeJS.WritableStream,
      env: { HOME: tmpHome },
    });
    expect(listOut).toContain("my-pg");
  });
});

describe("rylow mcp add honors RYLOW_HOME (P14-T09)", () => {
  it("writes settings under RYLOW_HOME, not HOME", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcp-h-"));
    const rylowHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcp-rh-"));
    try {
      const sink = { write: () => true } as unknown as NodeJS.WritableStream;
      const code = await runMcpCommand(parseArgs(["mcp", "add", "srv", "--stdio", "node x.js"]), {
        stdout: sink,
        stderr: sink,
        env: { HOME: home, USERPROFILE: home, RYLOW_HOME: rylowHome },
      });
      expect(code).toBe(0);
      const saved = JSON.parse(await fs.readFile(path.join(rylowHome, "settings.json"), "utf8"));
      expect(saved.mcp.servers.srv.type).toBe("stdio");
      await expect(fs.stat(path.join(home, ".rylow", "settings.json"))).rejects.toThrow();
    } finally {
      await fs.rm(home, { recursive: true, force: true });
      await fs.rm(rylowHome, { recursive: true, force: true });
    }
  });
});
