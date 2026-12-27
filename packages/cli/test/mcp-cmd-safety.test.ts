import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runMcpCommand, splitCommandLine } from "../src/commands/mcp.js";
import { readSettingsFile } from "../src/runtime/settings-io.js";

describe("rylow mcp keeps the settings file safe", () => {
  let home: string;
  let file: string;
  const run = async (argv: string[]) => {
    let out = "";
    let err = "";
    const code = await runMcpCommand(parseArgs(argv), {
      stdout: { write: (m: string) => (out += m) } as unknown as NodeJS.WritableStream,
      stderr: { write: (m: string) => (err += m) } as unknown as NodeJS.WritableStream,
      env: { RYLOW_HOME: home },
    });
    return { code, out, err };
  };

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcps-"));
    file = path.join(home, "settings.json");
  });
  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it("add works on a file with a BOM, comments and trailing commas, and keeps other settings", async () => {
    await fs.writeFile(file, '\uFEFF{\n  // my theme\n  "ui": { "theme": "nord", },\n}\n', "utf8");
    const res = await run(["mcp", "add", "db", "--stdio", "npx -y pg-mcp"]);
    expect(res.code).toBe(0);
    const saved = (await readSettingsFile(file)) as {
      ui: { theme: string };
      mcp: { servers: Record<string, unknown> };
    };
    expect(saved.ui.theme).toBe("nord");
    expect(saved.mcp.servers.db).toBeDefined();
  });

  it("a settings file that cannot be parsed is left untouched", async () => {
    const broken = '{ "ui": { "theme": ';
    await fs.writeFile(file, broken, "utf8");
    const res = await run(["mcp", "add", "db", "--stdio", "node x.js"]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("will not overwrite");
    expect(await fs.readFile(file, "utf8")).toBe(broken);
  });

  it("rejects names the runtime would never start", async () => {
    const res = await run(["mcp", "add", "My_Server", "--stdio", "node x.js"]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("not a valid server name");
  });

  it("keeps a quoted command path with spaces in one piece", () => {
    expect(splitCommandLine('"C:/Program Files/node/node.exe" server.js --flag "a b"')).toEqual([
      "C:/Program Files/node/node.exe",
      "server.js",
      "--flag",
      "a b",
    ]);
  });

  it("enable and disable flip the server's enabled flag", async () => {
    await run(["mcp", "add", "db", "--stdio", "node x.js"]);
    expect((await run(["mcp", "disable", "db"])).code).toBe(0);
    const off = (await readSettingsFile(file)) as {
      mcp: { servers: { db: { enabled: boolean } } };
    };
    expect(off.mcp.servers.db.enabled).toBe(false);
    expect((await run(["mcp", "enable", "db"])).code).toBe(0);
  });
});
