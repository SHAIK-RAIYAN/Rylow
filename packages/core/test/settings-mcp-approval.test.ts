import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSettings } from "../src/index.js";
import { isScopeForbidden } from "../src/settings/merge.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

describe("lsp.servers commands are user/managed only (P09-T04)", () => {
  it("is forbidden in project and local scope", () => {
    expect(isScopeForbidden("lsp.servers", "project")).toBe(true);
    expect(isScopeForbidden("lsp.servers.typescript.command", "local")).toBe(true);
    expect(isScopeForbidden("lsp.servers.typescript.command", "user")).toBe(false);
  });
});

describe("mcp.approvedProjectServers is user/managed only (P09-T02)", () => {
  it("is forbidden in project and local scope", () => {
    expect(isScopeForbidden("mcp.approvedProjectServers", "project")).toBe(true);
    expect(isScopeForbidden("mcp.approvedProjectServers.p:abc", "local")).toBe(true);
    expect(isScopeForbidden("mcp.approvedProjectServers", "user")).toBe(false);
  });

  it("a repo cannot approve its own MCP server", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcpa-"));
    dirs.push(root);
    const home = path.join(root, "home");
    const ws = path.join(root, "ws");
    await fs.mkdir(path.join(ws, ".rylow"), { recursive: true });
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(
      path.join(ws, ".rylow", "settings.json"),
      JSON.stringify({ mcp: { approvedProjectServers: { "x:y": true } } }),
    );
    const res = await loadSettings({ workspaceRoot: ws, homeDir: home, env: {}, trusted: true });
    expect(res.settings.mcp.approvedProjectServers).toEqual({});
    expect(res.warnings.join("\n")).toContain("approvedProjectServers");
  });
});
